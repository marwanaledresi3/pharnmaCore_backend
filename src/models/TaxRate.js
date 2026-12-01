// models/TaxRate.js
const { pool } = require('../config/pool');

class TaxRate {
  /**
   * قائمة الضرائب النشطة للشركة.
   * GET /tax-rates
   */
  static async list(companyId, { includeInactive = false } = {}) {
    const conds = ['company_id = $1'];
    if (!includeInactive) {
      conds.push('is_active = TRUE');
    }

    const r = await pool.query(
      `SELECT id, company_id, name, rate, is_default, is_active, created_at
       FROM tax_rates
       WHERE ${conds.join(' AND ')}
       ORDER BY is_default DESC, name ASC`,
      [companyId]
    );
    return r.rows;
  }

  /**
   * جلب ضريبة واحدة (للتحقق).
   */
  static async findById(companyId, id) {
    const r = await pool.query(
      `SELECT id, company_id, name, rate, is_default, is_active
       FROM tax_rates
       WHERE id = $1 AND company_id = $2`,
      [id, companyId]
    );
    return r.rows[0] || null;
  }

  /**
   * الضريبة الافتراضية للشركة.
   */
  static async findDefault(companyId) {
    const r = await pool.query(
      `SELECT id, company_id, name, rate, is_default, is_active
       FROM tax_rates
       WHERE company_id = $1 AND is_default = TRUE AND is_active = TRUE
       LIMIT 1`,
      [companyId]
    );
    return r.rows[0] || null;
  }

  /**
   * إنشاء ضريبة جديدة (اختياري — إذا أردت إدارة الضرائب من الفرونت لاحقاً).
   */
  static async create(companyId, data) {
    // إذا is_default=true → إلغاء الافتراضي السابق
    if (data.is_default === true) {
      await pool.query(
        `UPDATE tax_rates SET is_default = FALSE
         WHERE company_id = $1 AND is_default = TRUE`,
        [companyId]
      );
    }

    const r = await pool.query(
      `INSERT INTO tax_rates (company_id, name, rate, is_default, is_active)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, company_id, name, rate, is_default, is_active, created_at`,
      [
        companyId,
        data.name,
        Number(data.rate) || 0,
        data.is_default === true,
        data.is_active !== false,
      ]
    );
    return r.rows[0];
  }

  /**
   * تعديل ضريبة.
   */
  static async update(companyId, id, data) {
    const fields = [];
    const params = [];

    if (data.name !== undefined) {
      params.push(data.name);
      fields.push(`name = $${params.length}`);
    }
    if (data.rate !== undefined) {
      params.push(Number(data.rate));
      fields.push(`rate = $${params.length}`);
    }
    if (data.is_active !== undefined) {
      params.push(Boolean(data.is_active));
      fields.push(`is_active = $${params.length}`);
    }
    if (data.is_default !== undefined) {
      if (data.is_default === true) {
        await pool.query(
          `UPDATE tax_rates SET is_default = FALSE
           WHERE company_id = $1 AND is_default = TRUE AND id <> $2`,
          [companyId, id]
        );
      }
      params.push(Boolean(data.is_default));
      fields.push(`is_default = $${params.length}`);
    }

    if (fields.length === 0) return null;

    params.push(id, companyId);
    const r = await pool.query(
      `UPDATE tax_rates
       SET ${fields.join(', ')}
       WHERE id = $${params.length - 1} AND company_id = $${params.length}
       RETURNING id, company_id, name, rate, is_default, is_active`,
      params
    );
    return r.rows[0] || null;
  }

  /**
   * حذف/تعطيل ضريبة (نُفضّل التعطيل على الحذف).
   */
  static async deactivate(companyId, id) {
    const r = await pool.query(
      `UPDATE tax_rates SET is_active = FALSE
       WHERE id = $1 AND company_id = $2
       RETURNING id, name, is_active`,
      [id, companyId]
    );
    return r.rows[0] || null;
  }
}

module.exports = TaxRate;