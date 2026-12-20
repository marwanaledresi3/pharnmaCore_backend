// services/purchaseOrder/confirm.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const NotificationService = require('../notificationService');
const QRService = require('../qrService');
const ReservationService = require('../reservationService');
const { confirmInventory } = require('./helpers/stock');
const { createSalesInvoiceForSupplier, createPurchaseInvoiceForBuyer } = require('./helpers/invoices');
const { createBuyerJournalEntry, createSupplierJournalEntries } = require('./helpers/journal');
const { handlePayment } = require('./helpers/payment');
const { updateProductCost } = require('./helpers/products');
const { markQRUsed } = require('./helpers/qr');

const approvalEngine = require('../approvals/approvalEngineService');
const { submitPurchaseOrderInTx } = require('./submit');
const { setTenantContext } = require('../treasury/treasuryHelper');
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

async function safeRollback(client, orderId) {
  try {
    await client.query('ROLLBACK');
    return false;
  } catch (err) {
    console.error(`[confirm] ROLLBACK failed for order ${orderId || 'unknown'}:`, err.message);
    return true;
  }
}

function resolveItemUnitCostBase(item) {
  const factor = Number(item.conversion_factor) || 1;
  if (factor <= 0) {
    throw new ApiError(500, `Invalid conversion_factor for item ${item.id}`);
  }

  const paidQty = Number(item.paid_quantity) || 0;
  const totalQty = Number(item.quantity) || 0;
  const bonusQty = Number(item.bonus_quantity) || 0;

  let pricePerSelectedUnit;
  const rawNet = item.net_unit_price;
  if (rawNet !== null && rawNet !== undefined && rawNet !== '' && Number.isFinite(Number(rawNet))) {
    pricePerSelectedUnit = Number(rawNet);
  } else {
    const lineTotal = Number(item.line_total);
    const taxAmount = Number(item.tax_amount);
    const denom = bonusQty > 0 && paidQty > 0 ? paidQty : totalQty;
    pricePerSelectedUnit =
      denom > 0 && Number.isFinite(lineTotal) && Number.isFinite(taxAmount)
        ? round2((lineTotal - taxAmount) / denom)
        : Number(item.unit_price);
  }

  if (!Number.isFinite(pricePerSelectedUnit) || pricePerSelectedUnit < 0) {
    throw new ApiError(500, `Invalid price for item ${item.id}`);
  }

  return round2(pricePerSelectedUnit / factor);
}

function computeWeightedItemsFallbackCost(productItems) {
  let qtySum = 0;
  let costSum = 0;

  for (const it of productItems) {
    const qty = Number(it.quantity) || 0;
    const unitCost = resolveItemUnitCostBase(it);
    if (qty > 0) {
      qtySum += qty;
      costSum += qty * unitCost;
    }
  }

  return qtySum > 0 ? round2(costSum / qtySum) : resolveItemUnitCostBase(productItems[0]);
}

