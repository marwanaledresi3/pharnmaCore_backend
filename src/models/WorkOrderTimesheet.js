
// models/WorkOrderTimesheet.js
const { pool } = require('../config/pool');

function parseBooleanFilter(val) {
  if (typeof val === 'boolean') return val;
  if (val === 'true' || val === '1') return true;
  if (val === 'false' || val === '0') return false;
  return Boolean(val);
}

class WorkOrderTimesheet {
  /**
   * جلب سجلات ساعات العمل مع دعم الفلترة حسب أمر العمل، الموظف، الحالة، ونطاق التاريخ
   */
  static async list(companyId, filters = {}, client = pool) {
    const conditions = ['wot.company_id = $1'];
    const params = [companyId];

    if (filters.work_order_id) {
      params.push(filters.work_order_id);
      conditions.push(`wot.work_order_id = $${params.length}`);
    }

    if (filters.employee_id) {
      params.push(filters.employee_id);
      conditions.push(`wot.employee_id = $${params.length}`);
    }

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`wot.status = $${params.length}`);
    }

    if (filters.is_billable !== undefined && filters.is_billable !== null && filters.is_billable !== '') {
      params.push(parseBooleanFilter(filters.is_billable));
      conditions.push(`wot.is_billable = $${params.length}`);
    }

    if (filters.date_from) {
      params.push(filters.date_from);
      conditions.push(`wot.work_date >= $${params.length}::date`);
    }

    if (filters.date_to) {
      params.push(filters.date_to);
      conditions.push(`wot.work_date <= $${params.length}::date`);
    }

    const { rows } = await client.query(
      `SELECT
         wot.*,
         wo.work_order_number,
         wo.title AS work_order_title,
         wo.status AS work_order_status,
         e.name AS employee_name
       FROM work_order_timesheets wot
       JOIN work_orders wo
         ON wo.id = wot.work_order_id
        AND wo.company_id = wot.company_id
       LEFT JOIN employees e
         ON e.id = wot.employee_id
        AND e.company_id = wot.company_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY wot.work_date DESC, wot.created_at DESC`,
      params
    );

    return rows;
  }

  /**
   * جلب سجل ساعات واحد بالمعرّف
   */
  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         wot.*,
         wo.work_order_number,
         wo.title AS work_order_title,
         wo.status AS work_order_status,
         e.name AS employee_name
       FROM work_order_timesheets wot
       JOIN work_orders wo
         ON wo.id = wot.work_order_id
        AND wo.company_id = wot.company_id
       LEFT JOIN employees e
         ON e.id = wot.employee_id
        AND e.company_id = wot.company_id
       WHERE wot.id = $1 AND wot.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    return rows[0] || null;
  }

  /**
   * ملخص الساعات والتكاليف والقيمة المفوترة حسب أمر العمل أو الموظف أو الفترة
   */
  static async getSummary(companyId, filters = {}, client = pool) {
    const conditions = ['wot.company_id = $1'];
    const params = [companyId];

    if (filters.work_order_id) {
      params.push(filters.work_order_id);
      conditions.push(`wot.work_order_id = $${params.length}`);
    }

    if (filters.employee_id) {
      params.push(filters.employee_id);
      conditions.push(`wot.employee_id = $${params.length}`);
    }

    if (filters.date_from) {
      params.push(filters.date_from);
      conditions.push(`wot.work_date >= $${params.length}::date`);
    }

    if (filters.date_to) {
      params.push(filters.date_to);
      conditions.push(`wot.work_date <= $${params.length}::date`);
    }

    const { rows } = await client.query(
      `SELECT
         COUNT(*)::int AS total_entries,
         COUNT(*) FILTER (WHERE wot.status = 'draft')::int AS draft_count,
         COUNT(*) FILTER (WHERE wot.status = 'approved')::int AS approved_count,
         COUNT(*) FILTER (WHERE wot.status = 'rejected')::int AS rejected_count,
         COALESCE(SUM(wot.hours_worked), 0) AS total_hours,
         COALESCE(SUM(wot.hours_worked) FILTER (WHERE wot.status = 'approved'), 0) AS approved_hours,
         COALESCE(SUM(wot.total_cost) FILTER (WHERE wot.status = 'approved'), 0) AS approved_cost,
         COALESCE(SUM(wot.total_billable) FILTER (WHERE wot.status = 'approved' AND wot.is_billable), 0) AS approved_billable
       FROM work_order_timesheets wot
       WHERE ${conditions.join(' AND ')}`,
      params
    );

    return rows[0];
  }

  /**
   * إنشاء سجل ساعات جديد
   */
  static async create(companyId, userId, workOrderId, data = {}, client = pool) {
    const status = data.status || 'draft';
    const isApproved = status === 'approved';
    const hoursWorked = Number(data.hours_worked);
    const hourlyCostRate = Number(data.hourly_cost_rate ?? 0);
    const hourlyBillRate = Number(data.hourly_bill_rate ?? 0);

    const { rows } = await client.query(
      `INSERT INTO work_order_timesheets (
         company_id, work_order_id, employee_id, work_date, start_time, end_time,
         hours_worked, hourly_cost_rate, hourly_bill_rate, is_billable,
         description, status, approved_by, approved_at, created_by
       )
       VALUES ($1,$2,$3,COALESCE($4::date, CURRENT_DATE),$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING *`,
      [
        companyId,
        workOrderId,
        data.employee_id,
        data.work_date || null,
        data.start_time || null,
        data.end_time || null,
        Number.isFinite(hoursWorked) ? hoursWorked : 0,
        Number.isFinite(hourlyCostRate) ? hourlyCostRate : 0,
        Number.isFinite(hourlyBillRate) ? hourlyBillRate : 0,
        data.is_billable !== false,
        data.description || null,
        status,
        isApproved ? (data.approved_by || userId) : null,
        isApproved ? (data.approved_at || new Date()) : null,
        userId,
      ]
    );

    return rows[0];
  }

  /**
   * تحديث سجل ساعات في حالة مسودة (draft)
   */
  static async updateDraft(companyId, id, data = {}, client = pool) {
    const allowed = [
      'employee_id',
      'work_date',
      'start_time',
      'end_time',
      'hours_worked',
      'hourly_cost_rate',
      'hourly_bill_rate',
      'is_billable',
      'description',
    ];
    const fields = [];
    const params = [];

    for (const key of allowed) {
      if (data[key] !== undefined) {
        if (key === 'work_date') {
          params.push(data[key]);
          fields.push(`work_date = $${params.length}::date`);
        } else if (['hours_worked', 'hourly_cost_rate', 'hourly_bill_rate'].includes(key)) {
          const num = Number(data[key]);
          if (!Number.isFinite(num)) continue;
          params.push(num);
          fields.push(`${key} = $${params.length}`);
        } else if (key === 'is_billable') {
          params.push(parseBooleanFilter(data[key]));
          fields.push(`is_billable = $${params.length}`);
        } else {
          params.push(data[key]);
          fields.push(`${key} = $${params.length}`);
        }
      }
    }

    if (!fields.length) return this.findById(companyId, id, client);

    params.push(id, companyId);
    const { rows } = await client.query(
      `UPDATE work_order_timesheets
          SET ${fields.join(', ')}, updated_at = NOW()
        WHERE id = $${params.length - 1}
          AND company_id = $${params.length}
          AND status = 'draft'
        RETURNING *`,
      params
    );

    return rows[0] || null;
  }

  /**
   * اعتماد أو رفض سجل ساعات في حالة مسودة
   */
  static async updateDecision(companyId, userId, id, decision, client = pool) {
    const { rows } = await client.query(
      `UPDATE work_order_timesheets
          SET status = $1,
              approved_by = $2,
              approved_at = NOW(),
              updated_at = NOW()
        WHERE id = $3
          AND company_id = $4
          AND status = 'draft'
        RETURNING *`,
      [decision, userId, id, companyId]
    );

    return rows[0] || null;
  }

  /**
   * حذف سجل ساعات في حالة مسودة (draft)
   */
  static async deleteDraft(companyId, id, client = pool) {
    const { rows } = await client.query(
      `DELETE FROM work_order_timesheets
        WHERE id = $1
          AND company_id = $2
          AND status = 'draft'
        RETURNING *`,
      [id, companyId]
    );

    return rows[0] || null;
  }
}

module.exports = WorkOrderTimesheet;