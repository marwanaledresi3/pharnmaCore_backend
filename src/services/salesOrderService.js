// services/salesOrderService.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const JournalEntry = require('../models/JournalEntry');
const CashRegister = require('../models/CashRegister');
const Payment = require('../models/Payment');
const NumberingService = require('./numberingService');
const currencyUtil = require('../utils/currency');
const { resolveBaseQuantity } = require('./helpers/units');
const { assertMinSellingPrice } = require('./helpers/pricing');
const BankAccount = require('../models/BankAccount');
const BankTransaction = require('../models/BankTransaction');
const CashRegisterShift = require('../models/CashRegisterShift');
const { setTenantContext } = require('./treasury/treasuryHelper');
const approvalEngine = require('./approvals/approvalEngineService');
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const STOCK_REF_SALES = 'sales';

/* ============================================================
 * إنشاء طلب بيع (draft)
 * ============================================================ */
const create = async (companyId, userId, payload) => {
  let exchangeRate = Number(payload.exchange_rate || 0);
  if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
    const ex = await currencyUtil.toBase(
      companyId, 1, payload.currency_id, payload.order_date
    );
    exchangeRate = Number(ex.rate);
  }
  if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
    throw new ApiError(400, 'Exchange rate must be > 0');
  }

  const paymentType = payload.payment_type || 'cash';
  if (!['cash', 'credit', 'partial'].includes(paymentType)) {
    throw new ApiError(400, 'payment_type must be cash, credit, or partial');
  }

  const paymentMethod =
    payload.payment_method || (paymentType !== 'credit' ? 'cash' : null);

  if (paymentMethod && !['cash', 'bank', 'cheque'].includes(paymentMethod)) {
    throw new ApiError(400, 'payment_method must be cash, bank, or cheque');
  }

  const paymentTermsDays = Number(payload.payment_terms_days || 0);
  if (!Number.isFinite(paymentTermsDays) || paymentTermsDays < 0) {
    throw new ApiError(400, 'payment_terms_days must be >= 0');
  }

  const invoiceDiscountRate = Number(payload.discount_rate || 0);
  if (!Number.isFinite(invoiceDiscountRate) || invoiceDiscountRate < 0 || invoiceDiscountRate > 100) {
    throw new ApiError(400, 'discount_rate must be between 0 and 100');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const number = await NumberingService.next(client, companyId, 'sales_order', {
      prefix: 'SO', pad: 5,
    });

    const cust = await client.query(
      `SELECT id FROM customers WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
      [payload.customer_id, companyId]
    );
    if (!cust.rowCount) throw new ApiError(400, 'Customer not found or inactive');

    const cur = await client.query(
      `SELECT id FROM currencies WHERE id = $1`,
      [payload.currency_id]
    );
    if (!cur.rowCount) throw new ApiError(400, 'Currency not found');

    let orderProjectId = payload.project_id || null;
    if (orderProjectId) {
      const proj = await client.query(
        `SELECT id FROM projects WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
        [orderProjectId, companyId]
      );
      if (!proj.rowCount) {
        throw new ApiError(400, 'Project not found or inactive');
      }
    }

    let orderWarehouseId = payload.warehouse_id || null;
    if (orderWarehouseId) {
      const wh = await client.query(
        `SELECT id FROM warehouses
         WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
        [orderWarehouseId, companyId]
      );
      if (!wh.rowCount) {
        throw new ApiError(400, 'Warehouse not found or inactive');
      }
    }

    let orderCashRegisterId = null;
    if (paymentType !== 'credit' && paymentMethod === 'cash') {
      const register = await CashRegister.resolveAccount(client, companyId, {
        cash_register_id: payload.cash_register_id || null,
        branch_id: payload.user_branch_id || null,
      });
      orderCashRegisterId = register.id;
    } else if (payload.cash_register_id) {
      const register = await CashRegister.resolveAccount(client, companyId, {
        cash_register_id: payload.cash_register_id,
      });
      orderCashRegisterId = register.id;
    }

    const totals = await calculateTotals(
      client,
      companyId,
      payload.items,
      invoiceDiscountRate
    );

    let paidAmount = Number(payload.paid_amount || 0);
    if (paymentType === 'cash') {
      paidAmount = totals.total;
    } else if (paymentType === 'credit') {
      paidAmount = 0;
    } else {
      if (paidAmount <= 0 || paidAmount >= totals.total) {
        throw new ApiError(
          400,
          'paid_amount must be > 0 and < total for partial payment'
        );
      }
    }

    const orderRes = await client.query(
      `INSERT INTO sales_orders
         (company_id, order_number, customer_id, project_id, order_date, currency_id, exchange_rate,
          subtotal, tax_total, total, status, created_by, warehouse_id, cash_register_id,
          payment_type, payment_method, payment_terms_days, paid_amount, discount_rate,
      quotation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'draft', $11, $12, $13,
               $14, $15, $16, $17, $18, $19)
       RETURNING id, order_number, project_id, status, subtotal, tax_total, total,
                 warehouse_id, cash_register_id,
                 payment_type, payment_method, payment_terms_days, paid_amount, discount_rate, quotation_id`,
      [
        companyId, number, payload.customer_id, orderProjectId,
        payload.order_date || new Date().toISOString().slice(0, 10),
        payload.currency_id, exchangeRate,
        totals.subtotal, totals.tax_total, totals.total, userId,
        orderWarehouseId, orderCashRegisterId,
        paymentType, paymentMethod, paymentTermsDays, paidAmount, invoiceDiscountRate,
        payload.quotation_id || null
      ]
    );
    const order = orderRes.rows[0];

    for (const item of totals.enrichedItems) {
      await client.query(
        `INSERT INTO sales_order_items
           (order_id, product_id, batch_id, quantity, unit_price, tax_rate, tax_amount, line_total,
            paid_quantity, bonus_quantity, discount_rate, discount_amount, net_unit_price,
            unit_id, conversion_factor)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          order.id, item.product_id, item.batch_id || null, item.quantity,
          item.unit_price, item.tax_rate, item.tax_amount, item.line_total,
          item.paid_quantity, item.bonus_quantity, item.discount_rate,
          item.discount_amount, item.net_unit_price,
          item.unit_id || null, item.conversion_factor || 1,
        ]
      );
    }

    await client.query('COMMIT');
    return {
      ...order,
      items: totals.enrichedItems,
      project_id: orderProjectId,
      warehouse_id: orderWarehouseId,
      cash_register_id: orderCashRegisterId,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

/* ============================================================
 * تأكيد طلب بيع (مرتبط بالصناديق والورديات والحسابات البنكية)
 * ============================================================ */
const confirm = async (companyId, userId, orderId, userBranchId = null, bankAccountId = null) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const orderRes = await client.query(
      `SELECT * FROM sales_orders WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [orderId, companyId]
    );
    const order = orderRes.rows[0];
    if (!order) throw new ApiError(404, 'Sales order not found');
    if (['pending_approval', 'returned_for_edit'].includes(order.status)) {
      throw new ApiError(400, 'أمر البيع بانتظار الاعتماد في مركز الموافقات');
    }
    if (!['draft', 'approved'].includes(order.status)) {
      throw new ApiError(400, 'Only draft or approved orders can be confirmed');
    }

    if (order.status === 'draft') {
      const approvalOutcome = await _submitSalesOrderToEngine(client, companyId, userId, order, userBranchId);
      if (!approvalOutcome.auto_approved) {
        await client.query('COMMIT');
        await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
        return {
          id: orderId,
          status: 'pending_approval',
          pending_approval: true,
          approval_request: approvalOutcome.request,
        };
      }
    }

    const accounts = await getDefaultAccounts(client, companyId);

    const itemsRes = await client.query(
      `SELECT soi.*, p.name AS product_name
       FROM sales_order_items soi
       JOIN products p ON p.id = soi.product_id
       WHERE soi.order_id = $1`,
      [orderId]
    );
    if (!itemsRes.rowCount) throw new ApiError(400, 'Order has no items');

    const exchange = await currencyUtil.toBase(companyId, 1, order.currency_id, order.order_date);
    const rate = Number(order.exchange_rate) > 0 ? Number(order.exchange_rate) : Number(exchange.rate);

    const totalBase    = round2(Number(order.total) * rate);
    const subtotalBase = round2(Number(order.subtotal) * rate);
    const taxBase      = round2(Number(order.tax_total) * rate);
    const discountBase = round2(subtotalBase + taxBase - totalBase);

    const rawPaid = order.payment_type === 'cash'
      ? Number(order.total)
      : order.payment_type === 'credit'
        ? 0
        : Number(order.paid_amount || 0);

    const paidBase = round2(rawPaid * rate);
    const remainingBase = round2(totalBase - paidBase);

    let resolvedRegister = null;
    let resolvedBank = null;
    let resolvedShiftId = null;
    let collectionAccountId = null;

    if (paidBase > 0) {
      const method = order.payment_method || 'cash';
      if (method === 'cash') {
        resolvedRegister = await CashRegister.resolveAccount(client, companyId, {
          cash_register_id: order.cash_register_id || null,
          branch_id: userBranchId,
        });
        const { register } = await CashRegister.lockAndGetBalance(client, companyId, resolvedRegister.id);
        const openShift = await CashRegisterShift.findOpenByRegister(client, companyId, register.id);
        if (register.require_shift && !openShift) {
          throw new ApiError(400, `يجب فتح وردية على الصندوق "${register.name}" قبل تأكيد طلب البيع النقدي`);
        }
        resolvedShiftId = openShift?.id || null;
        collectionAccountId = register.account_id;
      } else {
        let targetBankId = bankAccountId;
        if (!targetBankId) {
          const defBank = await client.query(
            `SELECT id FROM bank_accounts WHERE company_id = $1 AND is_active = TRUE
             ORDER BY is_default DESC, created_at ASC LIMIT 1`,
            [companyId]
          );
          if (defBank.rowCount) targetBankId = defBank.rows[0].id;
        }
        if (targetBankId) {
          const { account } = await BankAccount.lockAndGetBalance(client, companyId, targetBankId);
          resolvedBank = account;
          collectionAccountId = account.account_id;
        } else {
          if (!accounts.bank) throw new ApiError(500, 'Required bank account (1112) not found or inactive');
          collectionAccountId = accounts.bank;
        }
      }
    }

    for (const item of itemsRes.rows) {
      if (item.unit_id && Number(item.net_unit_price) > 0) {
        await assertMinSellingPrice(client, {
          productId: item.product_id,
          unitId: item.unit_id,
          sellingPrice: Number(item.net_unit_price),
        });
      }
    }

    const orderWarehouseId = order.warehouse_id || null;
    let totalCogs = 0;

    for (const item of itemsRes.rows) {
      const baseQty = Number(item.quantity) * Number(item.conversion_factor || 1);
      if (baseQty <= 0) throw new ApiError(400, `Invalid quantity for item ${item.id}`);

      const consumed = await consumeStock(
        client, companyId, item.product_id, baseQty, item.batch_id || null, orderWarehouseId
      );
      totalCogs += consumed.cogs;

      await client.query(
        `INSERT INTO stock_movements
           (company_id, warehouse_id, batch_id, movement_type, quantity, unit_cost,
            reference_type, reference_id, movement_date, created_by)
         SELECT $1, b.warehouse_id, b.id, 'out', $2, b.cost_price, $3, $4, $5, $6
         FROM product_batches b WHERE b.id = $7`,
        [companyId, baseQty, STOCK_REF_SALES, orderId, order.order_date, userId, consumed.batchId]
      );
    }

    const lines = [];
    if (paidBase > 0) {
      lines.push({
        account_id: collectionAccountId,
        debit: paidBase,
        credit: 0,
        description: resolvedRegister
          ? `مبيعات نقدية - ${resolvedRegister.name} (${order.order_number})`
          : resolvedBank
            ? `تحصيل مبيعات - ${resolvedBank.account_name} (${order.order_number})`
            : `تحصيل مبيعات (${order.order_number})`,
      });
    }
    if (remainingBase > 0) {
      lines.push({
        account_id: accounts.receivable,
        debit: remainingBase,
        credit: 0,
        description: `ذمم مبيعات ${order.order_number}`,
      });
    }

    const netRevenueBase = round2(subtotalBase - discountBase);
    lines.push({ account_id: accounts.revenue, credit: netRevenueBase, debit: 0, description: 'إيراد مبيعات' });
    if (taxBase > 0) lines.push({ account_id: accounts.vat, credit: taxBase, debit: 0, description: 'ضريبة القيمة المضافة' });
    if (totalCogs > 0) {
      lines.push(
        { account_id: accounts.cogs, debit: round2(totalCogs), credit: 0, description: 'تكلفة المبيعات' },
        { account_id: accounts.inventory, credit: round2(totalCogs), debit: 0, description: 'خصم مخزون' }
      );
    }

    const entry = await JournalEntry.create(client, companyId, {
      entry_date: order.order_date,
      project_id: order.project_id || null,
      description: `قيد طلب بيع ${order.order_number}`,
      source_type: 'sales',
      source_id: orderId,
      created_by: userId,
      lines,
    });
    await JournalEntry.post(client, companyId, entry.id, userId);

    if (rawPaid > 0) {
      const voucherNumber = await NumberingService.next(client, companyId, 'payment_receipt', {
        prefix: 'REC-', pad: 5,
      });

      const createdPayment = await Payment.create(client, companyId, {
        customer_id: order.customer_id,
        cash_register_id: resolvedRegister ? resolvedRegister.id : null,
        bank_account_id: resolvedBank ? resolvedBank.id : null,
        cash_register_shift_id: resolvedShiftId,
        counter_account_id: accounts.revenue,
        payment_type: 'receive',
        amount: rawPaid,
        currency_id: order.currency_id,
        exchange_rate: rate,
        payment_date: order.order_date,
        method: order.payment_method || 'cash',
        reference: order.order_number,
        voucher_number: voucherNumber,
        description: `تحصيل طلب بيع ${order.order_number}`,
        status: 'confirmed',
        journal_entry_id: entry.id,
        created_by: userId,
        confirmed_by: userId,
      });

      if (resolvedBank) {
        const txNum = await NumberingService.next(client, companyId, 'bank_transaction', { prefix: 'BNK-', pad: 5 });
        const bat = await BankTransaction.create(client, companyId, {
          bank_account_id: resolvedBank.id,
          transaction_number: txNum,
          transaction_date: order.order_date,
          transaction_type: 'receipt',
          direction: 'in',
          amount: rawPaid,
          currency_id: order.currency_id,
          exchange_rate: rate,
          counter_account_id: accounts.revenue,
          source_type: 'payment',
          source_id: createdPayment.id,
          movement_stage: 'cleared',
          reference_number: order.order_number,
          journal_entry_id: entry.id,
          status: 'posted',
          description: `تحصيل طلب بيع ${order.order_number}`,
          created_by: userId,
          posted_by: userId,
        });
        await client.query(`UPDATE payments SET bank_transaction_id = $1 WHERE id = $2`, [bat.id, createdPayment.id]);
      }
    }

    const finalRegisterId = resolvedRegister ? resolvedRegister.id : order.cash_register_id;
    await client.query(
      `UPDATE sales_orders
       SET status = 'confirmed', journal_entry_id = $1, cash_register_id = $2, paid_amount = $3
       WHERE id = $4`,
      [entry.id, finalRegisterId, rawPaid, orderId]
    );

    await client.query('COMMIT');
    return {
      id: orderId,
      status: 'confirmed',
      journal_entry_id: entry.id,
      cash_register_id: finalRegisterId,
      bank_account_id: resolvedBank?.id || null,
      total_cogs: round2(totalCogs),
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

/* ============================================================
 * إلغاء طلب بيع (مع إلغاء السند وعكس حركة البنك والتحقق من الرصيد السالب)
 * ============================================================ */
const cancel = async (companyId, userId, orderId) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const orderRes = await client.query(
      `SELECT * FROM sales_orders WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [orderId, companyId]
    );
    const order = orderRes.rows[0];
    if (!order) throw new ApiError(404, 'Sales order not found');
    if (!['draft', 'pending_approval', 'returned_for_edit', 'approved', 'confirmed'].includes(order.status)) {
      throw new ApiError(400, 'Order cannot be cancelled');
    }
    if (order.approval_request_id) {
      await client.query(
        `UPDATE approval_request_steps SET status = 'cancelled', is_active_step = FALSE
         WHERE request_id = $1 AND status IN ('pending', 'waiting')`,
        [order.approval_request_id]
      );
      await client.query(
        `UPDATE approval_requests SET status = 'cancelled', final_decision_by = $1, final_decision_at = NOW()
         WHERE id = $2 AND status IN ('pending', 'returned_for_edit')`,
        [userId, order.approval_request_id]
      );
    }

    if (order.status === 'confirmed') {
      const linkedPayments = await client.query(
        `SELECT * FROM payments
         WHERE company_id = $1 AND reference = $2 AND status = 'confirmed'
         FOR UPDATE`,
        [companyId, order.order_number]
      );
      for (const p of linkedPayments.rows) {
        const amtBase = round2(Number(p.amount) * Number(p.exchange_rate || 1));
        if (p.cash_register_id) {
          const { currentBalance } = await CashRegister.lockAndGetBalance(client, companyId, p.cash_register_id);
          if (currentBalance < amtBase - 0.01) {
            throw new ApiError(400, `لا يمكن إلغاء أمر البيع لأن رصيد الصندوق (${currentBalance}) سيصبح سالباً`);
          }
        } else if (p.bank_account_id) {
          const { currentBalance } = await BankAccount.lockAndGetBalance(client, companyId, p.bank_account_id);
          if (currentBalance < Number(p.amount) - 0.01) {
            throw new ApiError(400, `لا يمكن إلغاء أمر البيع لأن رصيد البنك (${currentBalance}) سيصبح سالباً`);
          }
        }
      }

      const movements = await client.query(
        `SELECT sm.batch_id, SUM(sm.quantity)::numeric AS total_qty
         FROM stock_movements sm
         WHERE sm.reference_type = $1 AND sm.reference_id = $2
         GROUP BY sm.batch_id`,
        [STOCK_REF_SALES, orderId]
      );

      for (const mv of movements.rows) {
        if (!mv.batch_id) continue;
        const upd = await client.query(
          `UPDATE product_batches SET quantity = quantity + $1 WHERE id = $2 RETURNING id`,
          [mv.total_qty, mv.batch_id]
        );
        if (!upd.rowCount) {
          throw new ApiError(500, `Batch ${mv.batch_id} not found during order cancel — data inconsistency`);
        }
      }

      for (const mv of movements.rows) {
        if (!mv.batch_id) continue;
        await client.query(
          `INSERT INTO stock_movements
             (company_id, warehouse_id, batch_id, movement_type, quantity, unit_cost,
              reference_type, reference_id, movement_date, created_by)
           SELECT $1, b.warehouse_id, b.id, 'in', $2, b.cost_price,
                  'adjustment', $3, CURRENT_DATE, $4
           FROM product_batches b WHERE b.id = $5`,
          [companyId, mv.total_qty, orderId, userId, mv.batch_id]
        );
      }

      if (order.journal_entry_id) {
        const original = await JournalEntry.findById(companyId, order.journal_entry_id, client);
        if (original && original.lines) {
          const reversedLines = original.lines.map((l) => ({
            account_id: l.account_id,
            debit: Number(l.credit),
            credit: Number(l.debit),
            description: `إلغاء: ${l.description || ''}`,
          }));
          const reverse = await JournalEntry.create(client, companyId, {
            entry_date: new Date().toISOString().slice(0, 10),
            project_id: order.project_id || null,
            description: `إلغاء أمر بيع ${order.order_number}`,
            source_type: 'adjustment',
            source_id: orderId,
            created_by: userId,
            lines: reversedLines,
          });
          await JournalEntry.post(client, companyId, reverse.id, userId);
        }
      }

      for (const p of linkedPayments.rows) {
        if (p.bank_transaction_id) {
          const btxRes = await client.query(
            `SELECT * FROM bank_account_transactions WHERE id = $1 AND company_id = $2`,
            [p.bank_transaction_id, companyId]
          );
          if (btxRes.rowCount && btxRes.rows[0].movement_stage !== 'reversed') {
            const btx = btxRes.rows[0];
            const revNum = await NumberingService.next(client, companyId, 'bank_transaction', { prefix: 'BNK-', pad: 5 });
            await BankTransaction.create(client, companyId, {
              bank_account_id: btx.bank_account_id,
              transaction_number: revNum,
              transaction_date: new Date().toISOString().slice(0, 10),
              transaction_type: 'adjustment',
              direction: btx.direction === 'in' ? 'out' : 'in',
              amount: btx.amount,
              currency_id: btx.currency_id,
              exchange_rate: btx.exchange_rate,
              counter_account_id: btx.counter_account_id,
              source_type: 'payment',
              source_id: p.id,
              movement_stage: 'reversed',
              reversal_of_id: btx.id,
              status: 'posted',
              description: `عكس حركة إلغاء طلب بيع ${order.order_number}`,
              created_by: userId,
              posted_by: userId,
            });
            await client.query(
              `UPDATE bank_account_transactions SET movement_stage = 'reversed', cancelled_by = $1, cancelled_at = NOW() WHERE id = $2`,
              [userId, btx.id]
            );
          }
        }
        await client.query(
          `UPDATE payments SET status = 'cancelled', cancelled_by = $1, cancelled_at = NOW(), cancel_reason = 'إلغاء طلب بيع'
           WHERE id = $2`,
          [userId, p.id]
        );
      }
    }

    await client.query(`UPDATE sales_orders SET status = 'cancelled' WHERE id = $1`, [orderId]);

    await client.query('COMMIT');
    return { id: orderId, status: 'cancelled' };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

/* ============================================================
 * حساب المجاميع + الوحدات
 * ============================================================ */
async function calculateTotals(client, companyId, items, invoiceDiscountRate = 0) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ApiError(400, 'At least one item is required');
  }

  const enrichedItems = [];
  let subtotal = 0;
  let taxTotal = 0;

  for (const item of items) {
    const p = await client.query(
      `SELECT id FROM products WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
      [item.product_id, companyId]
    );
    if (!p.rowCount) throw new ApiError(400, `Product ${item.product_id} not found`);

    const paidQty = Number(item.paid_quantity ?? item.quantity);
    const bonusQty = Number(item.bonus_quantity || 0);
    const totalPhysicalQty = paidQty + bonusQty;
    const price = Number(item.unit_price);

    if (!Number.isFinite(paidQty) || paidQty <= 0) {
      throw new ApiError(400, 'Paid quantity must be > 0');
    }
    if (!Number.isFinite(bonusQty) || bonusQty < 0) {
      throw new ApiError(400, 'Bonus quantity must be >= 0');
    }
    if (!Number.isFinite(price) || price < 0) {
      throw new ApiError(400, 'Price must be >= 0');
    }

    let conversionFactor = 1;
    if (item.unit_id) {
      const resolved = await resolveBaseQuantity(client, {
        productId: item.product_id,
        unitId: item.unit_id,
        quantity: 1,
      });
      conversionFactor = resolved.conversionFactor;
    }

    const grossSubtotal = paidQty * price;
    const netSubtotal = grossSubtotal;
    const netUnitPrice = paidQty > 0 ? round2(netSubtotal / paidQty) : 0;

    if (item.unit_id) {
      await assertMinSellingPrice(client, {
        productId: item.product_id,
        unitId: item.unit_id,
        sellingPrice: netUnitPrice,
      });
    }

    const taxRate = Number(item.tax_rate || 0);
    const taxAmount = netSubtotal * (taxRate / 100);
    const lineTotal = netSubtotal + taxAmount;

    subtotal += netSubtotal;
    taxTotal += taxAmount;

    enrichedItems.push({
      product_id: item.product_id,
      batch_id: item.batch_id || null,
      unit_id: item.unit_id || null,
      conversion_factor: conversionFactor,
      paid_quantity: paidQty,
      bonus_quantity: bonusQty,
      quantity: totalPhysicalQty,
      base_quantity: round2(totalPhysicalQty * conversionFactor),
      unit_price: price,
      discount_rate: 0,
      discount_amount: 0,
      net_unit_price: netUnitPrice,
      tax_rate: taxRate,
      tax_amount: round2(taxAmount),
      line_total: round2(lineTotal),
    });
  }

  const discountAmount = subtotal * (invoiceDiscountRate / 100);
  const netAfterDiscount = subtotal - discountAmount;

  return {
    subtotal: round2(subtotal),
    discount_amount: round2(discountAmount),
    net_after_discount: round2(netAfterDiscount),
    tax_total: round2(taxTotal),
    total: round2(netAfterDiscount + taxTotal),
    enrichedItems,
  };
}

/* ============================================================
 * استهلاك المخزون FIFO
 * ============================================================ */
async function consumeStock(
  client,
  companyId,
  productId,
  requiredQty,
  preferredBatchId = null,
  warehouseId = null
) {
  let remaining = Number(requiredQty);
  if (!Number.isFinite(remaining) || remaining <= 0) {
    throw new ApiError(400, 'Required quantity must be > 0');
  }

  let totalCogs = 0;
  let firstBatchId = null;
  let query;
  let params;

  if (preferredBatchId) {
    query = `
      SELECT id, quantity, cost_price
      FROM product_batches
      WHERE id = $1 AND product_id = $2 AND company_id = $3
        AND quantity > 0
        AND (expiry_date IS NULL OR expiry_date > CURRENT_DATE)
      FOR UPDATE
    `;
    params = [preferredBatchId, productId, companyId];
  } else if (warehouseId) {
    query = `
      SELECT id, quantity, cost_price
      FROM product_batches
      WHERE product_id = $1
        AND company_id = $2
        AND warehouse_id = $3
        AND quantity > 0
        AND (expiry_date IS NULL OR expiry_date > CURRENT_DATE)
      ORDER BY expiry_date ASC NULLS LAST, created_at ASC
      FOR UPDATE
    `;
    params = [productId, companyId, warehouseId];
  } else {
    query = `
      SELECT id, quantity, cost_price
      FROM product_batches
      WHERE product_id = $1 AND company_id = $2
        AND quantity > 0
        AND (expiry_date IS NULL OR expiry_date > CURRENT_DATE)
      ORDER BY expiry_date ASC NULLS LAST, created_at ASC
      FOR UPDATE
    `;
    params = [productId, companyId];
  }

  const batches = await client.query(query, params);
  if (!batches.rowCount) {
    const scope = preferredBatchId
      ? `batch ${preferredBatchId}`
      : warehouseId
        ? `warehouse ${warehouseId}`
        : 'any warehouse';
    throw new ApiError(
      400,
      `No stock available for product ${productId} in ${scope} (all batches may be expired or reserved)`
    );
  }

  for (const batch of batches.rows) {
    if (remaining <= 0) break;

    const available = Number(batch.quantity);
    const take = Math.min(available, remaining);
    if (take <= 0) continue;

    await client.query(
      `UPDATE product_batches SET quantity = quantity - $1 WHERE id = $2`,
      [take, batch.id]
    );

    totalCogs += take * Number(batch.cost_price);
    remaining -= take;
    if (!firstBatchId) firstBatchId = batch.id;
  }

  if (remaining > 0.001) {
    const scope = preferredBatchId
      ? `batch ${preferredBatchId}`
      : warehouseId
        ? `warehouse ${warehouseId}`
        : 'any warehouse';
    throw new ApiError(
      400,
      `Insufficient stock for product ${productId} in ${scope} (missing ${round2(remaining)})`
    );
  }

  return { batchId: firstBatchId, cogs: round2(totalCogs) };
}

/* ============================================================
 * جلب الحسابات الافتراضية
 * ============================================================ */
async function getDefaultAccounts(client, companyId) {
  const requiredCodes = {
    receivable: '112',
    revenue: '411',
    vat: '213',
    cogs: '511',
    inventory: '113',
  };
  const optionalCodes = {
    bank: '1112',
  };

  const allCodes = [...Object.values(requiredCodes), ...Object.values(optionalCodes)];

  const r = await client.query(
    `SELECT code, id FROM chart_of_accounts
     WHERE company_id = $1 AND code = ANY($2::text[]) AND is_active = TRUE`,
    [companyId, allCodes]
  );

  const map = {};
  for (const row of r.rows) {
    const reqKey = Object.keys(requiredCodes).find((k) => requiredCodes[k] === row.code);
    if (reqKey) map[reqKey] = row.id;

    const optKey = Object.keys(optionalCodes).find((k) => optionalCodes[k] === row.code);
    if (optKey) map[optKey] = row.id;
  }

  for (const [key, code] of Object.entries(requiredCodes)) {
    if (!map[key]) {
      throw new ApiError(500, `Required account ${code} (${key}) not found or inactive`);
    }
  }

  return map;
}

async function _submitSalesOrderToEngine(client, companyId, userId, order, userBranchId = null) {
  const rate = Number(order.exchange_rate) > 0 ? Number(order.exchange_rate) : 1;
  const amountBase = round2(Number(order.total || 0) * rate);

  let outcome = await approvalEngine.submitDocument(
    companyId,
    userId,
    {
      document_type: 'sales_order',
      entity_table: 'sales_orders',
      entity_id: order.id,
      document_number: order.order_number,
      title: `أمر بيع ${order.order_number}`,
      amount: amountBase,
      currency_id: order.currency_id,
      branch_id: userBranchId,
      payment_type: order.payment_type,
      discount_rate: Number(order.discount_rate || 0),
      metadata: {
        customer_id: order.customer_id,
        project_id: order.project_id || null,
        discount_rate: Number(order.discount_rate || 0),
      },
    },
    client
  );

  if (outcome.auto_approved && Number(order.discount_rate || 0) > 0) {
    outcome = await approvalEngine.submitDocument(
      companyId,
      userId,
      {
        document_type: 'sales_discount',
        entity_table: 'sales_orders',
        entity_id: order.id,
        document_number: order.order_number,
        title: `اعتماد خصم ${order.discount_rate}% على أمر بيع ${order.order_number}`,
        amount: amountBase,
        currency_id: order.currency_id,
        branch_id: userBranchId,
        payment_type: order.payment_type,
        discount_rate: Number(order.discount_rate || 0),
        metadata: {
          customer_id: order.customer_id,
          project_id: order.project_id || null,
          discount_rate: Number(order.discount_rate),
        },
      },
      client
    );
  }

  if (outcome.auto_approved) {
    await client.query(
      `UPDATE sales_orders SET status = 'approved' WHERE id = $1 AND company_id = $2`,
      [order.id, companyId]
    );
  }
  return outcome;
}

const submit = async (companyId, userId, orderId, userBranchId = null) => {
  const client = await pool.connect();
  let approvalOutcome = null;
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const r = await client.query(
      `SELECT * FROM sales_orders WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [orderId, companyId]
    );
    if (!r.rowCount) throw new ApiError(404, 'Sales order not found');
    const order = r.rows[0];

    if (!['draft', 'returned_for_edit'].includes(order.status)) {
      throw new ApiError(400, `لا يمكن إرسال أمر بيع في حالة "${order.status}"`);
    }

    approvalOutcome = await _submitSalesOrderToEngine(client, companyId, userId, order, userBranchId);
    const updated = await client.query(
      `SELECT id, order_number, status, approval_request_id FROM sales_orders WHERE id = $1`,
      [orderId]
    );

    await client.query('COMMIT');
    await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
    return {
      ...updated.rows[0],
      auto_approved: approvalOutcome.auto_approved,
      approval_request: approvalOutcome.request,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

module.exports = { create, submit, confirm, cancel };