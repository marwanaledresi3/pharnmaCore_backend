// models/LeaveRequest.js
const { pool } = require('../config/pool');

class LeaveRequest {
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
   * جلب قائمة طلبات الإجازة مع الفلترة والترقيم
   */
  static async list(companyId, {
    employee_id,
    leave_type_id,
    status,
    date_from,
    date_to,
    page = 1,
    limit = 20,
  } = {}, client = pool) {
    const params = [companyId];
    const conds = ['lr.company_id = $1'];

    if (employee_id) {
      params.push(employee_id);
      conds.push(`lr.employee_id = $${params.length}`);
    }
    if (leave_type_id) {
      params.push(leave_type_id);
      conds.push(`lr.leave_type_id = $${params.length}`);
    }
    if (status) {
      params.push(status);
      conds.push(`lr.status = $${params.length}`);
    }
    if (date_from) {
      params.push(date_from);
      conds.push(`lr.end_date >= $${params.length}`);
    }
    if (date_to) {
      params.push(date_to);
      conds.push(`lr.start_date <= $${params.length}`);
    }

    const safePage = Math.max(Number(page) || 1, 1);
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 200);
    const offset = (safePage - 1) * safeLimit;

    const countParams = params.slice();
    params.push(safeLimit, offset);

    const rows = await client.query(
      `SELECT lr.*,
              e.employee_number, e.full_name,
              lt.name AS leave_type_name, lt.is_paid,
              u.name AS approved_by_name
         FROM leave_requests lr
         JOIN employees   e  ON e.id  = lr.employee_id AND e.company_id  = lr.company_id
         JOIN leave_types lt ON lt.id = lr.leave_type_id AND lt.company_id = lr.company_id
         LEFT JOIN users  u  ON u.id  = lr.approved_by
        WHERE ${conds.join(' AND ')}
        ORDER BY lr.created_at DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    const countRes = await client.query(
      `SELECT COUNT(*)::int AS total FROM leave_requests lr WHERE ${conds.join(' AND ')}`,
      countParams
    );

    return {
      items: rows.rows,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total: countRes.rows[0].total,
        pages: Math.ceil(countRes.rows[0].total / safeLimit),
      },
    };
  }

  /**
   * جلب طلب إجازة بالمعرّف
   */
  static async findById(companyId, id, client = pool) {
    const r = await client.query(
      `SELECT lr.*,
              e.employee_number, e.full_name,
              lt.name AS leave_type_name, lt.is_paid,
              u.name AS approved_by_name
         FROM leave_requests lr
         JOIN employees   e  ON e.id  = lr.employee_id AND e.company_id  = lr.company_id
         JOIN leave_types lt ON lt.id = lr.leave_type_id AND lt.company_id = lr.company_id
         LEFT JOIN users  u  ON u.id  = lr.approved_by
        WHERE lr.id = $1 AND lr.company_id = $2
        LIMIT 1`,
      [id, companyId]
    );
    return r.rows[0] || null;
  }

  /**
   * هل الطلب مملوك للموظف؟ (واختياريّاً: هل حالته pending؟)
   */
  static async isOwnedByEmployee(companyId, id, employeeId, requirePending = false, client = pool) {
    const params = [id, employeeId, companyId];
    let sql = `SELECT 1 FROM leave_requests
      WHERE id = $1 AND employee_id = $2 AND company_id = $3`;
    if (requirePending) {
      sql += ` AND status = 'pending'`;
    }
    sql += ` LIMIT 1`;
    const r = await client.query(sql, params);
    return r.rowCount > 0;
  }

  /**
   * حذف طلب إجازة بحالة pending فقط
   */
  static async deletePending(companyId, id, client = null) {
    return this._withTx(client, async (db) => {
      const r = await db.query(
        `DELETE FROM leave_requests
          WHERE id = $1 AND company_id = $2 AND status = 'pending'
          RETURNING id`,
        [id, companyId]
      );
      return r.rowCount > 0;
    });
  }

  /**
 * قفل طلب إجازة داخل معاملة (مع بيانات الموظف)
 */
static async lockById(companyId, id, client) {
  const r = await client.query(
    `SELECT lr.*, e.full_name AS employee_name, e.user_id AS employee_user_id
       FROM leave_requests lr
       JOIN employees e ON e.id = lr.employee_id AND e.company_id = lr.company_id
      WHERE lr.id = $1 AND lr.company_id = $2
      FOR UPDATE`,
    [id, companyId]
  );
  return r.rows[0] || null;
}

/**
 * إنشاء طلب إجازة
 */
static async create(companyId, data, client) {
  const {
    employee_id, leave_type_id, start_date, end_date,
    days_count, reason, status, approved_at,
  } = data;
  const r = await client.query(
    `INSERT INTO leave_requests (
       company_id, employee_id, leave_type_id,
       start_date, end_date, days_count, reason, status, approved_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING *`,
    [
      companyId, employee_id, leave_type_id,
      start_date, end_date, days_count, reason || null,
      status, approved_at || null,
    ]
  );
  return r.rows[0];
}

/**
 * تحديث حالة الطلب (approve/reject/cancel)
 */
static async updateStatus(companyId, id, patch, client) {
  const fields = [];
  const params = [];

  if (patch.status !== undefined) {
    params.push(patch.status);
    fields.push(`status = $${params.length}`);
  }
  if (patch.approved_by !== undefined) {
    params.push(patch.approved_by);
    fields.push(`approved_by = $${params.length}`);
  }
  if (patch.approved_at !== undefined) {
    params.push(patch.approved_at);
    fields.push(`approved_at = $${params.length}`);
  }
  if (patch.rejection_reason !== undefined) {
    params.push(patch.rejection_reason);
    fields.push(`rejection_reason = $${params.length}`);
  }

  if (!fields.length) return null;

  params.push(id, companyId);
  const r = await client.query(
    `UPDATE leave_requests
        SET ${fields.join(', ')}, updated_at = NOW()
      WHERE id = $${params.length - 1} AND company_id = $${params.length}
      RETURNING *`,
    params
  );
  return r.rows[0] || null;
}

/**
 * عدد الطلبات المعلقة لموظف
 */
static async countPending(companyId, employeeId, client) {
  const r = await client.query(
    `SELECT COUNT(*)::int AS c FROM leave_requests
      WHERE company_id = $1 AND employee_id = $2 AND status = 'pending'`,
    [companyId, employeeId]
  );
  return r.rows[0].c;
}

/**
 * هل يوجد تداخل مع طلب آخر (pending/approved)؟
 */
static async hasOverlap(companyId, employeeId, startDate, endDate, client) {
  const r = await client.query(
    `SELECT 1 FROM leave_requests
      WHERE company_id = $1
        AND employee_id = $2
        AND status IN ('pending', 'approved')
        AND start_date <= $4
        AND end_date >= $3
      LIMIT 1`,
    [companyId, employeeId, startDate, endDate]
  );
  return r.rowCount > 0;
}
}

module.exports = LeaveRequest;