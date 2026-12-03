// services/pos/posService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const PosSession = require('../../models/PosSession');
const PosTransaction = require('../../models/PosTransaction');
const NumberingService = require('../numberingService');
const { setTenantContext, round2 } = require('../treasury/treasuryHelper');
const P = require('./helpers/posting');
const pharmaSafety = require('../pharma/pharmaSafetyService');

const SINGLE_METHODS = ['cash', 'card', 'wallet', 'credit'];

async function runInTx(companyId, userId, exec) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    const r = await exec(client);
    await client.query('COMMIT');
    return r;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (e) {}
    throw mapErr(err);
  } finally {
    client.release();
  }
}

function mapErr(err) {
  if (err instanceof ApiError) return err;
  if (err.code === '23505') return new ApiError(409, 'سجل مكرر (رقم المعاملة أو الجلسة أو مفتاح التكرار)');
  if (err.code === '23503') return new ApiError(400, 'مرجع مرتبط غير موجود أو غير صالح');
  if (err.code === '23514') return new ApiError(400, 'قيمة تخالف قيود قاعدة البيانات');
  if (err.code === 'P0001') return new ApiError(400, err.message);
  return err;
}

async function ensurePos(client, companyId) {
  const { rows } = await client.query(
    `SELECT public.fn_is_module_enabled($1,'pos') AS ok`, [companyId]);
  if (!rows[0]?.ok) throw new ApiError(403, 'وحدة نقاط البيع غير مفعلة لهذه الشركة');
}

// ═══════════════════════════════════════════════════════════════
// الجلسات
// ═══════════════════════════════════════════════════════════════
async function listSessions(companyId, filters = {}) {
  return PosSession.list(companyId, filters);
}

async function openSession(companyId, userId, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensurePos(client, companyId);
    if (!payload.cash_register_id) throw new ApiError(400, 'الصندوق (cash_register_id) مطلوب');

    const { rows: regRows } = await client.query(
      `SELECT * FROM cash_registers WHERE id=$1 AND company_id=$2 AND is_active=true`,
      [payload.cash_register_id, companyId]
    );
    if (!regRows.length) throw new ApiError(400, 'الصندوق غير موجود أو غير مفعل');
    const register = regRows[0];

    const opening = round2(Number(payload.opening_balance || 0));
    if (opening < 0) throw new ApiError(400, 'الرصيد الافتتاحي لا يمكن أن يكون سالباً');

    const shift = await P.resolveShift(client, companyId, register, userId, opening);

    let warehouseId = payload.warehouse_id || null;
    if (!warehouseId) warehouseId = await P.getSetting(client, companyId, 'pos_default_warehouse_id', null);
    if (!warehouseId) {
      const { rows } = await client.query(
        `SELECT id FROM warehouses WHERE company_id=$1 AND is_active=true
          ORDER BY is_default DESC, created_at ASC LIMIT 1`, [companyId]);
      warehouseId = rows[0]?.id || null;
    }
    if (!warehouseId) throw new ApiError(400, 'لا يوجد مستودع — حدّد مستودع نقاط البيع');

    const num = await NumberingService.next(client, companyId, 'pos_session', { prefix: 'SES-', pad: 5 });

    const { rows } = await client.query(
      `INSERT INTO pos_sessions
         (company_id, cash_register_id, cash_register_shift_id, warehouse_id,
          session_number, opened_by, opening_balance, status, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8) RETURNING *`,
      [companyId, register.id, shift?.id || null, warehouseId, num, userId, opening, payload.notes || null]
    );
    const session = rows[0];

    if (opening > 0) {
      await client.query(
        `INSERT INTO pos_drawer_movements
           (company_id, pos_session_id, movement_type, amount, reason, performed_by)
         VALUES ($1,$2,'opening',$3,'رصيد افتتاحي',$4)`,
        [companyId, session.id, opening, userId]
      );
    }
    return session;
  });
}

