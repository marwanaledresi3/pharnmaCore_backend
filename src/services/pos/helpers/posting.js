// services/pos/helpers/posting.js
const ApiError = require('../../../errors/ApiError');
const NumberingService = require('../../numberingService');
const { round2 } = require('../../treasury/treasuryHelper');

// ═══════════════════════════════════════════════════════════════
// أدوات
// ═══════════════════════════════════════════════════════════════
async function getSetting(client, companyId, key, fallback) {
  const { rows } = await client.query(
    `SELECT value FROM settings WHERE company_id = $1 AND key = $2`,
    [companyId, key]
  );
  return rows.length ? rows[0].value : fallback;
}

async function resolveAccount(client, companyId, codes, defCode, name, type, parents) {
  const { rows } = await client.query(
    `SELECT public.fn_resolve_account_any($1,$2::text[],$3,$4,$5,$6::text[]) AS id`,
    [companyId, codes, defCode, name, type, parents]
  );
  return rows[0].id;
}

async function nextJeNumber(client, companyId) {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, ['je:' + companyId]);
  const { rows } = await client.query(
    `SELECT COALESCE(MAX(entry_number),0)+1 AS n FROM journal_entries WHERE company_id = $1`,
    [companyId]
  );
  return rows[0].n;
}

/**
 * إنشاء قيد متوازن وترحيله.
 * ⚠️ نستخدم source_type من القيم المسموحة أصلاً في CHECK — لا ALTER على القديم.
 */
