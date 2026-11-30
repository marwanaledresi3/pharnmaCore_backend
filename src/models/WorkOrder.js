// models/WorkOrder.js
const { pool } = require('../config/pool');

const VALID_WO_TYPES = [
  'service_delivery',
  'preventive_maintenance',
  'corrective_repair',
  'installation',
  'inspection',
  'consulting',
  'other',
];

const VALID_WO_PRIORITIES = ['low', 'normal', 'high', 'urgent'];

const VALID_WO_BILLING_MODES = [
  'covered_by_contract',
  'fixed_fee',
  'time_and_material',
  'non_billable',
];

const VALID_WO_STATUSES = [
  'draft',
  'pending_approval',
  'scheduled',
  'in_progress',
  'on_hold',
  'completed',
  'invoiced',
  'closed',
  'returned_for_edit',
  'rejected',
  'cancelled',
];

class WorkOrder {
  /**
   * جلب قائمة أوامر العمل مع دعم الفلترة والبحث والترقيم
   */
  static async list(companyId, filters = {}, client = pool) {
    const conditions = ['wo.company_id = $1'];
    const params = [companyId];

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`wo.status = $${params.length}`);
    }

    if (Array.isArray(filters.statuses) && filters.statuses.length > 0) {
      params.push(filters.statuses);
      conditions.push(`wo.status = ANY($${params.length}::text[])`);
    }

    if (filters.work_order_type) {
      params.push(filters.work_order_type);
      conditions.push(`wo.work_order_type = $${params.length}`);
    }

    if (filters.priority) {
      params.push(filters.priority);
      conditions.push(`wo.priority = $${params.length}`);
    }

    if (filters.billing_mode) {
      params.push(filters.billing_mode);
      conditions.push(`wo.billing_mode = $${params.length}`);
    }

    if (filters.customer_id) {
      params.push(filters.customer_id);
      conditions.push(`wo.customer_id = $${params.length}`);
    }

    if (filters.service_contract_id) {
      params.push(filters.service_contract_id);
      conditions.push(`wo.service_contract_id = $${params.length}`);
    }

    if (filters.branch_id) {
      params.push(filters.branch_id);
      conditions.push(`wo.branch_id = $${params.length}`);
    }

    if (filters.cost_center_id) {
      params.push(filters.cost_center_id);
      conditions.push(`wo.cost_center_id = $${params.length}`);
    }

    if (filters.assigned_employee_id) {
      params.push(filters.assigned_employee_id);
      conditions.push(`wo.assigned_employee_id = $${params.length}`);
    }

    if (filters.date_from) {
      params.push(filters.date_from);
      conditions.push(`wo.work_order_date >= $${params.length}`);
    }

    if (filters.date_to) {
      params.push(filters.date_to);
      conditions.push(`wo.work_order_date <= $${params.length}`);
    }

    if (filters.search) {
      params.push(`%${String(filters.search).trim()}%`);
      const p = params.length;
      conditions.push(
        `(wo.work_order_number ILIKE $${p} OR wo.title ILIKE $${p} OR COALESCE(wo.description, '') ILIKE $${p} OR COALESCE(c.name, '') ILIKE $${p})`
      );
    }

    const limit = filters.limit ? Math.min(Number(filters.limit), 100) : null;
    const offset = filters.page && limit ? (Number(filters.page) - 1) * limit : 0;

    let paginationSql = '';
    if (limit) {
      params.push(limit);
      paginationSql += ` LIMIT $${params.length}`;
      if (offset > 0) {
        params.push(offset);
        paginationSql += ` OFFSET $${params.length}`;
      }
    }

    const { rows } = await client.query(
      `SELECT
         wo.*,
         c.name AS customer_name,
         sc.contract_number AS service_contract_number,
         sc.title AS service_contract_title,
         b.name AS branch_name,
         cc.code AS cost_center_code,
         cc.name AS cost_center_name,
         emp.full_name AS assigned_employee_name,
         cur.code AS currency_code,
         u_created.name AS created_by_name,
         u_completed.name AS completed_by_name
       FROM work_orders wo
       LEFT JOIN customers c
         ON c.id = wo.customer_id
        AND c.company_id = wo.company_id
       LEFT JOIN service_contracts sc
         ON sc.id = wo.service_contract_id
        AND sc.company_id = wo.company_id
       LEFT JOIN branches b
         ON b.id = wo.branch_id
        AND b.company_id = wo.company_id
       LEFT JOIN cost_centers cc
         ON cc.id = wo.cost_center_id
        AND cc.company_id = wo.company_id
       LEFT JOIN employees emp
         ON emp.id = wo.assigned_employee_id
        AND emp.company_id = wo.company_id
       LEFT JOIN currencies cur
         ON cur.id = wo.currency_id
       LEFT JOIN users u_created
         ON u_created.id = wo.created_by
       LEFT JOIN users u_completed
         ON u_completed.id = wo.completed_by
       WHERE ${conditions.join(' AND ')}
       ORDER BY wo.work_order_date DESC, wo.created_at DESC${paginationSql}`,
      params
    );

    return rows;
  }

  /**
   * جلب أمر عمل محدد بالمعرّف مع ساعات العمل والمواد المرتبطة به
   */
  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         wo.*,
         c.name AS customer_name,
         sc.contract_number AS service_contract_number,
         sc.title AS service_contract_title,
         b.name AS branch_name,
         cc.code AS cost_center_code,
         cc.name AS cost_center_name,
         emp.full_name AS assigned_employee_name,
         cur.code AS currency_code,
         u_created.name AS created_by_name,
         u_completed.name AS completed_by_name
       FROM work_orders wo
       LEFT JOIN customers c
         ON c.id = wo.customer_id
        AND c.company_id = wo.company_id
       LEFT JOIN service_contracts sc
         ON sc.id = wo.service_contract_id
        AND sc.company_id = wo.company_id
       LEFT JOIN branches b
         ON b.id = wo.branch_id
        AND b.company_id = wo.company_id
       LEFT JOIN cost_centers cc
         ON cc.id = wo.cost_center_id
        AND cc.company_id = wo.company_id
       LEFT JOIN employees emp
         ON emp.id = wo.assigned_employee_id
        AND emp.company_id = wo.company_id
       LEFT JOIN currencies cur
         ON cur.id = wo.currency_id
       LEFT JOIN users u_created
         ON u_created.id = wo.created_by
       LEFT JOIN users u_completed
         ON u_completed.id = wo.completed_by
       WHERE wo.id = $1 AND wo.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    const wo = rows[0] || null;
    if (!wo) return null;

    const [timesheets, materials] = await Promise.all([
      this.listTimesheets(companyId, id, client),
      this.listMaterials(companyId, id, client),
    ]);

    wo.timesheets = timesheets;
    wo.materials = materials;
    return wo;
  }

  /**
   * قفل سجل أمر العمل للتحديث الآمن داخل معاملة
   */
  static async lockById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM work_orders
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  /**
   * جلب سجلات ساعات العمل لأمر عمل محدد
   */
  static async listTimesheets(companyId, workOrderId, client = pool) {
    const { rows } = await client.query(
      `SELECT
         wot.*,
         emp.full_name AS employee_name
       FROM work_order_timesheets wot
       LEFT JOIN employees emp
         ON emp.id = wot.employee_id
        AND emp.company_id = wot.company_id
       WHERE wot.company_id = $1
         AND wot.work_order_id = $2
       ORDER BY wot.work_date ASC, wot.created_at ASC`,
      [companyId, workOrderId]
    );
    return rows;
  }

  /**
   * جلب بنود المواد وقطع الغيار لأمر عمل محدد
   */
  static async listMaterials(companyId, workOrderId, client = pool) {
    const { rows } = await client.query(
      `SELECT
         wom.*,
         p.sku AS product_sku,
         p.name AS product_name,
         w.name AS warehouse_name,
         u.name AS unit_name
       FROM work_order_materials wom
       JOIN products p
         ON p.id = wom.product_id
        AND p.company_id = wom.company_id
       JOIN warehouses w
         ON w.id = wom.warehouse_id
        AND w.company_id = wom.company_id
       LEFT JOIN units u
         ON u.id = wom.unit_id
       WHERE wom.company_id = $1
         AND wom.work_order_id = $2
       ORDER BY wom.created_at ASC, wom.id ASC`,
      [companyId, workOrderId]
    );
    return rows;
  }

  /**
   * إنشاء أمر عمل جديد
   */
  static async create(companyId, payload, client = pool) {
    const {
      work_order_number,
      work_order_date,
      title,
      description = null,
      work_order_type = 'service_delivery',
      customer_id = null,
      service_contract_id = null,
      branch_id = null,
      cost_center_id = null,
      assigned_employee_id = null,
      currency_id,
      exchange_rate = 1,
      priority = 'normal',
      billing_mode = 'time_and_material',
      scheduled_start_at = null,
      scheduled_end_at = null,
      estimated_hours = 0,
      other_cost = 0,
      billable_amount = 0,
      tax_rate = 0,
      tax_amount = 0,
      status = 'draft',
      approval_request_id = null,
      resolution_notes = null,
      created_by = null,
    } = payload;

    const { rows } = await client.query(
      `INSERT INTO work_orders (
         company_id,
         work_order_number,
         work_order_date,
         title,
         description,
         work_order_type,
         customer_id,
         service_contract_id,
         branch_id,
         cost_center_id,
         assigned_employee_id,
         currency_id,
         exchange_rate,
         priority,
         billing_mode,
         scheduled_start_at,
         scheduled_end_at,
         estimated_hours,
         other_cost,
         billable_amount,
         tax_rate,
         tax_amount,
         status,
         approval_request_id,
         resolution_notes,
         created_by
       )
       VALUES (
         $1, $2, COALESCE($3::date, CURRENT_DATE), $4, $5, $6, $7, $8, $9, $10,
         $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26
       )
       RETURNING *`,
      [
        companyId,
        work_order_number,
        work_order_date || null,
        title,
        description,
        work_order_type,
        customer_id || null,
        service_contract_id || null,
        branch_id || null,
        cost_center_id || null,
        assigned_employee_id || null,
        currency_id,
        Number(exchange_rate ?? 1),
        priority,
        billing_mode,
        scheduled_start_at || null,
        scheduled_end_at || null,
        Number(estimated_hours ?? 0),
        Number(other_cost ?? 0),
        Number(billable_amount ?? 0),
        Number(tax_rate ?? 0),
        Number(tax_amount ?? 0),
        status,
        approval_request_id || null,
        resolution_notes,
        created_by || null,
      ]
    );

    return this.findById(companyId, rows[0].id, client);
  }

  /**
   * تحديث الحقول القابلة للتعديل على أمر عمل
   */
  static async updateEditable(companyId, id, patch = {}, client = pool) {
    const allowedMap = {
      work_order_date: 'work_order_date',
      title: 'title',
      description: 'description',
      work_order_type: 'work_order_type',
      customer_id: 'customer_id',
      service_contract_id: 'service_contract_id',
      branch_id: 'branch_id',
      cost_center_id: 'cost_center_id',
      assigned_employee_id: 'assigned_employee_id',
      currency_id: 'currency_id',
      exchange_rate: 'exchange_rate',
      priority: 'priority',
      billing_mode: 'billing_mode',
      scheduled_start_at: 'scheduled_start_at',
      scheduled_end_at: 'scheduled_end_at',
      actual_start_at: 'actual_start_at',
      actual_end_at: 'actual_end_at',
      estimated_hours: 'estimated_hours',
      other_cost: 'other_cost',
      billable_amount: 'billable_amount',
      tax_rate: 'tax_rate',
      tax_amount: 'tax_amount',
      customer_rating: 'customer_rating',
      resolution_notes: 'resolution_notes',
      approval_request_id: 'approval_request_id',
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
      return this.findById(companyId, id, client);
    }

    fields.push('updated_at = NOW()');
    params.push(id, companyId);

    const { rows } = await client.query(
      `UPDATE work_orders
          SET ${fields.join(', ')}
        WHERE id = $${params.length - 1}
          AND company_id = $${params.length}
        RETURNING id`,
      params
    );

    if (!rows.length) return null;
    return this.findById(companyId, id, client);
  }

  /**
   * تغيير حالة أمر العمل مع ضبط حقول التنفيذ أو الإكمال إن لزم
   */
  static async transitionStatus(companyId, id, nextStatus, meta = {}, client = pool) {
    const setClauses = ['status = $3', 'updated_at = NOW()'];
    const params = [id, companyId, nextStatus];

    if (nextStatus === 'in_progress') {
      setClauses.push('actual_start_at = COALESCE(actual_start_at, NOW())');
    }

    if (nextStatus === 'completed') {
      params.push(meta.actorId || null);
      setClauses.push(
        `actual_end_at = COALESCE(actual_end_at, NOW()),
         completed_by = COALESCE(completed_by, $${params.length}),
         completed_at = COALESCE(completed_at, NOW())`
      );
    }

    if (meta.resolutionNotes !== undefined) {
      params.push(meta.resolutionNotes);
      setClauses.push(`resolution_notes = $${params.length}`);
    }

    const { rows } = await client.query(
      `UPDATE work_orders
          SET ${setClauses.join(', ')}
        WHERE id = $1 AND company_id = $2
        RETURNING id`,
      params
    );

    if (!rows.length) return null;
    return this.findById(companyId, id, client);
  }

  /**
   * حذف أمر عمل في حالة مسودة أو مرفوض أو ملغى
   */
  static async remove(companyId, id, client = pool) {
    const { rows } = await client.query(
      `DELETE FROM work_orders
        WHERE id = $1 AND company_id = $2
        RETURNING id`,
      [id, companyId]
    );
    return Boolean(rows[0]);
  }

  /**
   * جلب بند مادة محدد لأمر عمل داخل الشركة
   */
  static async findMaterialById(companyId, materialId, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM work_order_materials
       WHERE id = $1 AND company_id = $2
       LIMIT 1`,
      [materialId, companyId]
    );
    return rows[0] || null;
  }

  /**
   * إضافة بند مادة/قطعة غيار لأمر عمل
   */
  static async addMaterial(companyId, workOrderId, payload, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO work_order_materials (
         company_id,
         work_order_id,
         product_id,
         warehouse_id,
         batch_id,
         unit_id,
         conversion_factor,
         quantity,
         base_quantity,
         unit_bill_price,
         is_billable,
         notes
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [
        companyId,
        workOrderId,
        payload.product_id,
        payload.warehouse_id,
        payload.batch_id || null,
        payload.unit_id || null,
        Number(payload.conversion_factor ?? 1),
        Number(payload.quantity),
        Number(payload.base_quantity),
        Number(payload.unit_bill_price ?? 0),
        Boolean(payload.is_billable ?? true),
        payload.notes || null,
      ]
    );
    return rows[0];
  }

  /**
   * صرف بند مادة عبر دالة قاعدة البيانات fn_issue_work_order_material
   */
  static async issueMaterial(companyId, materialId, actorId = null, client = pool) {
    const { rows } = await client.query(
      `SELECT public.fn_issue_work_order_material($1, $2) AS journal_entry_id`,
      [materialId, actorId]
    );
    return rows[0]?.journal_entry_id || null;
  }

  /**
   * فوترة أمر عمل عبر دالة قاعدة البيانات fn_invoice_work_order
   */
  static async invoice(companyId, workOrderId, actorId = null, client = pool) {
    const { rows } = await client.query(
      `SELECT public.fn_invoice_work_order($1, $2) AS invoice_id`,
      [workOrderId, actorId]
    );
    return rows[0]?.invoice_id || null;
  }
}

module.exports = WorkOrder;
module.exports.VALID_WO_TYPES = VALID_WO_TYPES;
module.exports.VALID_WO_PRIORITIES = VALID_WO_PRIORITIES;
module.exports.VALID_WO_BILLING_MODES = VALID_WO_BILLING_MODES;
module.exports.VALID_WO_STATUSES = VALID_WO_STATUSES;