async function confirm(companyId, userId, orderId, opts = {}) {
  const client = await pool.connect();
  let transactionStarted = false;
  let destroyClient = false;
  let result = null;
  let supplierCompanyId = null;
  let orderRef = null;
  let qrMarked = false;

  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    const { order, alreadyConfirmed } = await loadOrderForConfirm(client, companyId, orderId, {
      allowAlreadyConfirmedByToken: Boolean(opts.deliveryToken),
    });

    if (alreadyConfirmed) {
      await client.query('COMMIT');
      transactionStarted = false;
      return {
        id: order.id,
        status: 'confirmed',
        journal_entry_id: order.journal_entry_id || null,
        paid_amount: Number(order.paid_amount || 0),
        paid_at: order.paid_at || null,
        idempotent: true,
      };
    }

    orderRef = order;
    supplierCompanyId = order.supplier_company_id;
    await resolveNetworkProductsForBuyer(client, order, companyId);

    let approvalOutcome = null;
    if (!order.supplier_company_id && order.status === 'draft') {
      approvalOutcome = await submitPurchaseOrderInTx(client, companyId, userId, order);
      if (!approvalOutcome.auto_approved) {
        await client.query('COMMIT');
        transactionStarted = false;
        await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
        return {
          id: order.id,
          status: 'pending_approval',
          pending_approval: true,
          approval_request: approvalOutcome.request,
        };
      }
    }

    const totalNum = Number(order.total);
    if (!Number.isFinite(totalNum) || totalNum < 0) {
      throw new ApiError(500, `Invalid order.total: ${order.total}`);
    }

    const inventory = await confirmInventory(client, {
      order,
      buyerCompanyId: companyId,
      supplierCompanyId: order.supplier_company_id,
      userId,
    });
    if (!inventory || !Array.isArray(inventory.buyerBatches)) {
      throw new ApiError(500, `Invalid inventory result for order ${order.id}`);
    }

    if (order.supplier_company_id) {
      await ReservationService.consumeForOrder(client, {
        orderId: order.id,
        userId,
        orderDate: order.order_date,
      });
    }

    await updateProductCostsAndPrices(client, { companyId, order, inventory, userId });

    const purchaseInvoice = await createPurchaseInvoiceForBuyer(client, { order, userId });
    if (!purchaseInvoice?.id) {
      throw new ApiError(500, `Failed to create purchase invoice for order ${order.id}`);
    }

    const buyerEntryId = await createBuyerJournalEntry(client, { order, companyId, userId });

    await client.query(
      `UPDATE invoices SET journal_entry_id = $1 WHERE id = $2 AND company_id = $3`,
      [buyerEntryId, purchaseInvoice.id, companyId]
    );

    let salesInvoice = null;
    let supplierEntries = null;

    if (order.supplier_company_id) {
      try {
        await setTenantContext(client, order.supplier_company_id, userId);
        salesInvoice = await createSalesInvoiceForSupplier(client, { order, userId });
        supplierEntries = await createSupplierJournalEntries(client, {
          order,
          salesInvoice,
          inventory,
          userId,
        });
      } finally {
        await setTenantContext(client, companyId, userId);
      }
    }

    const payment = await handlePayment(client, {
      order,
      companyId,
      userId,
      supplierCompanyId: order.supplier_company_id,
      salesInvoiceId: salesInvoice?.id || null,
      purchaseInvoiceId: purchaseInvoice.id,
    });
    if (!payment) {
      throw new ApiError(500, `Payment processing returned empty result for order ${order.id}`);
    }

    if (opts.deliveryToken) {
      try {
        await markQRUsed(client, {
          token: opts.deliveryToken,
          userId,
          usedMode: opts.usedMode || 'authenticated',
        });
        qrMarked = true;
      } catch (qrErr) {
        console.error(`[confirm] markQRUsed failed for order ${order.id} (non-fatal):`, qrErr.message);
      }
    }

    const rate = Number(order.exchange_rate) > 0 ? Number(order.exchange_rate) : 1;
    const paidAmountOriginal =
      payment.paid_amount_original != null
        ? round2(payment.paid_amount_original)
        : round2(payment.paid_amount / rate);

    await client.query(
      `UPDATE purchase_orders
       SET status = 'confirmed',
           journal_entry_id = $1,
           paid_amount = $2,
           paid_at = $3,
           updated_at = NOW()
       WHERE id = $4 AND company_id = $5`,
      [buyerEntryId, paidAmountOriginal, payment.paid_at, order.id, companyId]
    );

    if (!opts.deliveryToken) {
      await QRService.revokeForOrder(client, order.id, {
        userId,
        reason: 'تم التأكيد عبر الزر العادي',
      });
    }

    await client.query('COMMIT');
    transactionStarted = false;

    if (approvalOutcome) {
      await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
    }

    result = {
      id: order.id,
      status: 'confirmed',
      journal_entry_id: buyerEntryId,
      purchase_invoice_id: purchaseInvoice.id,
      purchase_invoice_number: purchaseInvoice.invoice_number,
      sales_invoice_id: salesInvoice?.id || null,
      sales_invoice_number: salesInvoice?.invoice_number || null,
      supplier_journal_entries: supplierEntries,
      total_inventory_cost: inventory.totalCost,
      payment: {
        type: payment.type,
        paid_amount: payment.paid_amount,
        paid_at: payment.paid_at,
        payment_id: payment.payment_id || null,
      },
      qr_marked: qrMarked,
    };
  } catch (err) {
    if (transactionStarted) {
      destroyClient = await safeRollback(client, orderId);
    }
    throw err;
  } finally {
    client.release(destroyClient);
  }

  if (supplierCompanyId && orderRef) {
    const notifyClient = await pool.connect();
    let destroyNotifyClient = false;
    try {
      await setTenantContext(notifyClient, supplierCompanyId, userId);
      await NotificationService.purchaseOrderConfirmed(notifyClient, {
        order: orderRef,
        supplierCompanyId,
        confirmedBy: userId,
      });
    } catch (e) {
      destroyNotifyClient = true;
      console.error('[confirm] notification failed:', e.message);
    } finally {
      notifyClient.release(destroyNotifyClient);
    }
  }

  return result;
}

