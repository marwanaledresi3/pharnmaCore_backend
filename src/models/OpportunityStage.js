// models/OpportunityStage.js
const { pool } = require('../config/pool');

class OpportunityStage {
  static async list(companyId, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM opportunity_stages
       WHERE company_id = $1 AND is_active = true
       ORDER BY stage_order ASC`,
      [companyId]
    );
    return rows;
  }

  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM opportunity_stages
       WHERE id = $1 AND company_id = $2
       LIMIT 1`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async getDefaultStage(companyId, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM opportunity_stages
       WHERE company_id = $1 AND is_active = true
       ORDER BY stage_order ASC
       LIMIT 1`,
      [companyId]
    );
    return rows[0] || null;
  }
}

module.exports = OpportunityStage;