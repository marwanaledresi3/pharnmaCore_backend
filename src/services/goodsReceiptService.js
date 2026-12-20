// services/goodsReceiptService.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const GoodsReceipt = require('../models/goodsReceipt');
const JournalEntry = require('../models/JournalEntry'); // أو ../models/JournalEntry حسب مسار مشروعك
const {
  round2,
  assertBalanced,
  requireActiveAccountsByRole,
  verifyJournalEntry,
  buildGoodsReceiptLines,
} = require('./journalHelper');

async function setAuditContext(client, companyId, userId) {
  await client.query(`SELECT set_config('app.company_id', $1, true)`, [String(companyId)]);
  if (userId) {
    await client.query(`SELECT set_config('app.user_id', $1, true)`, [String(userId)]);
  }
}

async function assertPeriodOpen(client, companyId, entryDate) {
  if (!entryDate) return;

  const res = await client.query(
    `SELECT name, status
     FROM accounting_periods
     WHERE company_id = $1
       AND $2::date BETWEEN start_date AND end_date
     LIMIT 1`,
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

function reverseJournalLines(lines, prefix = 'عكس') {
  return (lines || []).map((l) => ({
    account_id: l.account_id,
    cost_center_id: l.cost_center_id || null,
    debit: round2(Math.max(0, Number(l.credit) || 0)),
    credit: round2(Math.max(0, Number(l.debit) || 0)),
    description: `${prefix}: ${l.description || ''}`.trim(),
  }));
}

// ═══════════════════════════════════════════════════════════════
// 1) الاستعلام والقراءة (تفويض مباشر إلى الموديل)
// ═══════════════════════════════════════════════════════════════

const listReceipts = async (companyId, filters = {}) => {
  return GoodsReceipt.list(companyId, filters);
};

const getReceiptById = async (companyId, receiptId) => {
  const client = await pool.connect();
  try {
    await setAuditContext(client, companyId, null);
    const receipt = await GoodsReceipt.getById(client, companyId, receiptId);
    if (!receipt) {
      throw new ApiError(404, 'إذن الاستلام غير موجود');
    }
    return receipt;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 2) إنشاء وتأكيد وإلغاء إذن الاستلام (متوافق مع الموديل)
// ═══════════════════════════════════════════════════════════════

const createReceipt = async (companyId, userId, payload) => {
  return GoodsReceipt.create(companyId, userId, payload);
};

const confirmReceipt = async (companyId, userId, receiptId) => {
  return GoodsReceipt.confirm(companyId, userId, receiptId);
};

const cancelReceipt = async (companyId, userId, receiptId, reason = null) => {
  return GoodsReceipt.cancel(companyId, userId, receiptId, reason);
};

// ═══════════════════════════════════════════════════════════════
// 3) إرجاع بضاعة مقابل إذن استلام مؤكد (قيد عكسي بقيم موجبة)
// ═══════════════════════════════════════════════════════════════

const returnGoods = async (companyId, userId, receiptId, payload = {}) => {
  const { items, return_date, reason = null } = payload;

  if (!Array.isArray(items) || items.length === 0) {
    throw new ApiError(400, 'يجب توفير بنود الإرجاع');
  }

  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    const receipt = await GoodsReceipt.getById(client, companyId, receiptId);
    if (!receipt) throw new ApiError(404, 'إذن الاستلام غير موجود');
    if (receipt.status !== 'confirmed') {
      throw new ApiError(400, 'يمكن إرجاع البضاعة من إذن استلام مؤكد فقط');
    }

    const returnDate = return_date || new Date().toISOString().slice(0, 10);
    await assertPeriodOpen(client, companyId, returnDate);

    // فهرسة الكميات المستلمة للتحقق من عدم تجاوزها
    const receiptQtyByProduct = new Map();
    for (const item of receipt.items || []) {
      const prev = receiptQtyByProduct.get(item.product_id) || 0;
      receiptQtyByProduct.set(item.product_id, prev + Number(item.quantity));
    }

    let subtotal = 0;
    let taxTotal = 0;
    const normalizedItems = [];

    for (const item of items) {
      const qty = Number(item.quantity);
      const unitPrice = Number(item.unit_price);
      const taxRate = Number(item.tax_rate || 0);

      if (!item.product_id || !Number.isFinite(qty) || qty <= 0) {
        throw new ApiError(400, 'بند الإرجاع غير صالح');
      }

      const maxQty = receiptQtyByProduct.get(item.product_id);
      if (maxQty === undefined) {
        throw new ApiError(400, `المنتج ${item.product_id} غير موجود في إذن الاستلام`);
      }
      if (qty > maxQty) {
        throw new ApiError(400, `كمية الإرجاع للمنتج ${item.product_id} تتجاوز الكمية المستلمة`);
      }

      const lineNet = round2(qty * unitPrice);
      const lineTax = round2((lineNet * taxRate) / 100);
      subtotal = round2(subtotal + lineNet);
      taxTotal = round2(taxTotal + lineTax);

      normalizedItems.push({
        product_id: item.product_id,
        batch_id: item.batch_id || null,
        quantity: GoodsReceipt.round3(qty),
        unit_price: unitPrice,
        line_net: lineNet,
        line_tax: lineTax,
      });
    }

    const total = round2(subtotal + taxTotal);

    // خصم الكميات من الدفعات وتسجيل حركات الإرجاع
    for (const item of normalizedItems) {
      if (item.batch_id) {
        const deduct = await client.query(
          `UPDATE product_batches
           SET quantity = quantity - $1
           WHERE id = $2 AND company_id = $3 AND quantity >= $1
           RETURNING id`,
          [item.quantity, item.batch_id, companyId]
        );
        if (!deduct.rowCount) {
          throw new ApiError(400, 'لا توجد كمية كافية في الدفعة لإتمام الإرجاع');
        }
      }

      await client.query(
        `INSERT INTO stock_movements (
          company_id, warehouse_id, batch_id, movement_type, quantity, unit_cost,
          reference_type, reference_id, created_by
        ) VALUES ($1, $2, $3, 'goods_return', $4, $5, 'goods_receipt_return', $6, $7)`,
        [companyId, receipt.warehouse_id, item.batch_id, -item.quantity, item.unit_price, receiptId, userId]
      );
    }

    // قيد محاسبي عكسي بقيم موجبة صريحة
    let journalEntry = null;
    if (total > 0) {
      const requiredRoles = ['INVENTORY', 'VAT_INPUT'];
      requiredRoles.push(receipt.payment_type === 'cash' ? 'CASH_MAIN' : 'ACCOUNTS_PAYABLE');

      const accounts = await requireActiveAccountsByRole(
        client,
        companyId,
        requiredRoles,
        'في إرجاع البضاعة'
      );

      const baseLines = buildGoodsReceiptLines({
        accounts: {
          INVENTORY: accounts.INVENTORY,
          VAT_INPUT: accounts.VAT_INPUT,
          CASH_MAIN: accounts.CASH_MAIN,
          ACCOUNTS_PAYABLE: accounts.ACCOUNTS_PAYABLE,
        },
        subtotal,
        taxTotal,
        total,
        paymentType: receipt.payment_type,
        reference: receipt.receipt_number,
      });

      const lines = reverseJournalLines(baseLines, 'عكس إرجاع');
      assertBalanced(lines, 'في إرجاع البضاعة');

      journalEntry = await JournalEntry.create(client, companyId, {
        entry_date: returnDate,
        description: `إرجاع بضاعة على إذن ${receipt.receipt_number}${reason ? ` - ${reason}` : ''}`,
        source_type: 'goods_receipt_return',
        source_id: receiptId,
        created_by: userId,
        lines,
      });

      await verifyJournalEntry(client, journalEntry.id, 'في إرجاع البضاعة');
      await JournalEntry.post(client, companyId, journalEntry.id, userId);
    }

    await client.query('COMMIT');
    transactionStarted = false;

    return {
      receipt_id: receiptId,
      receipt_number: receipt.receipt_number,
      return_date: returnDate,
      subtotal,
      tax_total: taxTotal,
      total,
      journal_entry_id: journalEntry ? journalEntry.id : null,
      items: normalizedItems,
    };
  } catch (err) {
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch (e) {
        console.error('[goodsReceiptService.returnGoods] ROLLBACK failed:', e.message);
      }
    }
    throw err;
  } finally {
    client.release();
  }
};
// ═══════════════════════════════════════════════════════════════
// 4) تعديل إذن الاستلام
// ═══════════════════════════════════════════════════════════════

/**
 * تعديل إذن استلام (إلغاء القديم + إنشاء جديد + تأكيد)
 * 
 * المنطق:
 *   1. إلغاء الإذن القديم (يعكس القيود والحركات)
 *   2. إنشاء إذن جديد بالبيانات المحدّثة
 *   3. تأكيد الإذن الجديد
 */
const updateReceipt = async (companyId, userId, receiptId, payload) => {
  const {
    items,
    notes,
    receipt_date,
    supplier_id,
    warehouse_id,
    payment_type,
  } = payload;

  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;

    // 1. جلب الإذن الأصلي
    const original = await GoodsReceipt.getById(client, companyId, receiptId);
    if (!original) {
      throw new ApiError(404, 'إذن الاستلام غير موجود');
    }
    if (original.status === 'cancelled') {
      throw new ApiError(400, 'لا يمكن تعديل إذن ملغى');
    }

    // 2. إذا كان الإذن مؤكّداً، نلغيه أولاً (يعكس القيود والحركات)
    if (original.status === 'confirmed') {
      await GoodsReceipt.cancel(companyId, userId, receiptId, 'تعديل الإذن');
    }

    // 3. بناء البيانات المحدّثة
    const updatedData = {
      receipt_date: receipt_date || original.receipt_date,
      supplier_id: supplier_id || original.supplier_id,
      purchase_order_id: original.purchase_order_id,
      warehouse_id: warehouse_id || original.warehouse_id,
      currency_id: original.currency_id,
      exchange_rate: original.exchange_rate,
      payment_type: payment_type || original.payment_type,
      notes: notes !== undefined ? notes : original.notes,
      items: items || original.items.map((item) => ({
        product_id: item.product_id,
        quantity: Number(item.quantity),
        unit_price: Number(item.unit_price),
        tax_rate: Number(item.tax_rate || 0),
        discount_rate: Number(item.discount_rate || 0),
        batch_number: item.batch_number || null,
        expiry_date: item.expiry_date || null,
        notes: item.notes || null,
      })),
    };

    // 4. إنشاء إذن جديد
    const newReceipt = await GoodsReceipt.create(companyId, userId, updatedData);

    // 5. تأكيد الإذن الجديد
    const confirmed = await GoodsReceipt.confirm(companyId, userId, newReceipt.id);

    await client.query('COMMIT');
    transactionStarted = false;
    return confirmed;
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); }
      catch (e) { console.error('[goodsReceiptService.updateReceipt] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
};
module.exports = {
  listReceipts,
  getReceiptById,
  createReceipt,
  updateReceipt,
  confirmReceipt,
  cancelReceipt,
  returnGoods,
};