async function resolveNetworkProductsForBuyer(client, order, buyerCompanyId = order.company_id) {
  if (!order.supplier_company_id) return;

  const items = await client.query(
    `SELECT id, product_id, supplier_product_id
     FROM purchase_order_items
     WHERE order_id = $1`,
    [order.id]
  );

  for (const item of items.rows) {
    const buyerProduct = await client.query(
      `SELECT id FROM products WHERE id = $1 AND company_id = $2`,
      [item.product_id, buyerCompanyId]
    );
    if (buyerProduct.rowCount) continue;

    const supplierProductId = item.supplier_product_id || item.product_id;
    const supplierProduct = await client.query(
      `SELECT id, name, global_product_id
       FROM products
       WHERE id = $1 AND company_id = $2`,
      [supplierProductId, order.supplier_company_id]
    );
    if (!supplierProduct.rowCount) {
      throw new ApiError(
        400,
        `لم يتم العثور على منتج المورد "${supplierProductId}" في بيانات الشركة الموردة.`
      );
    }

    const source = supplierProduct.rows[0];
    const localProduct = source.global_product_id
      ? await client.query(
          `SELECT id FROM products
           WHERE company_id = $1 AND global_product_id = $2
           LIMIT 1`,
          [buyerCompanyId, source.global_product_id]
        )
      : { rowCount: 0, rows: [] };

    if (!localProduct.rowCount) {
      throw new ApiError(
        400,
        `المنتج "${source.name}" غير مرتبط بمنتج محلي. اربطه بالمنتج العالمي المطابق ثم أعد تأكيد الاستلام.`
      );
    }

    await client.query(
      `UPDATE purchase_order_items
       SET product_id = $1, supplier_product_id = $2
       WHERE id = $3 AND order_id = $4`,
      [localProduct.rows[0].id, supplierProductId, item.id, order.id]
    );
  }
}