async function closeSession(companyId, userId, sessionId, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensurePos(client, companyId);
    const s = await PosSession.lockById(companyId, sessionId, client);
    if (!s) throw new ApiError(404, 'الجلسة غير موجودة');
    if (s.status !== 'open') throw new ApiError(400, `الجلسة ليست مفتوحة (${s.status})`);

    const counted = round2(Number(payload.closing_balance || 0));
    if (counted < 0) throw new ApiError(400, 'الرصيد المعدود لا يمكن أن يكون سالباً');

    // المتوقع = افتتاحي + نقدي مقبوض + إيداعات − مسحوبات
    const expected = round2(
      Number(s.opening_balance) + Number(s.total_cash || 0)
      + Number(s.total_cash_in || 0) - Number(s.total_cash_out || 0)
    );

    const { rows } = await client.query(
      `UPDATE pos_sessions
          SET status='closed', closing_balance=$3, expected_balance=$4, actual_balance=$3,
              closed_by=$5, closed_at=now(),
              notes = COALESCE(notes || E'\n', '') || COALESCE($6,''),
              updated_at=now()
        WHERE id=$1 AND company_id=$2 RETURNING *`,
      [sessionId, companyId, counted, expected, userId, payload.notes || null]
    );

    // ربط الوردية: pending_review إن كان الصندوق يشترط الاعتماد، وإلا closed
    if (s.cash_register_shift_id) {
      const { rows: sh } = await client.query(
        `SELECT * FROM cash_register_shifts WHERE id=$1 AND company_id=$2 FOR UPDATE`,
        [s.cash_register_shift_id, companyId]
      );
      const shift = sh[0];
      if (shift && shift.status === 'open') {
        const { rows: reg } = await client.query(
          `SELECT require_shift_close_approval FROM cash_registers WHERE id=$1`, [s.cash_register_id]);
        const needApproval = reg[0]?.require_shift_close_approval !== false;

        const shiftExpected = round2(
          Number(shift.opening_balance) + Number(shift.total_receipts) - Number(shift.total_payments)
          + Number(shift.total_transfers_in) - Number(shift.total_transfers_out)
        );

        await client.query(
          `UPDATE cash_register_shifts
              SET status = $3,
                  expected_closing_balance = $4,
                  actual_closing_balance   = $5,
                  closed_by = $6, closed_at = now(),
                  reviewed_by = CASE WHEN $3='closed' THEN $6 ELSE reviewed_by END,
                  reviewed_at = CASE WHEN $3='closed' THEN now() ELSE reviewed_at END,
                  review_notes = $7,
                  updated_at = now()
            WHERE id = $1 AND company_id = $2`,
          [shift.id, companyId, needApproval ? 'pending_review' : 'closed',
           shiftExpected, counted, userId, payload.notes || null]
        );
      }
    }

    await client.query(
      `INSERT INTO pos_drawer_movements
         (company_id, pos_session_id, movement_type, amount, reason, performed_by)
       VALUES ($1,$2,'closing',$3,'جرد الإغلاق',$4)`,
      [companyId, sessionId, counted, userId]
    );

    return rows[0];
  });
}

// ═══════════════════════════════════════════════════════════════
// المعاملات
// ═══════════════════════════════════════════════════════════════
async function listTransactions(companyId, filters = {}) {
  return PosTransaction.list(companyId, filters);
}

async function getTransactionById(companyId, id) {
  const tx = await PosTransaction.findById(companyId, id);
  if (!tx) throw new ApiError(404, 'المعاملة غير موجودة');
  return tx;
}