async function createJournal(client, companyId, { date, description, sourceType, sourceId, userId, lines }) {
  const clean = (lines || []).filter(
    (l) => Number(l.debit || 0) > 0 || Number(l.credit || 0) > 0
  );
  if (clean.length < 2) return null;

  const dr = round2(clean.reduce((s, l) => s + Number(l.debit || 0), 0));
  const cr = round2(clean.reduce((s, l) => s + Number(l.credit || 0), 0));
  if (Math.abs(dr - cr) > 0.005) {
    throw new ApiError(500, `قيد POS غير متوازن (مدين=${dr} / دائن=${cr})`);
  }

  const n = await nextJeNumber(client, companyId);
  const { rows } = await client.query(
    `INSERT INTO journal_entries
       (company_id, entry_number, entry_date, description, source_type, source_id, status, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,'draft',$7) RETURNING id`,
    [companyId, n, date, description, sourceType, sourceId, userId]
  );
  const jeId = rows[0].id;

  for (const l of clean) {
    await client.query(
      `INSERT INTO journal_entry_lines
         (journal_entry_id, account_id, cost_center_id, debit, credit, description)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [jeId, l.account_id, l.cost_center_id || null,
       round2(l.debit || 0), round2(l.credit || 0), l.description || null]
    );
  }

  await client.query(
    `UPDATE journal_entries SET status='posted', posted_at=now() WHERE id=$1 AND company_id=$2`,
    [jeId, companyId]
  );
  return jeId;
}

/** قيد عكس (مبادلة مدين/دائن) — نفس نمط fn_cancel_payment_group */
async function reverseJournal(client, companyId, { origJeId, date, description, sourceType, sourceId, userId }) {
  if (!origJeId) return null;
  const { rows: lines } = await client.query(
    `SELECT account_id, cost_center_id, debit, credit, description
       FROM journal_entry_lines WHERE journal_entry_id = $1`,
    [origJeId]
  );
  if (!lines.length) return null;

  return createJournal(client, companyId, {
    date, description, sourceType, sourceId, userId,
    lines: lines.map((l) => ({
      account_id: l.account_id,
      cost_center_id: l.cost_center_id,
      debit: l.credit,
      credit: l.debit,
      description: 'عكس: ' + (l.description || ''),
    })),
  });
}

// ═══════════════════════════════════════════════════════════════
// الوردية
// ═══════════════════════════════════════════════════════════════
async function resolveShift(client, companyId, register, userId, openingBalance) {
  const { rows: open } = await client.query(
    `SELECT * FROM cash_register_shifts
      WHERE company_id=$1 AND cash_register_id=$2 AND status='open' LIMIT 1`,
    [companyId, register.id]
  );
  if (open.length) return open[0];

  if (register.require_shift) {
    const num = await NumberingService.next(client, companyId, 'cash_shift', { prefix: 'SHF-', pad: 5 });
    const { rows } = await client.query(
      `INSERT INTO cash_register_shifts
         (company_id, cash_register_id, shift_number, opened_by, opening_balance, status, notes)
       VALUES ($1,$2,$3,$4,$5,'open',$6) RETURNING *`,
      [companyId, register.id, num, userId, round2(openingBalance || 0), 'وردية نقاط بيع']
    );
    return rows[0];
  }
  return null;
}

async function bumpShiftReceipts(client, shiftId, amount) {
  if (!shiftId || !amount) return;
  await client.query(
    `UPDATE cash_register_shifts
        SET total_receipts = GREATEST(0, total_receipts + $2), updated_at = now()
      WHERE id = $1 AND status = 'open'`,
    [shiftId, round2(amount)]
  );
}

// ═══════════════════════════════════════════════════════════════
// المخزون (FIFO) — يسجّل كل دفعة مسحوبة
// ═══════════════════════════════════════════════════════════════
async function deductStock(client, companyId, { itemId, productId, warehouseId, baseQty, batchId, txId, userId, date, blockExpired }) {
  const { rows: batches } = await client.query(
    `SELECT pb.*, p.cost_price AS prod_cost
       FROM product_batches pb
       JOIN products p ON p.id = pb.product_id AND p.company_id = pb.company_id
      WHERE pb.company_id=$1 AND pb.product_id=$2 AND pb.warehouse_id=$3
        AND pb.quantity > 0
        AND ($4::uuid IS NULL OR pb.id = $4)
        AND ($5::boolean = false OR pb.expiry_date IS NULL OR pb.expiry_date >= CURRENT_DATE)
      ORDER BY pb.expiry_date ASC NULLS LAST, pb.created_at ASC
      FOR UPDATE OF pb`,
    [companyId, productId, warehouseId, batchId || null, Boolean(blockExpired)]
  );

  let remaining = Number(baseQty);
  let totalCost = 0;
  const consumed = [];

  for (const b of batches) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, Number(b.quantity));
    const unitCost = Number(b.cost_price_base ?? b.cost_price ?? b.prod_cost ?? 0);
    const lineCost = round2(take * unitCost);

    await client.query(
      `UPDATE product_batches SET quantity = quantity - $1 WHERE id = $2`,
      [take, b.id]
    );

    const { rows: mv } = await client.query(
      `INSERT INTO stock_movements
         (company_id, warehouse_id, batch_id, movement_type, quantity, unit_cost,
          reference_type, reference_id, movement_date, created_by)
       VALUES ($1,$2,$3,'pos_sale',$4,$5,'pos_transaction',$6,$7,$8) RETURNING id`,
      [companyId, warehouseId, b.id, -take, unitCost, txId, date, userId]
    );

    await client.query(
      `INSERT INTO pos_transaction_item_batches
         (company_id, item_id, batch_id, quantity, unit_cost, total_cost, stock_movement_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [companyId, itemId, b.id, take, unitCost, lineCost, mv[0].id]
    );

    consumed.push({ batch_id: b.id, quantity: take, unit_cost: unitCost, total_cost: lineCost });
    totalCost = round2(totalCost + lineCost);
    remaining = Math.round((remaining - take) * 1000) / 1000;
  }

  if (remaining > 0.001) {
    throw new ApiError(400, `مخزون غير كافٍ — نقص ${remaining} (تحقق من المستودع/الدفعة/الصلاحية)`);
  }

  const avgCost = Number(baseQty) > 0 ? round2(totalCost / Number(baseQty)) : 0;
  await client.query(
    `UPDATE pos_transaction_items
        SET batch_id = COALESCE(batch_id, $2), unit_cost = $3, total_cost = $4
      WHERE id = $1`,
    [itemId, consumed[0]?.batch_id || null, avgCost, totalCost]
  );

  return { totalCost, consumed };
}

async function restoreStock(client, companyId, { itemId, txId, userId, date }) {
  const { rows } = await client.query(
    `SELECT * FROM pos_transaction_item_batches WHERE item_id = $1 AND company_id = $2`,
    [itemId, companyId]
  );
  let total = 0;
  for (const r of rows) {
    await client.query(
      `UPDATE product_batches SET quantity = quantity + $1 WHERE id = $2`,
      [r.quantity, r.batch_id]
    );
    await client.query(
      `INSERT INTO stock_movements
         (company_id, warehouse_id, batch_id, movement_type, quantity, unit_cost,
          reference_type, reference_id, movement_date, created_by)
       SELECT $1, pb.warehouse_id, pb.id, 'pos_void', $2, $3, 'pos_transaction', $4, $5, $6
         FROM product_batches pb WHERE pb.id = $7`,
      [companyId, r.quantity, r.unit_cost, txId, date, userId, r.batch_id]
    );
    total = round2(total + Number(r.total_cost));
  }
  return total;
}

// ═══════════════════════════════════════════════════════════════
// الفاتورة + السند
// ═══════════════════════════════════════════════════════════════
async function createInvoice(client, companyId, { tx, items, userId }) {
  const { rows } = await client.query(
    `INSERT INTO invoices
       (company_id, invoice_number, invoice_type, reference_type, reference_id,
        customer_id, invoice_date, currency_id, exchange_rate, total, paid_amount,
        status, journal_entry_id)
     VALUES ($1,$2,'sales','other',$3,$4,$5,$6,$7,$8,0,'unpaid',$9)
     RETURNING id`,
    [companyId, 'INV-' + tx.transaction_number, tx.id, tx.customer_id || null,
     tx.created_at_date, tx.currency_id, tx.exchange_rate, tx.total, tx.journal_entry_id]
  );
  const invId = rows[0].id;

  for (const it of items) {
    await client.query(
      `INSERT INTO invoice_items
         (invoice_id, product_id, description, quantity, unit_price, net_unit_price,
          discount_rate, discount_amount, tax_rate, tax_amount, line_total,
          batch_id, unit_id, conversion_factor, cost_center_id, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [invId, it.product_id, it.product_name, it.quantity, it.unit_price,
       it.quantity > 0 ? round2(it.line_net / it.quantity) : it.unit_price,
       it.discount_rate, round2(it.discount_amount + it.inv_discount),
       it.tax_rate, it.tax_amount, it.line_total,
       it.batch_id || null, it.unit_id || null, it.conversion_factor,
       tx.cost_center_id || null, it.sort_order]
    );
  }
  return invId;
}

async function createPaymentAndAllocate(client, companyId, { tx, invoiceId, userId, shiftId }) {
  const voucher = await NumberingService.next(client, companyId, 'payment_receipt', { prefix: 'REC-', pad: 5 });
  const isCash = tx.payment_method === 'cash';

  const { rows } = await client.query(
    `INSERT INTO payments
       (company_id, invoice_id, payment_type, amount, currency_id, exchange_rate,
        payment_date, method, voucher_number, description, customer_id,
        cash_register_id, cash_register_shift_id, bank_account_id, journal_entry_id,
        status, created_by, confirmed_by, confirmed_at, idempotency_key, allocated_amount)
     VALUES ($1,$2,'receive',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
             'confirmed',$15,$15,now(),$16,0)
     RETURNING id`,
    [companyId, invoiceId, tx.total, tx.currency_id, tx.exchange_rate,
     tx.created_at_date, tx.payment_method, voucher,
     'تحصيل نقطة بيع ' + tx.transaction_number, tx.customer_id || null,
     isCash ? tx.cash_register_id : null,
     isCash ? shiftId : null,
     isCash ? null : tx.bank_account_id,
     tx.journal_entry_id, userId, 'POS-' + tx.id]
  );
  const payId = rows[0].id;

  await client.query(`SELECT public.fn_allocate_payment($1,$2,$3,$4,$5)`,
    [payId, invoiceId, tx.total, userId, 'POS ' + tx.transaction_number]);

  if (isCash) await bumpShiftReceipts(client, shiftId, tx.total);
  return payId;
}

module.exports = {
  getSetting, resolveAccount, createJournal, reverseJournal,
  resolveShift, bumpShiftReceipts,
  deductStock, restoreStock,
  createInvoice, createPaymentAndAllocate,
};