async function updateProductCostsAndPrices(client, { companyId, order, inventory, userId }) {
  const batchesByProduct = new Map();
  for (const b of inventory.buyerBatches) {
    const list = batchesByProduct.get(b.product_id) || [];
    list.push(b);
    batchesByProduct.set(b.product_id, list);
  }

  const itemsRes = await client.query(
    `SELECT id, product_id, net_unit_price, unit_price, conversion_factor, paid_quantity,
            bonus_quantity, quantity, line_total, tax_amount, unit_id, min_selling_price
     FROM purchase_order_items
     WHERE order_id = $1`,
    [order.id]
  );

  const itemsByProduct = new Map();
  for (const it of itemsRes.rows) {
    const list = itemsByProduct.get(it.product_id) || [];
    list.push(it);
    itemsByProduct.set(it.product_id, list);
  }

  for (const [productId, batches] of batchesByProduct.entries()) {
    const productItems = itemsByProduct.get(productId);
    if (!productItems || !productItems.length) {
      throw new ApiError(500, `Purchase order item not found for product ${productId}`);
    }

    let totalQty = 0;
    let weightedCostSum = 0;
    let hasPositiveBatchCost = false;

    for (const b of batches) {
      const qty = Number(b.quantity) || 0;
      const rawCost = b.unit_cost ?? b.unit_cost_base;
      const unitCost = rawCost !== null && rawCost !== undefined ? Number(rawCost) : NaN;
      if (qty > 0 && Number.isFinite(unitCost)) {
        if (unitCost > 0) hasPositiveBatchCost = true;
        totalQty += qty;
        weightedCostSum += qty * unitCost;
      }
    }

    const fallbackCost = computeWeightedItemsFallbackCost(productItems);
    // إذا لم تُعد الدفعات تكلفة موجبة (مثلاً غياب unit_cost أو تصفيرها)، نعتمد متوسط البنود الاحتياطي
    const weightedUnitCost =
      hasPositiveBatchCost && totalQty > 0 ? round2(weightedCostSum / totalQty) : fallbackCost;

    await updateProductCost(client, {
      companyId,
      productId,
      unitCost: weightedUnitCost,
      referenceId: order.id,
      userId,
    });

    for (const item of productItems) {
      const minSelling = Number(item.min_selling_price);
      if (Number.isFinite(minSelling) && minSelling > 0 && item.unit_id) {
        await client.query(
          `UPDATE product_units pu
           SET min_selling_price = $1
           FROM products p
           WHERE pu.product_id = p.id
             AND pu.product_id = $2
             AND pu.unit_id = $3
             AND p.company_id = $4`,
          [round2(minSelling), productId, item.unit_id, companyId]
        );
      }
    }
  }
}

async function loadOrderForConfirm(client, companyId, orderId, { allowAlreadyConfirmedByToken = false } = {}) {
  const r = await client.query(
    `SELECT po.*, s.name AS supplier_name
     FROM purchase_orders po
     JOIN suppliers s ON s.id = po.supplier_id
     WHERE po.id = $1 AND po.company_id = $2
     FOR UPDATE`,
    [orderId, companyId]
  );
  const order = r.rows[0];
  if (!order) throw new ApiError(404, 'Purchase order not found');

  if (allowAlreadyConfirmedByToken && order.status === 'confirmed') {
    return { order, alreadyConfirmed: true };
  }

  if (order.supplier_company_id) {
    if (order.status !== 'approved') {
      throw new ApiError(400, 'Network purchase orders must be approved by the supplier first');
    }
  } else {
    if (['pending_approval', 'returned_for_edit'].includes(order.status)) {
      throw new ApiError(400, 'أمر الشراء بانتظار الاعتماد في مركز الموافقات');
    }
    if (!['draft', 'approved'].includes(order.status)) {
      throw new ApiError(400, 'Only draft or approved local purchase orders can be confirmed');
    }
  }

  return { order, alreadyConfirmed: false };
}

async function confirmByToken(companyId, userId, token, opts = {}) {
  const peekClient = await pool.connect();
  let destroyPeekClient = false;
  let payload;
  try {
    await setTenantContext(peekClient, companyId, userId);
    const verified = await QRService.verify(peekClient, token, {
      mode: 'authenticated',
      userCompanyId: companyId,
    });
    payload = verified.payload;
  } catch (err) {
    destroyPeekClient = true;
    throw err;
  } finally {
    peekClient.release(destroyPeekClient);
  }

  return confirm(companyId, userId, payload.order_id, {
    deliveryToken: token,
    usedMode: opts.usedMode || 'authenticated',
  });
}

module.exports = { confirm, confirmByToken };
