// models/ContractBillingSchedule.js
const { pool } = require('../config/pool');

class ContractBillingSchedule {
  /**
   * جلب جدول الدفعات مع دعم الفلترة حسب العقد، العميل، الحالة، ونطاق تواريخ الفوترة أو الاستحقاق
   */
  static async list(companyId, filters = {}, client = pool) {
    const conditions = ['cbs.company_id = $1'];
    const params = [companyId];

    if (filters.contract_id) {
      params.push(filters.contract_id);
      conditions.push(`cbs.contract_id = $${params.length}`);
    }

    if (filters.customer_id) {
      params.push(filters.customer_id);
      conditions.push(`sc.customer_id = $${params.length}`);
    }

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`cbs.status = $${params.length}`);
    }

    if (filters.billing_from) {
      params.push(filters.billing_from);
      conditions.push(`cbs.billing_date >= $${params.length}::date`);
    }

    if (filters.billing_to) {
      params.push(filters.billing_to);
      conditions.push(`cbs.billing_date <= $${params.length}::date`);
    }

    if (filters.due_from) {
      params.push(filters.due_from);
      conditions.push(`cbs.due_date >= $${params.length}::date`);
    }

    if (filters.due_to) {
      params.push(filters.due_to);
      conditions.push(`cbs.due_date <= $${params.length}::date`);
    }

    const { rows } = await client.query(
      `SELECT
         cbs.*,
         sc.contract_number,
         sc.title AS contract_title,
         sc.customer_id,
         sc.currency_id,
         sc.status AS contract_status,
         c.name AS customer_name,
         inv.invoice_number,
         inv.status AS invoice_status
       FROM contract_billing_schedules cbs
       JOIN service_contracts sc
         ON sc.id = cbs.contract_id
        AND sc.company_id = cbs.company_id
       LEFT JOIN customers c
         ON c.id = sc.customer_id
        AND c.company_id = sc.company_id
       LEFT JOIN invoices inv
         ON inv.id = cbs.invoice_id
        AND inv.company_id = cbs.company_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY cbs.billing_date ASC, cbs.installment_no ASC`,
      params
    );

    return rows;
  }

  /**
   * جلب دفعة محددة بالمعرّف مع تفاصيل العقد والفاتورة والعميل
   */
  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         cbs.*,
         sc.contract_number,
         sc.title AS contract_title,
         sc.customer_id,
         sc.currency_id,
         sc.status AS contract_status,
         c.name AS customer_name,
         inv.invoice_number,
         inv.status AS invoice_status
       FROM contract_billing_schedules cbs
       JOIN service_contracts sc
         ON sc.id = cbs.contract_id
        AND sc.company_id = cbs.company_id
       LEFT JOIN customers c
         ON c.id = sc.customer_id
        AND c.company_id = sc.company_id
       LEFT JOIN invoices inv
         ON inv.id = cbs.invoice_id
        AND inv.company_id = cbs.company_id
       WHERE cbs.id = $1 AND cbs.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    return rows[0] || null;
  }

  /**
   * جلب دفعة محددة برقم القسط داخل عقد معين
   */
  static async findByInstallment(companyId, contractId, installmentNo, client = pool) {
    const { rows } = await client.query(
      `SELECT cbs.*
       FROM contract_billing_schedules cbs
       WHERE cbs.company_id = $1
         AND cbs.contract_id = $2
         AND cbs.installment_no = $3
       LIMIT 1`,
      [companyId, contractId, installmentNo]
    );

    return rows[0] || null;
  }

  /**
   * جلب الدفعات المجدولة المستحقة للفوترة حتى تاريخ معين (للعقود النشطة فقط)
   */
  static async listDueForBilling(companyId, asOfDate = null, client = pool) {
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
        AND c.company_id = sc.company_id
       WHERE cbs.company_id = $1
         AND cbs.status = 'scheduled'
         AND sc.status = 'active'
         AND cbs.billing_date <= COALESCE($2::date, CURRENT_DATE)
       ORDER BY cbs.billing_date ASC, cbs.installment_no ASC`,
      [companyId, asOfDate]
    );

    return rows;
  }

  /**
   * جلب الدفعة المجدولة القادمة لعقد معين
   */
  static async findNextScheduled(companyId, contractId, client = pool) {
    const { rows } = await client.query(
      `SELECT cbs.*
       FROM contract_billing_schedules cbs
       WHERE cbs.company_id = $1
         AND cbs.contract_id = $2
         AND cbs.status = 'scheduled'
       ORDER BY cbs.installment_no ASC, cbs.billing_date ASC
       LIMIT 1`,
      [companyId, contractId]
    );

    return rows[0] || null;
  }

  /**
   * ملخص مالي وكمّي لجدول الفوترة لعقد واحد أو لكل عقود الشركة
   */
  static async getSummary(companyId, contractId = null, client = pool) {
    const conditions = ['cbs.company_id = $1'];
    const params = [companyId];

    if (contractId) {
      params.push(contractId);
      conditions.push(`cbs.contract_id = $${params.length}`);
    }

    const { rows } = await client.query(
      `SELECT
         COUNT(*)::int AS total_installments,
         COUNT(*) FILTER (WHERE cbs.status = 'scheduled')::int AS scheduled_count,
         COUNT(*) FILTER (WHERE cbs.status = 'invoiced')::int AS invoiced_count,
         COUNT(*) FILTER (WHERE cbs.status = 'skipped')::int AS skipped_count,
         COUNT(*) FILTER (WHERE cbs.status = 'cancelled')::int AS cancelled_count,
         COALESCE(SUM(cbs.total_amount), 0) AS total_scheduled_value,
         COALESCE(SUM(cbs.total_amount) FILTER (WHERE cbs.status = 'invoiced'), 0) AS invoiced_amount,
         COALESCE(SUM(cbs.total_amount) FILTER (WHERE cbs.status = 'scheduled'), 0) AS remaining_amount,
         COALESCE(SUM(cbs.total_amount) FILTER (WHERE cbs.status = 'scheduled' AND cbs.billing_date <= CURRENT_DATE), 0) AS overdue_unbilled_amount
       FROM contract_billing_schedules cbs
       WHERE ${conditions.join(' AND ')}`,
      params
    );

    return rows[0];
  }

  /**
   * تحديث تواريخ الفوترة/الاستحقاق أو الملاحظات لدفعة مجدولة (غير مفوترة)
   */
  static async updateScheduled(companyId, id, payload = {}, client = pool) {
    const fields = [];
    const params = [];

    if (payload.billing_date !== undefined) {
      params.push(payload.billing_date);
      fields.push(`billing_date = $${params.length}::date`);
    }
    if (payload.due_date !== undefined) {
      params.push(payload.due_date);
      fields.push(`due_date = $${params.length}::date`);
    }
    if (payload.notes !== undefined) {
      params.push(payload.notes);
      fields.push(`notes = $${params.length}`);
    }

    if (!fields.length) return this.findById(companyId, id, client);

    params.push(id, companyId);
    const { rows } = await client.query(
      `UPDATE contract_billing_schedules
          SET ${fields.join(', ')}, updated_at = NOW()
        WHERE id = $${params.length - 1}
          AND company_id = $${params.length}
          AND status = 'scheduled'
        RETURNING *`,
      params
    );

    return rows[0] || null;
  }

  /**
   * تخطي دفعة مجدولة
   */
  static async skip(companyId, id, notes = null, client = pool) {
    const { rows } = await client.query(
      `UPDATE contract_billing_schedules
          SET status = 'skipped',
              notes = COALESCE($1, notes),
              updated_at = NOW()
        WHERE id = $2
          AND company_id = $3
          AND status = 'scheduled'
        RETURNING *`,
      [notes, id, companyId]
    );

    return rows[0] || null;
  }

  /**
   * إعادة تفعيل دفعة تم تخطيها لتعود إلى مجدولة
   */
  static async unskip(companyId, id, notes = null, client = pool) {
    const { rows } = await client.query(
      `UPDATE contract_billing_schedules
          SET status = 'scheduled',
              notes = COALESCE($1, notes),
              updated_at = NOW()
        WHERE id = $2
          AND company_id = $3
          AND status = 'skipped'
        RETURNING *`,
      [notes, id, companyId]
    );

    return rows[0] || null;
  }

  /**
   * إلغاء جميع الدفعات المجدولة المتبقية لعقد معين (عند إنهاء أو إلغاء العقد)
   */
  static async cancelRemainingForContract(companyId, contractId, notes = null, client = pool) {
    const { rows } = await client.query(
      `UPDATE contract_billing_schedules
          SET status = 'cancelled',
              notes = COALESCE($1, notes),
              updated_at = NOW()
        WHERE company_id = $2
          AND contract_id = $3
          AND status = 'scheduled'
        RETURNING *`,
      [notes, companyId, contractId]
    );

    return rows;
  }
}

module.exports = ContractBillingSchedule;

