// services/fixedAssets/assetService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const AssetCategory = require('../../models/AssetCategory');
const FixedAsset = require('../../models/FixedAsset');
const JournalEntry = require('../../models/JournalEntry');
const NumberingService = require('../numberingService');
const {
  round2,
  assertBalanced,
  requireActiveAccountsByRole, // ← محدّث (بدلاً من requireActiveAccounts)
  verifyJournalEntry,
} = require('../journalHelper');
const { resolveAccount } = require('../accountResolver'); // ← جديد

// ═══════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════

async function setAuditContext(client, companyId, userId) {
  await client.query(`SELECT set_config('app.company_id', $1, true)`, [companyId]);
  if (userId) {
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [userId]);
  }
}

async function assertCostCenterValid(client, companyId, costCenterId) {
  if (!costCenterId) return;

  const res = await client.query(
    `SELECT id, is_active FROM cost_centers WHERE id = $1 AND company_id = $2 LIMIT 1`,
    [costCenterId, companyId]
  );

  if (!res.rowCount) {
    throw new ApiError(400, 'مركز التكلفة (cost_center_id) غير موجود في هذه الشركة');
  }
  if (res.rows[0].is_active === false) {
    throw new ApiError(400, 'مركز التكلفة (cost_center_id) غير نشط');
  }
}

async function assertPeriodOpen(client, companyId, entryDate) {
  if (!entryDate) return;

  const res = await client.query(
    `SELECT id, name, status FROM accounting_periods WHERE company_id = $1 AND $2::date BETWEEN start_date AND end_date LIMIT 1`,
    [companyId, entryDate]
  );

  const period = res.rows[0];
  if (period && ['locked', 'closed'].includes(period.status)) {
    throw new ApiError(
      400,
      `الفترة المحاسبية "${period.name}" ${period.status === 'locked' ? 'مقفلة' : 'مغلقة'} — لا يمكن ترحيل قيود فيها`
    );
  }
}

/**
 * تحديد حساب الأصل الثابت المناسب
 * 
 * الأولوية:
 *   1. category.asset_account_id (إذا كان موجوداً ونشطاً وقابلاً للترحيل)
 *   2. FIXED_ASSETS_DEFAULT من company_account_mappings
 */
async function resolveAssetAccount(client, companyId, category) {
  // 1. إذا كان التصنيف يحدد حساباً خاصاً
  if (category && category.asset_account_id) {
    const accRes = await client.query(
      `SELECT id, is_active,
              EXISTS (SELECT 1 FROM chart_of_accounts WHERE parent_id = coa.id) AS has_children
       FROM chart_of_accounts coa
       WHERE id = $1 AND company_id = $2`,
      [category.asset_account_id, companyId]
    );

    if (accRes.rowCount) {
      const acc = accRes.rows[0];
      if (acc.is_active && !acc.has_children) {
        return acc.id;
      }
      // إذا كان الحساب غير صالح، ننتقل إلى الـ fallback
    }
  }

  // 2. Fallback إلى FIXED_ASSETS_DEFAULT من company_account_mappings
  return await resolveAccount(client, companyId, 'FIXED_ASSETS_DEFAULT');
}

// ═══════════════════════════════════════════════════════════════
// 1) إنشاء أصل ثابت
// ═══════════════════════════════════════════════════════════════

