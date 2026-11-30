// models/FiscalYear.js
const { pool } = require('../config/pool');

const VALID_FISCAL_YEAR_STATUSES = ['open', 'closed'];
const VALID_PERIOD_STATUSES = ['open', 'locked', 'closed'];

class FiscalYear {
  /**
   * جلب قائمة السنوات المالية للشركة مع إمكانية تضمين الفترات المحاسبية
   */
  static async listYears(companyId, filters = {}, client = pool) {
    const conditions = ['fy.company_id = $1'];
    const params = [companyId];

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`fy.status = $${params.length}`);
    }

    if (filters.code) {
      params.push(String(filters.code).trim());
      conditions.push(`fy.code = $${params.length}`);
    }

    if (filters.date) {
      params.push(filters.date);
      const p = params.length;
      conditions.push(`$${p}::date BETWEEN fy.start_date AND fy.end_date`);
    }

    if (filters.search) {
      params.push(`%${String(filters.search).trim()}%`);
      const p = params.length;
      conditions.push(`(fy.code ILIKE $${p} OR fy.name ILIKE $${p})`);
    }

    const { rows } = await client.query(
      `SELECT
         fy.*,
         u_closed.name AS closed_by_name,
         COALESCE(ap_stats.periods_count, 0)::int AS periods_count,
         COALESCE(ap_stats.open_periods_count, 0)::int AS open_periods_count
       FROM fiscal_years fy
       LEFT JOIN users u_closed
         ON u_closed.id = fy.closed_by
       LEFT JOIN (
         SELECT
           fiscal_year_id,
           COUNT(*) AS periods_count,
           COUNT(*) FILTER (WHERE status = 'open') AS open_periods_count
         FROM accounting_periods
         WHERE company_id = $1
         GROUP BY fiscal_year_id
       ) ap_stats
         ON ap_stats.fiscal_year_id = fy.id
       WHERE ${conditions.join(' AND ')}
       ORDER BY fy.start_date DESC, fy.created_at DESC`,
      params
    );

    return rows;
  }

  /**
   * جلب سنة مالية محددة بالمعرّف مع فتراتها المحاسبية
   */
  static async findYearById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         fy.*,
         u_closed.name AS closed_by_name
       FROM fiscal_years fy
       LEFT JOIN users u_closed
         ON u_closed.id = fy.closed_by
       WHERE fy.id = $1 AND fy.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    const year = rows[0] || null;
    if (!year) return null;

    year.periods = await this.listPeriods(companyId, id, client);
    return year;
  }

  /**
   * قفل سجل السنة المالية للتحديث الآمن داخل معاملة
   */
  static async lockById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM fiscal_years
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  /**
   * جلب الفترات المحاسبية التابعة لسنة مالية محددة
   */
  static async listPeriods(companyId, fiscalYearId, client = pool) {
    const { rows } = await client.query(
      `SELECT
         ap.*,
         u_closed.name AS closed_by_name
       FROM accounting_periods ap
       LEFT JOIN users u_closed
         ON u_closed.id = ap.closed_by
       WHERE ap.company_id = $1
         AND ap.fiscal_year_id = $2
       ORDER BY ap.period_no ASC, ap.start_date ASC`,
      [companyId, fiscalYearId]
    );
    return rows;
  }

  static async findPeriodById(companyId, periodId, client = pool) {
    const { rows } = await client.query(
      `SELECT ap.*, fy.code AS fiscal_year_code, fy.status AS fiscal_year_status
       FROM accounting_periods ap
       JOIN fiscal_years fy ON fy.id = ap.fiscal_year_id
       WHERE ap.id = $1 AND ap.company_id = $2`,
      [periodId, companyId]
    );
    return rows[0] || null;
  }

  /**
   * إنشاء سنة مالية جديدة
   */
  static async create(companyId, payload, client = pool) {
    const {
      code,
      name,
      start_date,
      end_date,
      status = 'open',
    } = payload;

    const { rows } = await client.query(
      `INSERT INTO fiscal_years (
         company_id,
         code,
         name,
         start_date,
         end_date,
         status
       )
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [
        companyId,
        code,
        name,
        start_date,
        end_date,
        status,
      ]
    );

    return this.findYearById(companyId, rows[0].id, client);
  }

  /**
   * تحديث الحقول القابلة للتعديل على سنة مالية
   */
  static async updateEditable(companyId, id, patch = {}, client = pool) {
    const allowedMap = {
      code: 'code',
      name: 'name',
      start_date: 'start_date',
      end_date: 'end_date',
    };

    const fields = [];
    const params = [];

    for (const [key, col] of Object.entries(allowedMap)) {
      if (patch[key] !== undefined) {
        params.push(patch[key]);
        fields.push(`${col} = $${params.length}`);
      }
    }

    if (!fields.length) {
      return this.findYearById(companyId, id, client);
    }

    fields.push('updated_at = NOW()');
    params.push(id, companyId);

    const { rows } = await client.query(
      `UPDATE fiscal_years
          SET ${fields.join(', ')}
        WHERE id = $${params.length - 1}
          AND company_id = $${params.length}
        RETURNING id`,
      params
    );

    if (!rows.length) return null;
    return this.findYearById(companyId, id, client);
  }

  /**
   * تغيير حالة السنة المالية (open / closed) مع تسجيل بيانات الإغلاق
   */
  static async transitionStatus(companyId, id, nextStatus, actorId = null, client = pool) {
    const isClosing = nextStatus === 'closed';
    const { rows } = await client.query(
      `UPDATE fiscal_years
          SET status = $3,
              closed_by = CASE WHEN $4 THEN $5 ELSE NULL END,
              closed_at = CASE WHEN $4 THEN COALESCE(closed_at, NOW()) ELSE NULL END,
              updated_at = NOW()
        WHERE id = $1 AND company_id = $2
        RETURNING id`,
      [id, companyId, nextStatus, isClosing, isClosing ? actorId : null]
    );

    if (!rows.length) return null;
    return this.findYearById(companyId, id, client);
  }

  /**
   * إنشاء فترات محاسبية ضمن سنة مالية (مع احترام قيد عدم التداخل ap_no_overlap)
   */
  static async createPeriods(companyId, fiscalYearId, periods = [], client = pool) {
    if (!Array.isArray(periods) || periods.length === 0) return [];

    const inserted = [];
    for (const p of periods) {
      const { rows } = await client.query(
        `INSERT INTO accounting_periods (
           company_id,
           fiscal_year_id,
           period_no,
           name,
           start_date,
           end_date,
           status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
          companyId,
          fiscalYearId,
          Number(p.period_no),
          p.name,
          p.start_date,
          p.end_date,
          p.status || 'open',
        ]
      );
      inserted.push(rows[0]);
    }

    return inserted;
  }

  /**
   * حذف سنة مالية
   */
  static async remove(companyId, id, client = pool) {
    const { rows } = await client.query(
      `DELETE FROM fiscal_years
        WHERE id = $1 AND company_id = $2
        RETURNING id`,
      [id, companyId]
    );
    return Boolean(rows[0]);
  }

  /**
   * جلب فترة محاسبية محددة داخل الشركة
   */
  static async findPeriodById1(companyId, periodId, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM accounting_periods
       WHERE id = $1 AND company_id = $2
       LIMIT 1`,
      [periodId, companyId]
    );
    return rows[0] || null;
  }

  /**
   * تحديث حالة فترة محاسبية (open / locked / closed)
   */
  static async transitionPeriodStatus(companyId, periodId, nextStatus, actorId = null, client = pool) {
    const isClosingOrLocking = nextStatus === 'closed' || nextStatus === 'locked';
    const { rows } = await client.query(
      `UPDATE accounting_periods
          SET status = $3,
              closed_by = CASE WHEN $4 THEN $5 ELSE NULL END,
              closed_at = CASE WHEN $4 THEN COALESCE(closed_at, NOW()) ELSE NULL END,
              updated_at = NOW()
        WHERE id = $1 AND company_id = $2
        RETURNING *`,
      [periodId, companyId, nextStatus, isClosingOrLocking, isClosingOrLocking ? actorId : null]
    );
    return rows[0] || null;
  }
}

module.exports = FiscalYear;
module.exports.VALID_FISCAL_YEAR_STATUSES = VALID_FISCAL_YEAR_STATUSES;
module.exports.VALID_PERIOD_STATUSES = VALID_PERIOD_STATUSES;