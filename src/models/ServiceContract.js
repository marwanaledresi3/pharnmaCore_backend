// models/ServiceContract.js
const { pool } = require('../config/pool');

const VALID_CONTRACT_TYPES = [
  'retainer',
  'maintenance',
  'sla_support',
  'consulting',
  'subscription',
  'time_and_material',
  'other',
];

const VALID_BILLING_CYCLES = [
  'one_time',
  'monthly',
  'quarterly',
  'semi_annual',
  'annual',
  'milestone',
  'on_completion',
];

const VALID_CONTRACT_STATUSES = [
  'draft',
  'pending_approval',
  'active',
  'suspended',
  'expired',
  'terminated',
  'completed',
  'returned_for_edit',
  'rejected',
  'cancelled',
];

class ServiceContract {
  /**
   * جلب قائمة عقود الخدمات مع الفلترة والبحث والترقيم
   */
  static async list(companyId, filters = {}, client = pool) {
    const conditions = ['sc.company_id = $1'];
    const params = [companyId];

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`sc.status = $${params.length}`);
    }

    if (Array.isArray(filters.statuses) && filters.statuses.length > 0) {
      params.push(filters.statuses);
      conditions.push(`sc.status = ANY($${params.length}::text[])`);
    }

    if (filters.contract_type) {
      params.push(filters.contract_type);
      conditions.push(`sc.contract_type = $${params.length}`);
    }

    if (filters.billing_cycle) {
      params.push(filters.billing_cycle);
      conditions.push(`sc.billing_cycle = $${params.length}`);
    }

    if (filters.customer_id) {
      params.push(filters.customer_id);
      conditions.push(`sc.customer_id = $${params.length}`);
    }

    if (filters.branch_id) {
      params.push(filters.branch_id);
      conditions.push(`sc.branch_id = $${params.length}`);
    }

    if (filters.cost_center_id) {
      params.push(filters.cost_center_id);
      conditions.push(`sc.cost_center_id = $${params.length}`);
    }

    if (filters.account_manager_id) {
      params.push(filters.account_manager_id);
      conditions.push(`sc.account_manager_id = $${params.length}`);
    }

    if (filters.date_from) {
      params.push(filters.date_from);
      conditions.push(`sc.end_date >= $${params.length}`);
    }

    if (filters.date_to) {
      params.push(filters.date_to);
      conditions.push(`sc.start_date <= $${params.length}`);
    }

    if (filters.search) {
      params.push(`%${String(filters.search).trim()}%`);
      const p = params.length;
      conditions.push(
        `(sc.contract_number ILIKE $${p} OR sc.title ILIKE $${p} OR COALESCE(c.name, '') ILIKE $${p})`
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
         sc.*,
         c.name AS customer_name,
         b.name AS branch_name,
         cc.code AS cost_center_code,
         cc.name AS cost_center_name,
         emp.full_name AS account_manager_name,
         cur.code AS currency_code,
         u_created.name AS created_by_name,
         u_approved.name AS approved_by_name
       FROM service_contracts sc
       LEFT JOIN customers c
         ON c.id = sc.customer_id
        AND c.company_id = sc.company_id
       LEFT JOIN branches b
         ON b.id = sc.branch_id
        AND b.company_id = sc.company_id
       LEFT JOIN cost_centers cc
         ON cc.id = sc.cost_center_id
        AND cc.company_id = sc.company_id
       LEFT JOIN employees emp
         ON emp.id = sc.account_manager_id
        AND emp.company_id = sc.company_id
       LEFT JOIN currencies cur
         ON cur.id = sc.currency_id
       LEFT JOIN users u_created
         ON u_created.id = sc.created_by
       LEFT JOIN users u_approved
         ON u_approved.id = sc.approved_by
       WHERE ${conditions.join(' AND ')}
       ORDER BY sc.start_date DESC, sc.created_at DESC${paginationSql}`,
      params
    );

    return rows;
  }

  /**
   * جلب عقد خدمة محدد مع بنود العقد وجدولة الفوترة الدورية
   */
  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         sc.*,
         c.name AS customer_name,
         b.name AS branch_name,
         cc.code AS cost_center_code,
         cc.name AS cost_center_name,
         emp.full_name AS account_manager_name,
         cur.code AS currency_code,
         u_created.name AS created_by_name,
         u_approved.name AS approved_by_name
       FROM service_contracts sc
       LEFT JOIN customers c
         ON c.id = sc.customer_id
        AND c.company_id = sc.company_id
       LEFT JOIN branches b
         ON b.id = sc.branch_id
        AND b.company_id = sc.company_id
       LEFT JOIN cost_centers cc
         ON cc.id = sc.cost_center_id
        AND cc.company_id = sc.company_id
       LEFT JOIN employees emp
         ON emp.id = sc.account_manager_id
        AND emp.company_id = sc.company_id
       LEFT JOIN currencies cur
         ON cur.id = sc.currency_id
       LEFT JOIN users u_created
         ON u_created.id = sc.created_by
       LEFT JOIN users u_approved
         ON u_approved.id = sc.approved_by
       WHERE sc.id = $1 AND sc.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    const contract = rows[0] || null;
    if (!contract) return null;

    const [items, billingSchedules] = await Promise.all([
      this.listItems(companyId, id, client),
      this.listBillingSchedules(companyId, id, client),
    ]);

    contract.items = items;
    contract.billing_schedules = billingSchedules;
    return contract;
  }

  /**
   * قفل سجل العقد للتحديث الآمن داخل معاملة
   */
  static async lockById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM service_contracts
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  /**
   * جلب بنود العقد
   */
  static async listItems(companyId, contractId, client = pool) {
    const { rows } = await client.query(
      `SELECT
         sci.*,
         p.sku AS product_sku,
         p.name AS product_name,
         u.name AS unit_name
       FROM service_contract_items sci
       LEFT JOIN products p
         ON p.id = sci.product_id
        AND p.company_id = sci.company_id
       LEFT JOIN units u
         ON u.id = sci.unit_id
       WHERE sci.company_id = $1
         AND sci.contract_id = $2
       ORDER BY sci.sort_order ASC, sci.id ASC`,
      [companyId, contractId]
    );
    return rows;
  }

  /**
   * استبدال بنود العقد بالكامل
   */
  static async replaceItems(companyId, contractId, items = [], client = pool) {
    await client.query(
      `DELETE FROM service_contract_items
       WHERE company_id = $1 AND contract_id = $2`,
      [companyId, contractId]
    );

    if (!Array.isArray(items) || items.length === 0) return [];

    const inserted = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const { rows } = await client.query(
        `INSERT INTO service_contract_items (
           company_id, contract_id, product_id, description,
           unit_id, quantity, unit_price, tax_rate, sort_order
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [
          companyId,
          contractId,
          item.product_id || null,
          String(item.description).trim(),
          item.unit_id || null,
          Number(item.quantity ?? 1),
          Number(item.unit_price ?? 0),
          Number(item.tax_rate ?? 0),
          item.sort_order !== undefined ? Number(item.sort_order) : i,
        ]
      );
      inserted.push(rows[0]);
    }
    return inserted;
  }

  /**
   * جلب جداول الفوترة الدورية الخاصة بالعقد
   */
  static async listBillingSchedules(companyId, contractId, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM contract_billing_schedules
       WHERE company_id = $1 AND contract_id = $2
       ORDER BY installment_no ASC, billing_date ASC`,
      [companyId, contractId]
    );
    return rows;
  }

  /**
   * توليد جدولة الفوترة الدورية عبر دالة قاعدة البيانات fn_generate_contract_billing_schedule
   */
  static async generateBillingSchedule(companyId, contractId, client = pool) {
    const { rows } = await client.query(
      `SELECT public.fn_generate_contract_billing_schedule($1) AS installments_count`,
      [contractId]
    );
    const count = Number(rows[0]?.installments_count || 0);
    const schedules = await this.listBillingSchedules(companyId, contractId, client);
    return { installments_count: count, schedules };
  }

  /**
   * ترحيل قسط فوترة محدد عبر دالة قاعدة البيانات fn_post_contract_billing
   */
  static async postBillingSchedule(companyId, scheduleId, actorId = null, client = pool) {
    const { rows } = await client.query(
      `SELECT public.fn_post_contract_billing($1, $2) AS invoice_id`,
      [scheduleId, actorId]
    );
    return rows[0]?.invoice_id || null;
  }

  /**
   * إنشاء عقد خدمة جديد
   */
  static async create(companyId, payload, client = pool) {
    const {
      contract_number,
      title,
      contract_type = 'maintenance',
      customer_id,
      branch_id = null,
      cost_center_id = null,
      account_manager_id = null,
      currency_id,
      exchange_rate = 1,
      start_date,
      end_date,
      auto_renew = false,
      renewal_notice_days = 30,
      billing_cycle = 'monthly',
      contract_value = 0,
      periodic_amount = 0,
      tax_rate = 0,
      included_hours = 0,
      overage_hourly_rate = 0,
      sla_response_hours = null,
      sla_resolution_hours = null,
      status = 'draft',
      approval_request_id = null,
      terms_and_conditions = null,
      notes = null,
      created_by = null,
      items = [],
    } = payload;

    const { rows } = await client.query(
      `INSERT INTO service_contracts (
         company_id,
         contract_number,
         title,
         contract_type,
         customer_id,
         branch_id,
         cost_center_id,
         account_manager_id,
         currency_id,
         exchange_rate,
         start_date,
         end_date,
         auto_renew,
         renewal_notice_days,
         billing_cycle,
         contract_value,
         periodic_amount,
         tax_rate,
         included_hours,
         overage_hourly_rate,
         sla_response_hours,
         sla_resolution_hours,
         status,
         approval_request_id,
         terms_and_conditions,
         notes,
         created_by
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
         $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
         $21, $22, $23, $24, $25, $26, $27
       )
       RETURNING *`,
      [
        companyId,
        contract_number,
        title,
        contract_type,
        customer_id,
        branch_id || null,
        cost_center_id || null,
        account_manager_id || null,
        currency_id,
        Number(exchange_rate ?? 1),
        start_date,
        end_date,
        Boolean(auto_renew),
        Number(renewal_notice_days ?? 30),
        billing_cycle,
        Number(contract_value ?? 0),
        Number(periodic_amount ?? 0),
        Number(tax_rate ?? 0),
        Number(included_hours ?? 0),
        Number(overage_hourly_rate ?? 0),
        sla_response_hours !== undefined ? sla_response_hours : null,
        sla_resolution_hours !== undefined ? sla_resolution_hours : null,
        status,
        approval_request_id || null,
        terms_and_conditions || null,
        notes || null,
        created_by || null,
      ]
    );

    const contract = rows[0];

    if (Array.isArray(items) && items.length > 0) {
      await this.replaceItems(companyId, contract.id, items, client);
    }

    return this.findById(companyId, contract.id, client);
  }

  /**
   * تحديث الحقول القابلة للتعديل في العقد
   */
  static async updateEditable(companyId, id, patch = {}, client = pool) {
    const allowedMap = {
      title: 'title',
      contract_type: 'contract_type',
      customer_id: 'customer_id',
      branch_id: 'branch_id',
      cost_center_id: 'cost_center_id',
      account_manager_id: 'account_manager_id',
      currency_id: 'currency_id',
      exchange_rate: 'exchange_rate',
      start_date: 'start_date',
      end_date: 'end_date',
      auto_renew: 'auto_renew',
      renewal_notice_days: 'renewal_notice_days',
      billing_cycle: 'billing_cycle',
      contract_value: 'contract_value',
      periodic_amount: 'periodic_amount',
      tax_rate: 'tax_rate',
      included_hours: 'included_hours',
      overage_hourly_rate: 'overage_hourly_rate',
      sla_response_hours: 'sla_response_hours',
      sla_resolution_hours: 'sla_resolution_hours',
      approval_request_id: 'approval_request_id',
      terms_and_conditions: 'terms_and_conditions',
      notes: 'notes',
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
      `UPDATE service_contracts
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
   * تغيير حالة العقد مع تسجيل الاعتماد عند التفعيل
   */
  static async transitionStatus(companyId, id, nextStatus, meta = {}, client = pool) {
    const setClauses = ['status = $3', 'updated_at = NOW()'];
    const params = [id, companyId, nextStatus];

    if (nextStatus === 'active') {
      params.push(meta.actorId || null);
      setClauses.push(
        `approved_by = COALESCE(approved_by, $${params.length}),
         approved_at = COALESCE(approved_at, NOW())`
      );
    }

    if (meta.notes !== undefined) {
      params.push(meta.notes);
      setClauses.push(`notes = $${params.length}`);
    }

    const { rows } = await client.query(
      `UPDATE service_contracts
          SET ${setClauses.join(', ')}
        WHERE id = $1 AND company_id = $2
        RETURNING id`,
      params
    );

    if (!rows.length) return null;
    return this.findById(companyId, id, client);
  }

  /**
   * جلب تقرير ربحية العقد من العرض v_service_contract_profitability
   */
  static async getProfitability(companyId, contractId, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM v_service_contract_profitability
       WHERE company_id = $1 AND contract_id = $2
       LIMIT 1`,
      [companyId, contractId]
    );
    return rows[0] || null;
  }

  /**
   * حذف عقد في حالة مسودة أو مرفوض أو ملغى
   */
  static async remove(companyId, id, client = pool) {
    const { rows } = await client.query(
      `DELETE FROM service_contracts
        WHERE id = $1 AND company_id = $2
        RETURNING id`,
      [id, companyId]
    );
    return Boolean(rows[0]);
  }

  /**
   * تفعيل عقد خدمة إذا كان في حالة مسودة أو موقّف مؤقتاً
   */
  static async activate(companyId, id, actorId = null, client = pool) {
    const existing = await this.lockById(companyId, id, client);
    if (!existing) return null;
    if (!['draft', 'suspended'].includes(existing.status)) {
      return { conflictStatus: existing.status };
    }

    return this.transitionStatus(companyId, id, 'active', { actorId }, client);
  }

  /**
   * تقرير ربحية عقود الخدمات (مع دعم الفلترة حسب العقد أو العميل أو الحالة أو التاريخ)
   */
  static async getProfitabilityReport(companyId, filters = {}, client = pool) {
    const conditions = ['v.company_id = $1'];
    const params = [companyId];

    if (filters.contract_id) {
      params.push(filters.contract_id);
      conditions.push(`v.contract_id = $${params.length}`);
    }
    if (filters.customer_id) {
      params.push(filters.customer_id);
      conditions.push(`v.customer_id = $${params.length}`);
    }
    if (filters.status) {
      params.push(filters.status);
      conditions.push(`v.status = $${params.length}`);
    }
    if (filters.date_from) {
      params.push(filters.date_from);
      conditions.push(`v.end_date >= $${params.length}`);
    }
    if (filters.date_to) {
      params.push(filters.date_to);
      conditions.push(`v.start_date <= $${params.length}`);
    }

    const { rows } = await client.query(
      `SELECT v.*, c.name AS customer_name
       FROM v_service_contract_profitability v
       LEFT JOIN customers c
         ON c.id = v.customer_id
        AND c.company_id = v.company_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY v.start_date DESC, v.contract_number ASC`,
      params
    );
    return rows;
  }

  /**
   * جلب الأقساط المجدولة المستحقة أو المجدولة للفوترة
   */
  static async listDueBillings(companyId, filters = {}, client = pool) {
    const conditions = ['cbs.company_id = $1'];
    const params = [companyId];

    const status = filters.status || 'scheduled';
    params.push(status);
    conditions.push(`cbs.status = $${params.length}`);

    if (filters.contract_id) {
      params.push(filters.contract_id);
      conditions.push(`cbs.contract_id = $${params.length}`);
    }
    if (filters.customer_id) {
      params.push(filters.customer_id);
      conditions.push(`sc.customer_id = $${params.length}`);
    }
    if (filters.due_before || filters.billing_date_to) {
      params.push(filters.due_before || filters.billing_date_to);
      conditions.push(`cbs.billing_date <= $${params.length}::date`);
    }
    if (filters.billing_date_from) {
      params.push(filters.billing_date_from);
      conditions.push(`cbs.billing_date >= $${params.length}::date`);
    }

    const { rows } = await client.query(
      `SELECT
         cbs.*,
         sc.contract_number,
         sc.title AS contract_title,
         sc.customer_id,
         sc.currency_id,
         c.name AS customer_name
       FROM contract_billing_schedules cbs
       JOIN service_contracts sc
         ON sc.id = cbs.contract_id
        AND sc.company_id = cbs.company_id
       LEFT JOIN customers c
         ON c.id = sc.customer_id
        AND c.company_id = cbs.company_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY cbs.billing_date ASC, cbs.installment_no ASC`,
      params
    );
    return rows;
  }

  /**
   * تخطي قسط مجدول في حالة scheduled
   */
  static async skipSchedule(companyId, scheduleId, client = pool) {
    const { rows } = await client.query(
      `UPDATE contract_billing_schedules
          SET status = 'skipped', updated_at = NOW()
        WHERE id = $1 AND company_id = $2 AND status = 'scheduled'
        RETURNING *`,
      [scheduleId, companyId]
    );
    return rows[0] || null;
  }
}

module.exports = ServiceContract;
module.exports.VALID_CONTRACT_TYPES = VALID_CONTRACT_TYPES;
module.exports.VALID_BILLING_CYCLES = VALID_BILLING_CYCLES;
module.exports.VALID_CONTRACT_STATUSES = VALID_CONTRACT_STATUSES;