async function createTransaction(companyId, userId, payload, canOverridePharma = false) {
  return runInTx(companyId, userId, async (client) => {
    await ensurePos(client, companyId);

    if (!payload.pos_session_id) throw new ApiError(400, 'الجلسة (pos_session_id) مطلوبة');
    const session = await PosSession.lockById(companyId, payload.pos_session_id, client);
    if (!session) throw new ApiError(404, 'الجلسة غير موجودة');
    if (session.status !== 'open') throw new ApiError(400, `الجلسة ليست مفتوحة (${session.status})`);

    const method = payload.payment_method || 'cash';
    if (method === 'mixed') {
      throw new ApiError(400, 'الدفع المختلط غير مدعوم في POS — استخدم «مجموعات الدفع المختلط»');
    }
    if (!SINGLE_METHODS.includes(method)) throw new ApiError(400, `طريقة دفع غير صالحة: ${method}`);

    const allowed = await P.getSetting(client, companyId, 'pos_allowed_payment_methods', ['cash','card','wallet']);
    if (Array.isArray(allowed) && !allowed.includes(method) && method !== 'credit') {
      throw new ApiError(400, `طريقة الدفع (${method}) غير مسموحة في الإعدادات`);
    }

    const { rows: regRows } = await client.query(
      `SELECT * FROM cash_registers WHERE id=$1 AND company_id=$2`,
      [session.cash_register_id, companyId]);
    const register = regRows[0];

    if (register.require_shift && !session.cash_register_shift_id) {
      throw new ApiError(400, 'الصندوق يشترط وردية مفتوحة — أعد فتح الجلسة');
    }

    const warehouseId = payload.warehouse_id || session.warehouse_id;
    if (!warehouseId) throw new ApiError(400, 'المستودع غير محدد للجلسة');

    const customerId = payload.customer_id || null;
    if (method === 'credit' && !customerId) {
      throw new ApiError(400, 'البيع الآجل يتطلب اختيار العميل');
    }

    // البنك مطلوب لغير النقدي/الآجل
    let bankAccountId = null;
    if (method === 'card' || method === 'wallet') {
      bankAccountId = payload.bank_account_id || null;
      if (!bankAccountId) throw new ApiError(400, 'البطاقة/المحفظة تتطلب حساباً بنكياً (bank_account_id)');
      const { rows: ba } = await client.query(
        `SELECT id FROM bank_accounts WHERE id=$1 AND company_id=$2 AND is_active=true`,
        [bankAccountId, companyId]);
      if (!ba.length) throw new ApiError(400, 'الحساب البنكي غير موجود أو غير مفعل');
    }

    if (!Array.isArray(payload.items) || !payload.items.length) {
      throw new ApiError(400, 'يجب إضافة بند واحد على الأقل');
    }

    const maxDisc = Number(await P.getSetting(client, companyId, 'pos_max_discount_rate', 100));
    const allowOverride = (await P.getSetting(client, companyId, 'pos_allow_price_override', false)) === true;
    const blockExpired = (await P.getSetting(client, companyId, 'pos_block_expired_sale', true)) !== false;

    const today = new Date().toISOString().slice(0, 10);
    const currencyId = register.currency_id;
    const exchangeRate = 1;

    // ── بناء البنود ──
    const items = [];
    let subtotal = 0;

    for (let i = 0; i < payload.items.length; i++) {
      const raw = payload.items[i];
      if (!raw.product_id) throw new ApiError(400, `البند #${i + 1}: المنتج مطلوب`);

      const { rows: pr } = await client.query(
        `SELECT p.*, t.rate AS tax_rate_val
           FROM products p
           LEFT JOIN tax_rates t ON t.id = p.tax_rate_id
          WHERE p.id=$1 AND p.company_id=$2 AND p.is_active=true`,
        [raw.product_id, companyId]);
      if (!pr.length) throw new ApiError(400, `المنتج غير موجود أو غير مفعل: ${raw.product_id}`);
      const p = pr[0];

      const qty = Number(raw.quantity);
      if (!Number.isFinite(qty) || qty <= 0) throw new ApiError(400, `البند #${i + 1}: الكمية يجب > 0`);

      // الوحدة ومعامل التحويل
      let unitId = raw.unit_id || p.base_unit_id || null;
      let conv = 1;
      let unitSalePrice = null;
      let minPrice = null;
      if (unitId) {
        const { rows: pu } = await client.query(
          `SELECT conversion_factor, sale_price, min_selling_price
             FROM product_units WHERE product_id=$1 AND unit_id=$2`,
          [p.id, unitId]);
        if (pu.length) {
          conv = Number(pu[0].conversion_factor || 1);
          unitSalePrice = pu[0].sale_price !== null ? Number(pu[0].sale_price) : null;
          minPrice = pu[0].min_selling_price !== null ? Number(pu[0].min_selling_price) : null;
        }
      }

      let price = round2(
        unitSalePrice ?? (Number(p.selling_price || 0) * conv)
      );
      if (raw.unit_price !== undefined && raw.unit_price !== null && raw.unit_price !== '') {
        if (!allowOverride) throw new ApiError(403, 'تعديل السعر غير مسموح — فعّل pos_allow_price_override');
        price = round2(Number(raw.unit_price));
      }
      if (price < 0) throw new ApiError(400, `البند #${i + 1}: السعر سالب`);
      if (minPrice !== null && price < minPrice) {
        throw new ApiError(400, `البند #${i + 1}: السعر أقل من الحد الأدنى (${minPrice})`);
      }

      const discRate = Number(raw.discount_rate || 0);
      if (discRate < 0 || discRate > 100) throw new ApiError(400, `البند #${i + 1}: نسبة خصم غير صالحة`);
      if (discRate > maxDisc) throw new ApiError(403, `الخصم يتجاوز الحد المسموح (${maxDisc}%)`);

      const gross = round2(qty * price);
      const lineDisc = round2((gross * discRate) / 100);
      const netBefore = round2(gross - lineDisc);
      const taxRate = Number(raw.tax_rate ?? p.tax_rate_val ?? 0);

      subtotal = round2(subtotal + netBefore);

      items.push({
        product_id: p.id,
        product_name: p.name,
        sku: p.sku,
        barcode: p.barcode,
        unit_id: unitId,
        conversion_factor: conv,
        quantity: qty,
        base_quantity: Math.round(qty * conv * 1000) / 1000,
        unit_price: price,
        discount_rate: discRate,
        discount_amount: lineDisc,
        net_before_inv: netBefore,
        tax_rate: taxRate,
        track_inventory: p.track_inventory === true,
        batch_id: raw.batch_id || null,
        revenue_account_id: p.revenue_account_id,
        inventory_account_id: p.inventory_account_id,
        cogs_account_id: p.cogs_account_id,
        sort_order: raw.sort_order ?? i,
      });
    }

    // ── خصم الفاتورة + توزيعه على البنود ──
    const invDiscRate = Number(payload.discount_rate || 0);
    if (invDiscRate < 0 || invDiscRate > 100) throw new ApiError(400, 'نسبة خصم الفاتورة غير صالحة');
    if (invDiscRate > maxDisc) throw new ApiError(403, `خصم الفاتورة يتجاوز الحد المسموح (${maxDisc}%)`);

    const invDisc = round2((subtotal * invDiscRate) / 100);
    let allocated = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      let share = 0;
      if (invDisc > 0 && subtotal > 0) {
        share = i === items.length - 1
          ? round2(invDisc - allocated)
          : round2((invDisc * it.net_before_inv) / subtotal);
      }
      allocated = round2(allocated + share);
      it.inv_discount = share;
      it.line_net = round2(it.net_before_inv - share);
      it.tax_amount = round2((it.line_net * it.tax_rate) / 100);
      it.line_total = round2(it.line_net + it.tax_amount);
    }

    const taxTotal = round2(items.reduce((s, i) => s + i.tax_amount, 0));
    const total = round2(items.reduce((s, i) => s + i.line_total, 0));
    if (total <= 0) throw new ApiError(400, 'إجمالي المعاملة يجب أن يكون أكبر من صفر');

    const pharma = await pharmaSafety.checkForTransaction(client, companyId, userId, {
      productIds: items.map(i => i.product_id),
      items: items.map(i => ({ product_id: i.product_id, quantity: i.base_quantity })),
      customerId,
      prescriptionId: payload.prescription_id || null,
      patient: payload.patient || {},
      sourceType: 'pos_transaction',
      referenceId: null,
      override: payload.pharma_override || null,
      canOverride: canOverridePharma,
    });

    const paid = method === 'credit' ? 0 : round2(payload.paid_amount ?? total);
    if (method !== 'credit' && paid + 0.005 < total) {
      throw new ApiError(400, 'المبلغ المدفوع أقل من الإجمالي — البيع الآجل استخدم payment_method=credit');
    }
    const change = round2(Math.max(0, paid - total));

    // ── إنشاء المعاملة ──
    const txNumber = await NumberingService.next(client, companyId, 'pos_transaction', { prefix: 'POS-', pad: 6 });

    const { rows: txRows } = await client.query(
      `INSERT INTO pos_transactions
         (company_id, pos_session_id, transaction_number, transaction_type,
          customer_id, customer_name, customer_phone,
          subtotal, discount_rate, discount_amount, tax_total, total,
          paid_amount, change_amount, payment_method, payment_reference,
          status, cashier_user_id, notes,
          warehouse_id, currency_id, exchange_rate, cost_center_id,
          cash_register_id, bank_account_id, idempotency_key)
       VALUES ($1,$2,$3,'sale',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,
               'pending',$16,$17,$18,$19,$20,$21,$22,$23,$24)
       RETURNING *`,
      [companyId, session.id, txNumber, customerId,
       payload.customer_name || null, payload.customer_phone || null,
       subtotal, invDiscRate, invDisc, taxTotal, total,
       paid, change, method, payload.payment_reference || null,
       userId, payload.notes || null,
       warehouseId, currencyId, exchangeRate, payload.cost_center_id || null,
       method === 'cash' ? session.cash_register_id : null,
       bankAccountId,
       payload.idempotency_key || null]
    );
    const tx = txRows[0];
    tx.created_at_date = today;

    // ── البنود + المخزون + التكلفة ──
    let totalCost = 0;
    for (const it of items) {
      const { rows: ir } = await client.query(
        `INSERT INTO pos_transaction_items
           (company_id, pos_transaction_id, product_id, product_name, sku, barcode,
            unit_id, quantity, unit_price, discount_rate, discount_amount,
            tax_rate, tax_amount, line_total, batch_id, sort_order,
            conversion_factor, base_quantity)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         RETURNING id`,
        [companyId, tx.id, it.product_id, it.product_name, it.sku, it.barcode,
         it.unit_id, it.quantity, it.unit_price, it.discount_rate,
         round2(it.discount_amount + it.inv_discount),
         it.tax_rate, it.tax_amount, it.line_total, it.batch_id, it.sort_order,
         it.conversion_factor, it.base_quantity]
      );
      const itemId = ir[0].id;

      if (it.track_inventory) {
        const res = await P.deductStock(client, companyId, {
          itemId, productId: it.product_id, warehouseId,
          baseQty: it.base_quantity, batchId: it.batch_id,
          txId: tx.id, userId, date: today, blockExpired,
        });
        totalCost = round2(totalCost + res.totalCost);
        it.batch_id = res.consumed[0]?.batch_id || null;
      }
    }

    // ── الحسابات ──
    const arAcc  = await P.resolveAccount(client, companyId, ['1121','112'], '1121', 'ذمم العملاء', 'asset', ['11']);
    const vatAcc = await P.resolveAccount(client, companyId, ['2141','214'], '2141', 'ضريبة القيمة المضافة - مخرجات', 'liability', ['21']);
    const defRev = await P.resolveAccount(client, companyId, ['411','41'], '411', 'إيرادات المبيعات', 'revenue', ['4']);
    const defCogs = await P.resolveAccount(client, companyId, ['511','51'], '511', 'تكلفة البضاعة المباعة', 'expense', ['5']);
    const defInv = await P.resolveAccount(client, companyId, ['113'], '113', 'المخزون', 'asset', ['11']);

    let receiveAcc = arAcc;
    if (method === 'cash') {
      receiveAcc = register.account_id;
    } else if (method === 'card' || method === 'wallet') {
      const { rows } = await client.query(`SELECT account_id FROM bank_accounts WHERE id=$1`, [bankAccountId]);
      receiveAcc = rows[0].account_id;
    } else if (customerId) {
      const { rows } = await client.query(`SELECT account_id FROM customers WHERE id=$1`, [customerId]);
      receiveAcc = rows[0]?.account_id || arAcc;
    }

    // تجميع الإيراد حسب الحساب
    const revMap = new Map();
    for (const it of items) {
      const acc = it.revenue_account_id || defRev;
      revMap.set(acc, round2((revMap.get(acc) || 0) + it.line_net));
    }

    const revLines = [
      { account_id: receiveAcc, debit: total, credit: 0, description: 'تحصيل POS ' + txNumber },
    ];
    for (const [acc, amt] of revMap) {
      revLines.push({ account_id: acc, debit: 0, credit: amt, description: 'إيراد مبيعات POS ' + txNumber });
    }
    if (taxTotal > 0) {
      revLines.push({ account_id: vatAcc, debit: 0, credit: taxTotal, description: 'ضريبة مخرجات POS ' + txNumber });
    }

    const jeId = await P.createJournal(client, companyId, {
      date: today,
      description: 'مبيعات نقطة بيع ' + txNumber,
      sourceType: 'sales_invoice',
      sourceId: tx.id,
      userId,
      lines: revLines.map((l) => ({ ...l, cost_center_id: tx.cost_center_id })),
    });
    if (!jeId) throw new ApiError(500, 'فشل إنشاء قيد الإيراد');
    tx.journal_entry_id = jeId;

    // قيد التكلفة
    let cogsJeId = null;
    if (totalCost > 0) {
      const cogsMap = new Map(), invMap = new Map();
      for (const it of items) {
        if (!it.track_inventory) continue;
        const { rows } = await client.query(
          `SELECT total_cost FROM pos_transaction_items WHERE pos_transaction_id=$1 AND product_id=$2 AND sort_order=$3`,
          [tx.id, it.product_id, it.sort_order]);
        const c = Number(rows[0]?.total_cost || 0);
        if (c <= 0) continue;
        const ca = it.cogs_account_id || defCogs;
        const ia = it.inventory_account_id || defInv;
        cogsMap.set(ca, round2((cogsMap.get(ca) || 0) + c));
        invMap.set(ia, round2((invMap.get(ia) || 0) + c));
      }
      const cogsLines = [];
      for (const [acc, amt] of cogsMap) cogsLines.push({ account_id: acc, debit: amt, credit: 0, description: 'تكلفة مبيعات POS ' + txNumber });
      for (const [acc, amt] of invMap)  cogsLines.push({ account_id: acc, debit: 0, credit: amt, description: 'تخفيض مخزون POS ' + txNumber });

      cogsJeId = await P.createJournal(client, companyId, {
        date: today, description: 'تكلفة مبيعات نقطة بيع ' + txNumber,
        sourceType: 'sale_cogs', sourceId: tx.id, userId,
        lines: cogsLines.map((l) => ({ ...l, cost_center_id: tx.cost_center_id })),
      });
    }

    // ── الفاتورة ──
    const invoiceId = await P.createInvoice(client, companyId, { tx, items, userId });

    // ── السند + التوزيع ──
    let paymentId = null;
    if (method !== 'credit') {
      paymentId = await P.createPaymentAndAllocate(client, companyId, {
        tx, invoiceId, userId, shiftId: session.cash_register_shift_id,
      });
    }

    // ── تحديث المعاملة والجلسة ──
    const cashAmount = method === 'cash' ? total : 0;
    await client.query(
      `UPDATE pos_transactions
          SET status='completed', journal_entry_id=$3, cogs_journal_entry_id=$4,
              invoice_id=$5, payment_id=$6, total_cost=$7, pharma_check_id=$8,
              updated_at=now()
        WHERE id=$1 AND company_id=$2`,
      [tx.id, companyId, jeId, cogsJeId, invoiceId, paymentId, totalCost, pharma.check_id || null]
    );

    await client.query(
      `UPDATE pos_sessions
          SET total_sales = total_sales + $3,
              total_cash  = total_cash  + $4,
              total_discounts = total_discounts + $5,
              total_transactions = total_transactions + 1,
              updated_at = now()
        WHERE id=$1 AND company_id=$2`,
      [session.id, companyId, total, cashAmount, invDisc]
    );

    if (cashAmount > 0) {
      await client.query(
        `INSERT INTO pos_drawer_movements
           (company_id, pos_session_id, movement_type, amount, reason,
            reference_type, reference_id, performed_by)
         VALUES ($1,$2,'sale',$3,$4,'pos_transaction',$5,$6)`,
        [companyId, session.id, cashAmount, 'بيع نقدي ' + txNumber, tx.id, userId]
      );
    }

    return PosTransaction.findById(companyId, tx.id, client);
  });
}

