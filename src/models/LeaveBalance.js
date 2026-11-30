// models/LeaveBalance.js
const { pool } = require('../config/pool');

const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

class LeaveBalance {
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
   * جلب قائمة أرصدة الإجازات مع الفلترة
   */
  static async list(companyId, { employee_id, leave_type_id, year } = {}, client = pool) {
    const params = [companyId];
    const conds = ['lb.company_id = $1'];

    if (employee_id) {
      params.push(employee_id);
      conds.push(`lb.employee_id = $${params.length}`);
    }
    if (leave_type_id) {
      params.push(leave_type_id);
      conds.push(`lb.leave_type_id = $${params.length}`);
    }
    if (year) {
      params.push(year);
      conds.push(`lb.year = $${params.length}`);
    }

    const r = await client.query(
      `SELECT lb.*,
              e.employee_number, e.full_name,
              lt.name AS leave_type_name,
              (lb.entitled_days + lb.carried_days - lb.used_days) AS available_days
         FROM leave_balances lb
         JOIN employees   e  ON e.id  = lb.employee_id AND e.company_id  = lb.company_id
         JOIN leave_types lt ON lt.id = lb.leave_type_id AND lt.company_id = lb.company_id
        WHERE ${conds.join(' AND ')}
        ORDER BY e.employee_number, lt.name, lb.year DESC`,
      params
    );
    return r.rows;
  }

  /**
   * جلب رصيد إجازة بالمعرّف
   */
  static async findById(companyId, id, client = pool) {
    const r = await client.query(
      `SELECT lb.*,
              e.employee_number, e.full_name,
              lt.name AS leave_type_name,
              (lb.entitled_days + lb.carried_days - lb.used_days) AS available_days
         FROM leave_balances lb
         JOIN employees   e  ON e.id  = lb.employee_id AND e.company_id  = lb.company_id
         JOIN leave_types lt ON lt.id = lb.leave_type_id AND lt.company_id = lb.company_id
        WHERE lb.id = $1 AND lb.company_id = $2
        LIMIT 1`,
      [id, companyId]
    );
    return r.rows[0] || null;
  }

  /**
   * جلب كل أرصدة موظف (اختياريّاً لسنة محددة)
   */
  static async byEmployee(companyId, employeeId, { year } = {}, client = pool) {
    const params = [companyId, employeeId];
    let yearCond = '';
    if (year) {
      params.push(year);
      yearCond = ` AND lb.year = $${params.length}`;
    }

    const r = await client.query(
      `SELECT lb.*,
              lt.name AS leave_type_name,
              lt.annual_days AS default_annual_days,
              (lb.entitled_days + lb.carried_days - lb.used_days) AS available_days
         FROM leave_balances lb
         JOIN leave_types lt ON lt.id = lb.leave_type_id AND lt.company_id = lb.company_id
        WHERE lb.company_id = $1 AND lb.employee_id = $2${yearCond}
        ORDER BY lb.year DESC, lt.name`,
      params
    );
    return r.rows;
  }

  static async employeeExists(companyId, employeeId, client = pool) {
    const r = await client.query(
      `SELECT 1 FROM employees WHERE id = $1 AND company_id = $2`,
      [employeeId, companyId]
    );
    return r.rowCount > 0;
  }

  static async leaveTypeExists(companyId, leaveTypeId, client = pool) {
    const r = await client.query(
      `SELECT 1 FROM leave_types WHERE id = $1 AND company_id = $2`,
      [leaveTypeId, companyId]
    );
    return r.rowCount > 0;
  }

  static async duplicateExists(companyId, employeeId, leaveTypeId, year, client = pool) {
    const r = await client.query(
      `SELECT 1 FROM leave_balances
        WHERE company_id = $1 AND employee_id = $2 AND leave_type_id = $3 AND year = $4`,
      [companyId, employeeId, leaveTypeId, year]
    );
    return r.rowCount > 0;
  }

  /**
   * إنشاء رصيد إجازة جديد
   */
  static async create(companyId, data, client = null) {
    return this._withTx(client, async (db) => {
      const { employee_id, leave_type_id, year, entitled_days, used_days, carried_days } = data;
      const r = await db.query(
        `INSERT INTO leave_balances (
           company_id, employee_id, leave_type_id, year,
           entitled_days, used_days, carried_days
         ) VALUES ($1, $2, $3, $4, COALESCE($5, 0), COALESCE($6, 0), COALESCE($7, 0))
         RETURNING *`,
        [companyId, employee_id, leave_type_id, year, entitled_days, used_days, carried_days]
      );
      return r.rows[0];
    });
  }

