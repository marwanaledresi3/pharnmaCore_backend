// models/BudgetItem.js
const { pool } = require('../config/pool');

const VALID_ITEM_TYPES = ['revenue', 'expense', 'capital', 'transfer'];
const VALID_PERIOD_TYPES = ['annual', 'quarterly', 'monthly', 'one_time'];

class BudgetItem {
  static async listByBudget(budgetId, client = pool) {
    const { rows } = await client.query(
      `SELECT
         bi.*,
         coa.code AS account_code,
         coa.name AS account_name,
         cc.code AS cost_center_code,
         cc.name AS cost_center_name
       FROM budget_items bi
       LEFT JOIN chart_of_accounts coa ON coa.id = bi.account_id
       LEFT JOIN cost_centers cc ON cc.id = bi.cost_center_id
       WHERE bi.budget_id = $1
       ORDER BY bi.sort_order ASC, bi.id ASC`,
      [budgetId]
    );
    return rows;
  }

  static async create(companyId, payload, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO budget_items (
         company_id, budget_id, account_id, cost_center_id,
         item_name, item_type, period_type, budgeted_amount, notes, sort_order
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        companyId,
        payload.budget_id,
        payload.account_id || null,
        payload.cost_center_id || null,
        payload.item_name,
        payload.item_type || 'expense',
        payload.period_type || 'annual',
        payload.budgeted_amount || 0,
        payload.notes || null,
        payload.sort_order || 0,
      ]
    );
    return rows[0];
  }

  static async update(companyId, id, patch, client = pool) {
    const allowedMap = {
      account_id: 'account_id',
      cost_center_id: 'cost_center_id',
      item_name: 'item_name',
      item_type: 'item_type',
      period_type: 'period_type',
      budgeted_amount: 'budgeted_amount',
      actual_amount: 'actual_amount',
      notes: 'notes',
      sort_order: 'sort_order',
    };

    const fields = [];
    const params = [];

    for (const [key, col] of Object.entries(allowedMap)) {
      if (patch[key] !== undefined) {
        params.push(patch[key]);
        fields.push(`${col} = $${params.length}`);
      }
    }

    if (!fields.length) return null;

    fields.push('updated_at = NOW()');
    params.push(id, companyId);

    await client.query(
      `UPDATE budget_items SET ${fields.join(', ')}
       WHERE id = $${params.length - 1} AND company_id = $${params.length}`,
      params
    );

    return this.findById(companyId, id, client);
  }

  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         bi.*,
         coa.code AS account_code,
         coa.name AS account_name,
         cc.code AS cost_center_code,
         cc.name AS cost_center_name
       FROM budget_items bi
       LEFT JOIN chart_of_accounts coa ON coa.id = bi.account_id
       LEFT JOIN cost_centers cc ON cc.id = bi.cost_center_id
       WHERE bi.id = $1 AND bi.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async remove(companyId, id, client = pool) {
    const { rows } = await client.query(
      `DELETE FROM budget_items WHERE id = $1 AND company_id = $2 RETURNING id`,
      [id, companyId]
    );
    return Boolean(rows[0]);
  }
}

module.exports = BudgetItem;
module.exports.VALID_ITEM_TYPES = VALID_ITEM_TYPES;
module.exports.VALID_PERIOD_TYPES = VALID_PERIOD_TYPES;