const createAsset = async (companyId, userId, payload) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    // ─── 1) التحقق من التصنيف ───
    if (!payload.category_id) {
      throw new ApiError(400, 'تصنيف الأصل (category_id) مطلوب');
    }

    const catRes = await client.query(
      `SELECT * FROM asset_categories WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
      [payload.category_id, companyId]
    );
    if (!catRes.rowCount) {
      throw new ApiError(400, 'تصنيف الأصل غير موجود أو غير نشط');
    }
    const category = catRes.rows[0];

    await assertCostCenterValid(client, companyId, payload.cost_center_id);

    const pDate = payload.purchase_date || new Date().toISOString().slice(0, 10);
    if (payload.auto_journal) {
      await assertPeriodOpen(client, companyId, pDate);
    }

    // ─── 2) توليد رقم الأصل ───
    const assetNumber = await NumberingService.next(client, companyId, 'fixed_asset', {
      prefix: 'FA-',
      pad: 4,
    });

    // ─── 3) إنشاء الأصل ───
    const asset = await FixedAsset.create(client, companyId, {
      ...payload,
      cost_center_id: payload.cost_center_id || null,
      asset_number: assetNumber,
      useful_life_years: payload.useful_life_years ?? category.useful_life_years,
      depreciation_method: payload.depreciation_method ?? category.depreciation_method,
      salvage_value: payload.salvage_value ?? category.salvage_value,
      category_id: category.id,
    });

    // ─── 4) القيد المحاسبي (اختياري) ───
    if (payload.auto_journal && payload.payment_account_id) {
      // تحديد حساب الأصل باستخدام الدالة الجديدة
      const targetAssetAccountId = await resolveAssetAccount(client, companyId, category);

      const cost = round2(asset.purchase_cost);
      const costCenterId = asset.cost_center_id || payload.cost_center_id || null;

      const lines = [
        {
          account_id: targetAssetAccountId,
          cost_center_id: costCenterId,
          debit: cost,
          credit: 0,
          description: `شراء أصل ثابت ${asset.asset_number} - ${asset.name}`,
        },
        {
          account_id: payload.payment_account_id,
          cost_center_id: costCenterId,
          debit: 0,
          credit: cost,
          description: `سداد/التزام شراء أصل ثابت ${asset.asset_number}`,
        },
      ];

      assertBalanced(lines, 'في شراء أصل ثابت');

      const je = await JournalEntry.create(client, companyId, {
        entry_date: pDate,
        description: `قيد شراء أصل ثابت ${asset.asset_number} (${asset.name})`,
        source_type: 'asset_purchase',
        source_id: asset.id,
        created_by: userId,
        lines,
      });

      await verifyJournalEntry(client, je.id, 'في شراء أصل ثابت');
      await JournalEntry.post(client, companyId, je.id, userId);

      // ربط القيد بالأصل
      await client.query(
        `UPDATE fixed_assets SET journal_entry_id = $1 WHERE id = $2`,
        [je.id, asset.id]
      );
    }

    const full = await FixedAsset.findById(client, companyId, asset.id);
    await client.query('COMMIT');
    transactionStarted = false;
    return full;
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); }
      catch (e) { console.error('[assetService.createAsset] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 2) تحديث أصل ثابت
// ═══════════════════════════════════════════════════════════════

const updateAsset = async (companyId, userId, id, payload) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    // التحقق من وجود الأصل
    const existing = await FixedAsset.findById(client, companyId, id);
    if (!existing) {
      throw new ApiError(404, 'الأصل الثابت غير موجود');
    }

    // لا يمكن تعديل أصل مرحّل أو متصرف فيه
    if (['disposed', 'sold', 'written_off'].includes(existing.status)) {
      throw new ApiError(400, `لا يمكن تعديل أصل في حالة "${existing.status}"`);
    }

    // التحقق من التصنيف الجديد إن وُجد
    if (payload.category_id) {
      const catRes = await client.query(
        `SELECT id FROM asset_categories WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
        [payload.category_id, companyId]
      );
      if (!catRes.rowCount) {
        throw new ApiError(400, 'تصنيف الأصل غير موجود أو غير نشط');
      }
    }

    await assertCostCenterValid(client, companyId, payload.cost_center_id);

    const updated = await FixedAsset.update(client, companyId, id, {
      ...payload,
      cost_center_id: payload.cost_center_id !== undefined ? payload.cost_center_id : existing.cost_center_id,
    });

    if (!updated) {
      throw new ApiError(409, 'فشل التحديث — قد يكون معدّلاً من عملية أخرى');
    }

    const full = await FixedAsset.findById(client, companyId, id);
    await client.query('COMMIT');
    transactionStarted = false;
    return full;
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); }
      catch (e) { console.error('[assetService.updateAsset] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 3) نقل عهدة الأصل
// ═══════════════════════════════════════════════════════════════

const transferCustody = async (companyId, userId, id, payload) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    const existing = await FixedAsset.findById(client, companyId, id);
    if (!existing) {
      throw new ApiError(404, 'الأصل الثابت غير موجود');
    }

    if (['disposed', 'sold', 'written_off'].includes(existing.status)) {
      throw new ApiError(400, `لا يمكن نقل أصل في حالة "${existing.status}"`);
    }

    const updated = await FixedAsset.transferCustody(client, companyId, id, {
      custodian_id: payload.custodian_id,
      location_id: payload.location_id,
      transfer_date: payload.transfer_date || new Date().toISOString().slice(0, 10),
      notes: payload.notes || null,
    });

    if (!updated) {
      throw new ApiError(409, 'فشل النقل — قد يكون معدّلاً من عملية أخرى');
    }

    const full = await FixedAsset.findById(client, companyId, id);
    await client.query('COMMIT');
    transactionStarted = false;
    return full;
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); }
      catch (e) { console.error('[assetService.transferCustody] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 4) حذف أصل ثابت (مسودة فقط)
// ═══════════════════════════════════════════════════════════════

const removeAsset = async (companyId, userId, id) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    const existing = await FixedAsset.findById(client, companyId, id);
    if (!existing) {
      throw new ApiError(404, 'الأصل الثابت غير موجود');
    }

    // لا يمكن حذف أصل مرحّل
    if (existing.journal_entry_id) {
      throw new ApiError(400, 'لا يمكن حذف أصل مرتبط بقيد محاسبي — استخدم التصرف بدلاً من ذلك');
    }

    const deleted = await FixedAsset.delete(client, companyId, id);
    if (!deleted) throw new ApiError(404, 'الأصل الثابت غير موجود');

    await client.query('COMMIT');
    transactionStarted = false;
    return { id: deleted.id, asset_number: deleted.asset_number, deleted: true };
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); }
      catch (e) { console.error('[assetService.removeAsset] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// Exports
// ═══════════════════════════════════════════════════════════════

module.exports = {
  createAsset,
  updateAsset,
  transferCustody,
  removeAsset,
  AssetCategory,
};