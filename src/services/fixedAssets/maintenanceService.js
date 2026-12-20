// services/fixedAssets/maintenanceService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const JournalEntry = require('../../models/JournalEntry');
const {
  round2,
  assertBalanced,
  requireActiveAccountsByRole,
  verifyJournalEntry,
} = require('../journalHelper');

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

async function assertSupplierValid(client, companyId, supplierId) {
  if (!supplierId) return;
  const res = await client.query(
    `SELECT id FROM suppliers WHERE id = $1 AND company_id = $2 LIMIT 1`,
    [supplierId, companyId]
  );
  if (!res.rowCount) {
    throw new ApiError(400, 'المورد (supplier_id) غير موجود في هذه الشركة');
  }
}

async function assertAccountValid(client, companyId, accountId, fieldName) {
  const res = await client.query(
    `SELECT id, is_active FROM chart_of_accounts WHERE id = $1 AND company_id = $2 LIMIT 1`,
    [accountId, companyId]
  );
  if (!res.rowCount) {
    throw new ApiError(400, `الحساب (${fieldName}) غير موجود في هذه الشركة`);
  }
  if (res.rows[0].is_active === false) {
    throw new ApiError(400, `الحساب (${fieldName}) غير نشط`);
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
      `لا يمكن ترحيل قيد الصيانة في فترة مالية ${period.status} (${period.name})`
    );
  }
}

/**
 * تسجيل صيانة أصل ثابت عبر roleKeys:
 *   - FIXED_ASSETS_DEFAULT
 *   - DEPRECIATION_EXPENSE
 */