  /**
   * تحديث الحقول المسموحة (entitled_days, carried_days)
   */
  static async update(companyId, id, payload, client = null) {
    return this._withTx(client, async (db) => {
      const allowed = ['entitled_days', 'carried_days'];
      const fields = [];
      const params = [];

      for (const k of allowed) {
        if (payload[k] !== undefined) {
          const v = Number(payload[k]);
          if (!Number.isFinite(v) || v < 0) {
            throw new Error(`Invalid value for ${k}`);
          }
          params.push(v);
          fields.push(`${k} = $${params.length}`);
        }
      }

      if (!fields.length) return null;

      params.push(id, companyId);
      const r = await db.query(
        `UPDATE leave_balances SET ${fields.join(', ')}, updated_at = NOW()
          WHERE id = $${params.length - 1} AND company_id = $${params.length}
          RETURNING *`,
        params
      );
      return r.rows[0] || null;
    });
  }

  /**
   * تهيئة أرصدة سنة جديدة لموظف (مع ترحيل الرصيد السابق حسب إعدادات نوع الإجازة)
   *
   * - إذا مُرِّر client: يُستخدم كما هو (المستدعي يدير المعاملة).
   * - إذا لم يُمرَّر: تُفتح معاملة داخلية (BEGIN/COMMIT/ROLLBACK) لضمان الذرية.
   */
  static async resetForYear(companyId, employeeId, { year, carry_over = true } = {}, client = null) {
    return this._withTx(client, async (db) => {
      const types = await db.query(
        `SELECT id, annual_days, carry_over_allowed, max_carry_over_days
           FROM leave_types WHERE company_id = $1 AND is_active = true`,
        [companyId]
      );

      const results = [];
      for (const lt of types.rows) {
        const existing = await db.query(
          `SELECT 1 FROM leave_balances
            WHERE company_id = $1 AND employee_id = $2 AND leave_type_id = $3 AND year = $4`,
          [companyId, employeeId, lt.id, year]
        );
        if (existing.rowCount) continue;

        let carried = 0;
        if (carry_over && lt.carry_over_allowed) {
          const prev = await db.query(
            `SELECT (entitled_days + carried_days - used_days) AS available
               FROM leave_balances
              WHERE company_id = $1 AND employee_id = $2 AND leave_type_id = $3 AND year = $4`,
            [companyId, employeeId, lt.id, year - 1]
          );
          if (prev.rowCount) {
            const available = Number(prev.rows[0].available) || 0;
            carried = Math.min(available, Number(lt.max_carry_over_days) || 0);
            carried = round1(Math.max(carried, 0));
          }
        }

        const r = await db.query(
          `INSERT INTO leave_balances (
             company_id, employee_id, leave_type_id, year,
             entitled_days, used_days, carried_days
           ) VALUES ($1, $2, $3, $4, $5, 0, $6)
           RETURNING *`,
          [companyId, employeeId, lt.id, year, lt.annual_days || 0, carried]
        );
        results.push(r.rows[0]);
      }

      return results;
    });
  }

  /**
   * هل يوجد طلبات إجازة معتمدة مرتبطة بهذا الرصيد؟
   */
  static async hasApprovedRequests(companyId, id, client = pool) {
    const r = await client.query(
      `SELECT 1 FROM leave_requests lr
         JOIN leave_balances lb
           ON lb.employee_id = lr.employee_id
          AND lb.leave_type_id = lr.leave_type_id
          AND lb.year = EXTRACT(YEAR FROM lr.start_date)::int
        WHERE lb.id = $1 AND lb.company_id = $2 AND lr.company_id = $2 AND lr.status = 'approved'
        LIMIT 1`,
      [id, companyId]
    );
    return r.rowCount > 0;
  }

  /**
   * حذف رصيد إجازة
   */
  static async delete(companyId, id, client = null) {
    return this._withTx(client, async (db) => {
      const r = await db.query(
        `DELETE FROM leave_balances WHERE id = $1 AND company_id = $2 RETURNING id`,
        [id, companyId]
      );
      return r.rowCount > 0;
    });
  }
}

module.exports = LeaveBalance;