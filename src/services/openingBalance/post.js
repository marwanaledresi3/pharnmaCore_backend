// services/openingBalance/post.js
const ApiError = require('../../errors/ApiError');
const OpeningBalance = require('../../models/OpeningBalance');
const { withTenantTx } = require('../treasury/treasuryHelper');

async function normalizeInventoryUnits(client, companyId, inventory = []) {
  const normalized = [];

  for (const item of inventory) {
    let quantity = Number(item.quantity || 0);
    let unitCost = Number(item.unit_cost || 0);

    if (item.unit_id) {
      const pu = await client.query(
        `SELECT pu.conversion_factor
         FROM product_units pu
         JOIN products p ON p.id = pu.product_id
         WHERE pu.product_id = $1
           AND pu.unit_id = $2
           AND p.company_id = $3
         LIMIT 1`,
        [item.product_id, item.unit_id, companyId]
      );
      if (!pu.rowCount) {
        throw new ApiError(400, `الوحدة المحددة غير مرتبطة بالصنف (${item.product_id})`);
      }
      const factor = Number(pu.rows[0].conversion_factor || 1);
      quantity = Number((quantity * factor).toFixed(3));
      unitCost = Number((unitCost / factor).toFixed(2));
    }

    normalized.push({
      ...item,
      quantity,
      unit_cost: unitCost,
    });
  }

  return normalized;
}

async function post(companyId, userId, payload) {
  return withTenantTx(companyId, userId, async (client) => {
    const openingDate = payload.opening_date || new Date().toISOString().slice(0, 10);

    const inventory = Array.isArray(payload.inventory)
      ? await normalizeInventoryUnits(client, companyId, payload.inventory)
      : [];

    const dbPayload = {
      cash_registers: payload.cash_registers || [],
      bank_accounts: payload.bank_accounts || [],
      inventory,
      customers: payload.customers || [],
      suppliers: payload.suppliers || [],
      other_lines: payload.other_lines || [],
    };

    const totalItems =
      dbPayload.cash_registers.length +
      dbPayload.bank_accounts.length +
      dbPayload.inventory.length +
      dbPayload.customers.length +
      dbPayload.suppliers.length +
      dbPayload.other_lines.length;

    if (totalItems === 0) {
      throw new ApiError(400, 'يجب إدخال بند واحد على الأقل للأرصدة الافتتاحية');
    }

    const r = await client.query(
      `SELECT public.fn_post_opening_balances($1, $2, $3::jsonb, $4, $5, $6, $7) AS result`,
      [
        companyId,
        openingDate,
        JSON.stringify(dbPayload),
        userId,
        payload.auto_balance_account_id || null,
        payload.description || 'قيد الأرصدة الافتتاحية',
        payload.idempotency_key || null,
      ]
    );

    const result = r.rows[0]?.result;
    const entry = await OpeningBalance.findById(companyId, result.journal_entry_id, client);

    return {
      ...result,
      entry,
    };
  });
}

module.exports = post;