// ═══════════════════════════════════════════════════════════════
// الإلغاء — عكس كامل (مخزون + توزيع + سند + قيود + فاتورة)
// ═══════════════════════════════════════════════════════════════
async function voidTransaction(companyId, userId, id, reason) {
  return runInTx(companyId, userId, async (client) => {
    await ensurePos(client, companyId);

    const { rows: txr } = await client.query(
      `SELECT * FROM pos_transactions WHERE id=$1 AND company_id=$2 FOR UPDATE`,
      [id, companyId]);
    if (!txr.length) throw new ApiError(404, 'المعاملة غير موجودة');
    const tx = txr[0];
    if (tx.status !== 'completed') throw new ApiError(400, `لا يمكن إلغاء معاملة في حالة (${tx.status})`);

    const today = new Date().toISOString().slice(0, 10);

    // 1) إرجاع المخزون
    const { rows: items } = await client.query(
      `SELECT * FROM pos_transaction_items WHERE pos_transaction_id=$1 AND company_id=$2`,
      [id, companyId]);
    for (const it of items) {
      await P.restoreStock(client, companyId, { itemId: it.id, txId: id, userId, date: today });
    }

    // 2) عكس التوزيعات + إلغاء السند
    if (tx.payment_id) {
      const { rows: allocs } = await client.query(
        `SELECT id FROM payment_allocations WHERE payment_id=$1 AND status='active'`, [tx.payment_id]);
      for (const a of allocs) {
        await client.query(`SELECT public.fn_reverse_payment_allocation($1,$2,$3)`,
          [a.id, userId, 'إلغاء معاملة POS ' + tx.transaction_number]);
      }
      const { rows: pay } = await client.query(`SELECT cash_register_shift_id, method, amount FROM payments WHERE id=$1`, [tx.payment_id]);
      if (pay[0]?.method === 'cash' && pay[0].cash_register_shift_id) {
        await P.bumpShiftReceipts(client, pay[0].cash_register_shift_id, -Number(pay[0].amount));
      }
      await client.query(
        `UPDATE payments SET status='cancelled', cancelled_by=$2, cancelled_at=now(),
                cancel_reason=$3, updated_at=now() WHERE id=$1`,
        [tx.payment_id, userId, reason || 'إلغاء معاملة POS']);
    }

    // 3) عكس القيود
    const revJe = await P.reverseJournal(client, companyId, {
      origJeId: tx.journal_entry_id, date: today,
      description: 'إلغاء مبيعات POS ' + tx.transaction_number,
      sourceType: 'sales_invoice', sourceId: tx.id, userId,
    });
    await P.reverseJournal(client, companyId, {
      origJeId: tx.cogs_journal_entry_id, date: today,
      description: 'إلغاء تكلفة POS ' + tx.transaction_number,
      sourceType: 'sale_cogs', sourceId: tx.id, userId,
    });

    // 4) إلغاء الفاتورة
    if (tx.invoice_id) {
      await client.query(`UPDATE invoices SET status='cancelled' WHERE id=$1 AND company_id=$2`,
        [tx.invoice_id, companyId]);
    }

    // 5) المعاملة + الجلسة
    await client.query(
      `UPDATE pos_transactions
          SET status='voided', voided_by=$3, voided_at=now(), void_reason=$4,
              reversal_journal_entry_id=$5, updated_at=now()
        WHERE id=$1 AND company_id=$2`,
      [id, companyId, userId, reason || null, revJe]
    );

    const cashBack = tx.payment_method === 'cash' ? Number(tx.total) : 0;
    await client.query(
      `UPDATE pos_sessions
          SET total_sales = GREATEST(0, total_sales - $3),
              total_cash  = GREATEST(0, total_cash  - $4),
              total_transactions = GREATEST(0, total_transactions - 1),
              updated_at = now()
        WHERE id=$1 AND company_id=$2`,
      [tx.pos_session_id, companyId, tx.total, cashBack]
    );

    if (cashBack > 0) {
      await client.query(
        `INSERT INTO pos_drawer_movements
           (company_id, pos_session_id, movement_type, amount, reason,
            reference_type, reference_id, performed_by)
         VALUES ($1,$2,'refund',$3,$4,'pos_transaction',$5,$6)`,
        [companyId, tx.pos_session_id, cashBack, 'إلغاء بيع ' + tx.transaction_number, id, userId]
      );
    }

    return PosTransaction.findById(companyId, id, client);
  });
}

module.exports = {
  listSessions, openSession, closeSession,
  listTransactions, getTransactionById, createTransaction, voidTransaction,
};