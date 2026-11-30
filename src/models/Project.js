// models/Project.js
const { pool } = require('../config/pool');

const VALID_PROJECT_TYPES = ['construction', 'infrastructure', 'renovation', 'epc', 'fit_out', 'maintenance_project', 'internal_development', 'other'];
const VALID_PROJECT_STATUSES = ['draft', 'active', 'on_hold', 'completed', 'cancelled'];
const VALID_PHASE_STATUSES = ['not_started', 'in_progress', 'completed', 'on_hold', 'cancelled'];
const VALID_VO_STATUSES = ['draft', 'submitted', 'returned_for_edit', 'approved', 'rejected', 'cancelled'];

class Project {
  static VALID_PROJECT_TYPES = VALID_PROJECT_TYPES;
  static VALID_PROJECT_STATUSES = VALID_PROJECT_STATUSES;
  static VALID_PHASE_STATUSES = VALID_PHASE_STATUSES;
  static VALID_VO_STATUSES = VALID_VO_STATUSES;

  /**
   * جلب قائمة المشاريع مع دعم الفلترة والترقيم
   */
  static async list(companyId, filters = {}, client = pool) {
    const conditions = ['p.company_id = $1'];
    const params = [companyId];

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`p.status = $${params.length}`);
    }

    if (filters.project_type) {
      params.push(filters.project_type);
      conditions.push(`p.project_type = $${params.length}`);
    }

    if (filters.customer_id) {
      params.push(filters.customer_id);
      conditions.push(`p.customer_id = $${params.length}`);
    }

    if (filters.branch_id) {
      params.push(filters.branch_id);
      conditions.push(`p.branch_id = $${params.length}`);
    }

    if (filters.project_manager_id) {
      params.push(filters.project_manager_id);
      conditions.push(`p.project_manager_id = $${params.length}`);
    }

    if (filters.search) {
      params.push(`%${String(filters.search).trim()}%`);
      conditions.push(
        `(p.project_number ILIKE $${params.length} OR p.name ILIKE $${params.length} OR COALESCE(p.name_en, '') ILIKE $${params.length})`
      );
    }

    const limit = Math.min(Math.max(Number(filters.limit) || 50, 1), 200);
    const page = Math.max(Number(filters.page) || 1, 1);
    const offset = (page - 1) * limit;

    params.push(limit, offset);

    const { rows } = await client.query(
      `SELECT
         p.*,
         c.name AS customer_name,
         b.name AS branch_name,
         cc.code AS cost_center_code,
         cc.name AS cost_center_name,
         cur.code AS currency_code
       FROM projects p
       LEFT JOIN customers c
         ON c.id = p.customer_id
        AND c.company_id = p.company_id
       LEFT JOIN branches b
         ON b.id = p.branch_id
        AND b.company_id = p.company_id
       LEFT JOIN cost_centers cc
         ON cc.id = p.cost_center_id
        AND cc.company_id = p.company_id
       LEFT JOIN currencies cur
         ON cur.id = p.currency_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY p.created_at DESC, p.project_number DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    return rows;
  }

  /**
   * جلب مشروع محدد بالمعرّف مع مراحله وبنود المقايسة وأوامر التغيير وسجلات الإنجاز
   */
  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         p.*,
         c.name AS customer_name,
         b.name AS branch_name,
         cc.code AS cost_center_code,
         cc.name AS cost_center_name,
         cur.code AS currency_code
       FROM projects p
       LEFT JOIN customers c
         ON c.id = p.customer_id
        AND c.company_id = p.company_id
       LEFT JOIN branches b
         ON b.id = p.branch_id
        AND b.company_id = p.company_id
       LEFT JOIN cost_centers cc
         ON cc.id = p.cost_center_id
        AND cc.company_id = p.company_id
       LEFT JOIN currencies cur
         ON cur.id = p.currency_id
       WHERE p.id = $1 AND p.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    const project = rows[0] || null;
    if (!project) return null;

    const [phasesRes, boqRes, vosRes, logsRes] = await Promise.all([
      client.query(
        `SELECT *
         FROM project_phases
         WHERE project_id = $1 AND company_id = $2
         ORDER BY sort_order ASC, phase_code ASC, created_at ASC`,
        [id, companyId]
      ),
      client.query(
        `SELECT *
         FROM project_boq_items
         WHERE project_id = $1 AND company_id = $2
         ORDER BY sort_order ASC, item_code ASC, created_at ASC`,
        [id, companyId]
      ),
      client.query(
        `SELECT *
         FROM project_variation_orders
         WHERE project_id = $1 AND company_id = $2
         ORDER BY vo_date DESC, created_at DESC`,
        [id, companyId]
      ),
      client.query(
        `SELECT *
         FROM project_progress_logs
         WHERE project_id = $1 AND company_id = $2
         ORDER BY log_date DESC, created_at DESC`,
        [id, companyId]
      ),
    ]);

    return {
      ...project,
      phases: phasesRes.rows,
      boq_items: boqRes.rows,
      variation_orders: vosRes.rows,
      progress_logs: logsRes.rows,
    };
  }

  /**
   * قفل سجل مشروع داخل معاملة
   */
  static async lockById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM projects
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  /**
   * جلب الملخص المالي للمشاريع
   */
  static async getFinancialSummaryList(companyId, filters = {}, client = pool) {
    const conditions = ['p.company_id = $1'];
    const params = [companyId];

    if (filters.project_id) {
      params.push(filters.project_id);
      conditions.push(`p.id = $${params.length}`);
    }

    if (filters.customer_id) {
      params.push(filters.customer_id);
      conditions.push(`p.customer_id = $${params.length}`);
    }

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`p.status = $${params.length}`);
    }

    const { rows } = await client.query(
      `SELECT
         p.id AS project_id,
         p.project_number,
         p.name,
         p.status,
         p.completion_percent,
         p.original_contract_value,
         COALESCE(p.variation_orders_value, 0) AS variation_orders_value,
         COALESCE(p.revised_contract_value, p.original_contract_value + COALESCE(p.variation_orders_value, 0)) AS revised_contract_value,
         COALESCE(p.estimated_budget_cost, 0) AS estimated_budget_cost,
         COALESCE(p.actual_cost, 0) AS actual_cost,
         COALESCE(p.billed_amount, 0) AS billed_amount,
         COALESCE(p.collected_amount, 0) AS collected_amount,
         COALESCE(p.retention_held_amount, 0) AS retention_held_amount,
         (
           COALESCE(p.revised_contract_value, p.original_contract_value + COALESCE(p.variation_orders_value, 0))
           - COALESCE(p.actual_cost, 0)
         ) AS expected_gross_profit
       FROM projects p
       WHERE ${conditions.join(' AND ')}
       ORDER BY p.created_at DESC, p.project_number DESC`,
      params
    );

    return rows;
  }

  /**
   * إنشاء مشروع جديد
   */
  static async create(companyId, data = {}, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO projects (
         company_id, project_number, name, name_en, project_type,
         customer_id, branch_id, cost_center_id, site_warehouse_id, project_manager_id,
         currency_id, exchange_rate, contract_number, contract_date,
         start_date, expected_end_date, original_contract_value, estimated_budget_cost,
         advance_payment_percent, retention_percent, completion_percent,
         status, location, notes, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)
       RETURNING *`,
      [
        companyId,
        data.project_number,
        data.name,
        data.name_en || null,
        data.project_type || 'construction',
        data.customer_id || null,
        data.branch_id || null,
        data.cost_center_id || null,
        data.site_warehouse_id || null,
        data.project_manager_id || null,
        data.currency_id,
        data.exchange_rate ?? 1,
        data.contract_number || null,
        data.contract_date || null,
        data.start_date || null,
        data.expected_end_date || null,
        data.original_contract_value ?? 0,
        data.estimated_budget_cost ?? 0,
        data.advance_payment_percent ?? 0,
        data.retention_percent ?? 10,
        data.completion_percent ?? 0,
        data.status || 'draft',
        data.location || null,
        data.notes || null,
        data.created_by,
      ]
    );

    return rows[0];
  }

  /**
   * تحديث الحقول المسموحة لمشروع
   */
  static async updateEditable(companyId, id, patch = {}, client = pool) {
    const allowed = [
      'name',
      'name_en',
      'project_type',
      'customer_id',
      'branch_id',
      'site_warehouse_id',
      'project_manager_id',
      'contract_number',
      'contract_date',
      'start_date',
      'expected_end_date',
      'actual_end_date',
      'original_contract_value',
      'estimated_budget_cost',
      'advance_payment_percent',
      'retention_percent',
      'completion_percent',
      'status',
      'location',
      'notes',
    ];

    const fields = [];
    const params = [];

    for (const key of allowed) {
      if (patch[key] !== undefined) {
        params.push(patch[key]);
        fields.push(`${key} = $${params.length}`);
      }
    }

    if (!fields.length) {
      return this.findById(companyId, id, client);
    }

    params.push(id, companyId);
    const { rows } = await client.query(
      `UPDATE projects
          SET ${fields.join(', ')}, updated_at = NOW()
        WHERE id = $${params.length - 1} AND company_id = $${params.length}
        RETURNING *`,
      params
    );

    return rows[0] || null;
  }

  /**
   * تعديل تاريخ النهاية المتوقع بمقدار أيام (مثل أوامر التغيير)
   */
  static async shiftExpectedEndDate(companyId, id, daysDelta, client = pool) {
    const delta = Number(daysDelta || 0);
    if (!delta) return null;

    const { rows } = await client.query(
      `UPDATE projects
          SET expected_end_date = CASE
            WHEN expected_end_date IS NOT NULL THEN (expected_end_date + ($1 || ' days')::interval)::date
            ELSE expected_end_date
          END,
          updated_at = NOW()
        WHERE id = $2 AND company_id = $3
        RETURNING *`,
      [delta, id, companyId]
    );

    return rows[0] || null;
  }

  // ── Phases (WBS) ──────────────────────────────────────────────────────────

  /**
   * جلب بنود جدول الكميات (BOQ) لمشروع محدد مع دعم الفلترة حسب المرحلة والبحث
   */
  static async listBoq(companyId, id, filters = {}, client = pool) {
    const conditions = [
      'b.project_id = $1',
      'b.company_id = $2',
    ];
    const params = [id, companyId];

    if (filters.phase_id) {
      params.push(filters.phase_id);
      conditions.push(`b.phase_id = $${params.length}`);
    }

    if (filters.search) {
      params.push(`%${String(filters.search).trim()}%`);
      conditions.push(
        `(b.item_code ILIKE $${params.length} OR b.description ILIKE $${params.length} OR COALESCE(b.notes, '') ILIKE $${params.length})`
      );
    }

    const { rows } = await client.query(
      `SELECT
         b.*,
         ph.name AS phase_name,
         ph.phase_code
       FROM project_boq_items b
       LEFT JOIN project_phases ph
         ON ph.id = b.phase_id
        AND ph.project_id = b.project_id
        AND ph.company_id = b.company_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY b.sort_order ASC, b.item_code ASC, b.created_at ASC`,
      params
    );

    return rows;
  }

  static async addPhase(companyId, projectId, data = {}, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO project_phases (
         company_id, project_id, parent_phase_id, phase_code, name,
         planned_start_date, planned_end_date, weight_percent,
         completion_percent, budget_amount, status, sort_order
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING *`,
      [
        companyId,
        projectId,
        data.parent_phase_id || null,
        data.phase_code,
        data.name,
        data.planned_start_date || null,
        data.planned_end_date || null,
        data.weight_percent ?? 0,
        data.completion_percent ?? 0,
        data.budget_amount ?? 0,
        data.status || 'not_started',
        data.sort_order ?? 0,
      ]
    );

    return rows[0];
  }

  static async updatePhase(companyId, projectId, phaseId, patch = {}, client = pool) {
    const allowed = [
      'name',
      'planned_start_date',
      'planned_end_date',
      'weight_percent',
      'completion_percent',
      'budget_amount',
      'status',
      'sort_order',
    ];

    const fields = [];
    const params = [];

    for (const key of allowed) {
      if (patch[key] !== undefined) {
        params.push(patch[key]);
        fields.push(`${key} = $${params.length}`);
      }
    }

    if (!fields.length) return null;

    params.push(phaseId, projectId, companyId);
    const { rows } = await client.query(
      `UPDATE project_phases
          SET ${fields.join(', ')}, updated_at = NOW()
        WHERE id = $${params.length - 2}
          AND project_id = $${params.length - 1}
          AND company_id = $${params.length}
        RETURNING *`,
      params
    );

    return rows[0] || null;
  }

  static async deletePhase(companyId, projectId, phaseId, client = pool) {
    const { rowCount } = await client.query(
      `DELETE FROM project_phases
        WHERE id = $1 AND project_id = $2 AND company_id = $3`,
      [phaseId, projectId, companyId]
    );
    return rowCount > 0;
  }

  // ── BOQ Items (جدول الكميات) ──────────────────────────────────────────────

  static async addBoqItem(companyId, projectId, data = {}, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO project_boq_items (
         company_id, project_id, phase_id, item_code, description,
         product_id, unit_id, unit_name, contract_quantity, unit_price,
         estimated_unit_cost, executed_quantity, sort_order, notes
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING *`,
      [
        companyId,
        projectId,
        data.phase_id || null,
        data.item_code,
        data.description,
        data.product_id || null,
        data.unit_id || null,
        data.unit_name || null,
        data.contract_quantity,
        data.unit_price ?? 0,
        data.estimated_unit_cost ?? 0,
        data.executed_quantity ?? 0,
        data.sort_order ?? 0,
        data.notes || null,
      ]
    );

    return rows[0];
  }

  static async updateBoqItem(companyId, projectId, itemId, patch = {}, client = pool) {
    const allowed = [
      'phase_id',
      'description',
      'unit_id',
      'unit_name',
      'contract_quantity',
      'unit_price',
      'estimated_unit_cost',
      'executed_quantity',
      'sort_order',
      'notes',
    ];

    const fields = [];
    const params = [];

    for (const key of allowed) {
      if (patch[key] !== undefined) {
        params.push(patch[key]);
        fields.push(`${key} = $${params.length}`);
      }
    }

    if (!fields.length) return null;

    params.push(itemId, projectId, companyId);
    const { rows } = await client.query(
      `UPDATE project_boq_items
          SET ${fields.join(', ')}, updated_at = NOW()
        WHERE id = $${params.length - 2}
          AND project_id = $${params.length - 1}
          AND company_id = $${params.length}
        RETURNING *`,
      params
    );

    return rows[0] || null;
  }

  static async deleteUnbilledBoqItem(companyId, projectId, itemId, client = pool) {
    const { rowCount } = await client.query(
      `DELETE FROM project_boq_items
        WHERE id = $1
          AND project_id = $2
          AND company_id = $3
          AND COALESCE(billed_quantity, 0) = 0`,
      [itemId, projectId, companyId]
    );
    return rowCount > 0;
  }

  // ── Variation Orders (أوامر التغيير) ───────────────────────────────────────

  static async createVariationOrder(companyId, projectId, data = {}, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO project_variation_orders (
         company_id, project_id, vo_number, vo_date, title, description,
         amount_delta, days_delta, status, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [
        companyId,
        projectId,
        data.vo_number,
        data.vo_date,
        data.title,
        data.description || null,
        data.amount_delta,
        data.days_delta ?? 0,
        data.status || 'draft',
        data.created_by,
      ]
    );

    return rows[0];
  }

  static async lockVariationOrderById(companyId, voId, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM project_variation_orders
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [voId, companyId]
    );
    return rows[0] || null;
  }

  static async findVariationOrderById(companyId, voId, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM project_variation_orders
       WHERE id = $1 AND company_id = $2
       LIMIT 1`,
      [voId, companyId]
    );
    return rows[0] || null;
  }

  static async approveVariationOrder(companyId, userId, voId, client = pool) {
    const { rows } = await client.query(
      `UPDATE project_variation_orders
          SET status = 'approved',
              approved_by = $1,
              approved_at = NOW(),
              updated_at = NOW()
        WHERE id = $2 AND company_id = $3
        RETURNING *`,
      [userId, voId, companyId]
    );
    return rows[0] || null;
  }

  // ── Progress Logs (سجلات نسب الإنجاز) ─────────────────────────────────────

  static async addProgressLog(companyId, projectId, data = {}, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO project_progress_logs (
         company_id, project_id, phase_id, log_date, reported_by_employee_id,
         completion_percent, work_summary, issues_and_risks, photos, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)
       RETURNING *`,
      [
        companyId,
        projectId,
        data.phase_id || null,
        data.log_date,
        data.reported_by_employee_id || null,
        data.completion_percent,
        data.work_summary,
        data.issues_and_risks || null,
        JSON.stringify(data.photos || []),
        data.created_by,
      ]
    );

    if (data.phase_id) {
      await client.query(
        `UPDATE project_phases
            SET completion_percent = $1,
                status = CASE
                  WHEN $1 >= 100 THEN 'completed'
                  WHEN $1 > 0 THEN 'in_progress'
                  ELSE status
                END,
                updated_at = NOW()
          WHERE id = $2 AND project_id = $3 AND company_id = $4`,
        [data.completion_percent, data.phase_id, projectId, companyId]
      );
    } else if (data.update_project_completion !== false) {
      await client.query(
        `UPDATE projects
            SET completion_percent = $1, updated_at = NOW()
          WHERE id = $2 AND company_id = $3`,
        [data.completion_percent, projectId, companyId]
      );
    }

    return rows[0];
  }
}

module.exports = Project;