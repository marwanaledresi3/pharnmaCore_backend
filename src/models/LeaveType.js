// models/LeaveType.js
const { pool } = require('../config/pool');

class LeaveType {
  /**
   * غلاف موحّد لتنفيذ عملية كتابة:
   * - إذا مُرِّر client: يُستخدم كما هو (المستدعي يدير المعاملة).
   * - إذا لم يُمرَّر: تُفتح معاملة داخلية (BEGIN/COMMIT/ROLLBACK) لضمان الذرية.
   * @private
   */
  static async _withTx(client, exec) {
    if (client) return exec(client);

    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      const result = await exec(db);
      await db.query('COMMIT');
      return result;
    } catch (err) {
      try { await db.query('ROLLBACK'); } catch (_) { /* ignore */ }
      throw err;
    } finally {
      db.release();
    }
  }

  /**
   * جلب قائمة أنواع الإجازات
   */
  static async list(companyId, { is_active } = {}, client = pool) {
    const params = [companyId];
    const conds = ['company_id = $1'];

    if (is_active !== undefined) {
      params.push(is_active);
      conds.push(`is_active = $${params.length}`);
    }

    const r = await client.query(
      `SELECT id, name, code, annual_days, is_paid, requires_approval,
              carry_over_allowed, max_carry_over_days, is_active, created_at
         FROM leave_types
        WHERE ${conds.join(' AND ')}
        ORDER BY name`,
      params
    );
    return r.rows;
  }

  /**
   * جلب نوع إجازة بالمعرّف
   */
  static async findById(companyId, id, client = pool) {
    const r = await client.query(
      `SELECT * FROM leave_types WHERE id = $1 AND company_id = $2 LIMIT 1`,
      [id, companyId]
    );
    return r.rows[0] || null;
  }

  /**
   * هل الكود مستخدم مسبقاً في نفس الشركة؟
   * (اختياريّاً: استثناء معرّف معيّن — مفيد عند التحديث)
   */
  static async codeExists(companyId, code, client = pool, excludeId = null) {
    const params = [companyId, code];
    let sql = `SELECT 1 FROM leave_types WHERE company_id = $1 AND code = $2`;
    if (excludeId) {
      params.push(excludeId);
      sql += ` AND id <> $${params.length}`;
    }
    sql += ` LIMIT 1`;
    const r = await client.query(sql, params);
    return r.rowCount > 0;
  }

  /**
   * إنشاء نوع إجازة جديد
   */
  static async create(companyId, data, client = null) {
    return this._withTx(client, async (db) => {
      const r = await db.query(
        `INSERT INTO leave_types (
           company_id, name, code, annual_days, is_paid,
           requires_approval, carry_over_allowed, max_carry_over_days, is_active
         ) VALUES (
           $1, $2, $3, COALESCE($4, 0), COALESCE($5, true),
           COALESCE($6, true), COALESCE($7, false), COALESCE($8, 0), COALESCE($9, true)
         )
         RETURNING *`,
        [
          companyId,
          data.name,
          data.code || null,
          data.annual_days,
          data.is_paid,
          data.requires_approval,
          data.carry_over_allowed,
          data.max_carry_over_days,
          data.is_active,
        ]
      );
      return r.rows[0];
    });
  }

  /**
   * تحديث الحقول المسموحة
   */
  static async update(companyId, id, payload, client = null) {
    return this._withTx(client, async (db) => {
      const allowed = [
        'name', 'code', 'annual_days', 'is_paid',
        'requires_approval', 'carry_over_allowed',
        'max_carry_over_days', 'is_active',
      ];
      const fields = [];
      const params = [];
      for (const k of allowed) {
        if (payload[k] !== undefined) {
          params.push(payload[k]);
          fields.push(`${k} = $${params.length}`);
        }
      }
      if (!fields.length) return null;

      params.push(id, companyId);
      const r = await db.query(
        `UPDATE leave_types SET ${fields.join(', ')}, updated_at = NOW()
          WHERE id = $${params.length - 1} AND company_id = $${params.length}
          RETURNING *`,
        params
      );
      return r.rows[0] || null;
    });
  }

  /**
   * هل النوع مرتبط بطلبات إجازة؟
   */
  static async hasRequests(companyId, id, client = pool) {
    const r = await client.query(
      `SELECT 1 FROM leave_requests
        WHERE leave_type_id = $1 AND company_id = $2
        LIMIT 1`,
      [id, companyId]
    );
    return r.rowCount > 0;
  }

  /**
   * هل النوع مرتبط بأرصدة إجازة؟
   */
  static async hasBalances(companyId, id, client = pool) {
    const r = await client.query(
      `SELECT 1 FROM leave_balances
        WHERE leave_type_id = $1 AND company_id = $2
        LIMIT 1`,
      [id, companyId]
    );
    return r.rowCount > 0;
  }

  /**
   * حذف نوع إجازة
   */
  static async delete(companyId, id, client = null) {
    return this._withTx(client, async (db) => {
      const r = await db.query(
        `DELETE FROM leave_types WHERE id = $1 AND company_id = $2 RETURNING id`,
        [id, companyId]
      );
      return r.rowCount > 0;
    });
  }

  /**
 * جلب نوع إجازة نشط (للتحقق عند إنشاء طلب)
 */
static async findActiveById(companyId, id, client = pool) {
  const r = await client.query(
    `SELECT id, name, requires_approval, annual_days, is_paid, is_sick_leave
       FROM leave_types
      WHERE id = $1 AND company_id = $2 AND is_active = true
      LIMIT 1`,
    [id, companyId]
  );
  return r.rows[0] || null;
}
}

module.exports = LeaveType;