const createMaintenance = async (companyId, userId, assetId, payload) => {
  const {
    maintenance_date,
    maintenance_type = 'routine', // routine | repair | upgrade | inspection | overhaul
    cost = 0,
    is_capitalized = false,
    capitalize = false,
    cost_center_id = undefined,
    payment_account_id = null,
    expense_account_id = null,
    supplier_id = null,
    description = null,
    next_due_date = null,
    set_under_maintenance = false,
  } = payload;

  const isCap = Boolean(is_capitalized || capitalize);
  const costNum = round2(cost);

  if (!Number.isFinite(costNum) || costNum < 0) {
    throw new ApiError(400, 'تكلفة الصيانة يجب أن تكون 0 أو أكبر');
  }
  if (!description || !String(description).trim()) {
    throw new ApiError(400, 'وصف الصيانة (description) مطلوب');
  }

  const mDate = maintenance_date || new Date().toISOString().slice(0, 10);
  const client = await pool.connect();
  let transactionStarted = false;
  let destroyClient = false;

  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    if (cost_center_id !== undefined && cost_center_id !== null) {
      await assertCostCenterValid(client, companyId, cost_center_id);
    }

    if (supplier_id) {
      await assertSupplierValid(client, companyId, supplier_id);
    }

    if (costNum > 0) {
      await assertPeriodOpen(client, companyId, mDate);
    }

    const lockRes = await client.query(
      `SELECT fa.*, ac.asset_account_id, ac.depreciation_expense_account_id
       FROM fixed_assets fa
       LEFT JOIN asset_categories ac
         ON ac.id = fa.category_id AND ac.company_id = fa.company_id
       WHERE fa.id = $1 AND fa.company_id = $2
       FOR UPDATE OF fa`,
      [assetId, companyId]
    );

    const asset = lockRes.rows[0];
    if (!asset) throw new ApiError(404, 'الأصل الثابت غير موجود');
    if (['disposed', 'sold', 'written_off'].includes(asset.status)) {
      throw new ApiError(400, 'لا يمكن تسجيل صيانة لأصل مستبعد أو مباع أو مشطوب');
    }

    const effectiveCostCenterId =
      cost_center_id !== undefined ? cost_center_id : (asset.cost_center_id || null);

    let journalEntryId = null;

    if (costNum > 0) {
      if (!payment_account_id) {
        throw new ApiError(400, 'payment_account_id مطلوب عند وجود تكلفة صيانة');
      }

      await assertAccountValid(client, companyId, payment_account_id, 'payment_account_id');
      if (expense_account_id) {
        await assertAccountValid(client, companyId, expense_account_id, 'expense_account_id');
      }

      const defaultAccounts = await requireActiveAccountsByRole(
        client,
        companyId,
        ['FIXED_ASSETS_DEFAULT', 'DEPRECIATION_EXPENSE'],
        'في تسجيل صيانة أصل ثابت'
      );

      const debitAccountId = isCap
        ? (asset.asset_account_id || defaultAccounts.FIXED_ASSETS_DEFAULT)
        : (expense_account_id || asset.depreciation_expense_account_id || defaultAccounts.DEPRECIATION_EXPENSE);

      const lines = [
        {
          account_id: debitAccountId,
          cost_center_id: effectiveCostCenterId,
          debit: costNum,
          credit: 0,
          description: isCap
            ? `رسملة صيانة/تطوير أصل ${asset.asset_number}`
            : `صيانة أصل ثابت ${asset.asset_number}`,
        },
        {
          account_id: payment_account_id,
          cost_center_id: effectiveCostCenterId,
          debit: 0,
          credit: costNum,
          description: `سداد/التزام صيانة أصل ${asset.asset_number}`,
        },
      ];

      assertBalanced(lines, `في صيانة الأصل ${asset.asset_number}`);

      const je = await JournalEntry.create(client, companyId, {
        entry_date: mDate,
        description: `صيانة أصل ثابت ${asset.asset_number} (${String(description).trim()})`,
        source_type: 'asset_maintenance',
        source_id: asset.id,
        created_by: userId,
        lines,
      });

      await verifyJournalEntry(client, je.id, `في صيانة الأصل ${asset.asset_number}`);
      await JournalEntry.post(client, companyId, je.id, userId);
      journalEntryId = je.id;

      if (isCap) {
        const newCost = round2(Number(asset.purchase_cost || 0) + costNum);
        const newBookValue = round2(newCost - Number(asset.accumulated_depreciation || 0));
        await client.query(
          `UPDATE fixed_assets
           SET purchase_cost = $1,
               book_value = $2,
               updated_at = NOW()
           WHERE id = $3 AND company_id = $4`,
          [newCost, newBookValue, asset.id, companyId]
        );
      }
    }

    const { rows: mRows } = await client.query(
      `INSERT INTO asset_maintenance (
         company_id, asset_id, maintenance_date, maintenance_type,
         description, cost, is_capitalized, supplier_id,
         journal_entry_id, next_due_date, created_by
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        companyId,
        asset.id,
        mDate,
        maintenance_type,
        String(description).trim(),
        costNum,
        isCap,
        supplier_id || null,
        journalEntryId,
        next_due_date || null,
        userId,
      ]
    );

    if (set_under_maintenance && asset.status === 'active') {
      await client.query(
        `UPDATE fixed_assets SET status = 'under_maintenance', updated_at = NOW()
         WHERE id = $1 AND company_id = $2`,
        [asset.id, companyId]
      );
    }

    const { rows: updatedAssetRows } = await client.query(
      `SELECT *, (purchase_cost - accumulated_depreciation) AS book_value
       FROM fixed_assets WHERE id = $1 AND company_id = $2`,
      [asset.id, companyId]
    );

    await client.query('COMMIT');
    transactionStarted = false;

    return {
      maintenance: mRows[0],
      asset: updatedAssetRows[0],
    };
  } catch (err) {
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch (e) {
        destroyClient = true;
        console.error('[maintenanceService.createMaintenance] ROLLBACK failed:', e.message);
      }
    }
    throw err;
  } finally {
    client.release(destroyClient);
  }
};

const listMaintenances = async (companyId, { asset_id, cost_center_id, date_from, date_to } = {}) => {
  const client = await pool.connect();
  let destroyClient = false;

  try {
    await setAuditContext(client, companyId, null);

    const params = [companyId];
    const conds = ['am.company_id = $1'];

    if (asset_id) {
      params.push(asset_id);
      conds.push(`am.asset_id = $${params.length}`);
    }
    if (cost_center_id) {
      params.push(cost_center_id);
      conds.push(`fa.cost_center_id = $${params.length}`);
    }
    if (date_from) {
      params.push(date_from);
      conds.push(`am.maintenance_date >= $${params.length}`);
    }
    if (date_to) {
      params.push(date_to);
      conds.push(`am.maintenance_date <= $${params.length}`);
    }

    const { rows } = await client.query(
      `SELECT am.*, fa.asset_number, fa.name AS asset_name, fa.cost_center_id
       FROM asset_maintenance am
       JOIN fixed_assets fa ON fa.id = am.asset_id AND fa.company_id = am.company_id
       WHERE ${conds.join(' AND ')}
       ORDER BY am.maintenance_date DESC, am.created_at DESC`,
      params
    );

    return rows;
  } catch (err) {
    destroyClient = true;
    throw err;
  } finally {
    client.release(destroyClient);
  }
};

module.exports = {
  createMaintenance,
  listMaintenances,
};