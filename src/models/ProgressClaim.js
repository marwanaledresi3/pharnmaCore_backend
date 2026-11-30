// models/ProgressClaim.js
const { pool } = require('../config/pool');

const VALID_CLAIM_TYPES = ['interim', 'final', 'advance', 'retention_release'];
const VALID_CLAIM_STATUSES = [
  'draft',
  'submitted',
  'pending_approval',
  'returned_for_edit',
  'approved',
  'posted',
  'rejected',
  'cancelled',
];

class ProgressClaim {
  static VALID_CLAIM_TYPES = VALID_CLAIM_TYPES;
  static VALID_CLAIM_STATUSES = VALID_CLAIM_STATUSES;

  /**
   * جلب قائمة المستخلصات مع دعم الفلترة والترقيم
   */
  static async list(companyId, filters = {}, client = pool) {
    const safeLimit = Math.min(Math.max(Number(filters.limit) || 20, 1), 100);
    const safePage = Math.max(Number(filters.page) || 1, 1);
    const offset = (safePage - 1) * safeLimit;

    const params = [companyId];
    const conds = ['pc.company_id = $1'];

    if (filters.project_id) {
      params.push(filters.project_id);
      conds.push(`pc.project_id = $${params.length}`);
    }

    if (filters.customer_id) {
      params.push(filters.customer_id);
      conds.push(`pc.customer_id = $${params.length}`);
    }

    if (filters.status) {
      params.push(filters.status);
      conds.push(`pc.status = $${params.length}`);
    }

    const where = conds.join(' AND ');

    const countRes = await client.query(
      `SELECT COUNT(*)::int AS total
       FROM progress_claims pc
       WHERE ${where}`,
      params
    );
    const total = countRes.rows[0]?.total || 0;

    const listParams = [...params, safeLimit, offset];
    const { rows } = await client.query(
      `SELECT
         pc.*,
         p.project_number,
         p.name AS project_name,
         c.name AS customer_name,
         cur.code AS currency_code,
         inv.invoice_number,
         je.entry_number_display AS journal_entry_number
       FROM progress_claims pc
       JOIN projects p
         ON p.id = pc.project_id
        AND p.company_id = pc.company_id
       JOIN customers c
         ON c.id = pc.customer_id
        AND c.company_id = pc.company_id
       LEFT JOIN currencies cur
         ON cur.id = pc.currency_id
       LEFT JOIN invoices inv
         ON inv.id = pc.invoice_id
        AND inv.company_id = pc.company_id
       LEFT JOIN journal_entries je
         ON je.id = pc.journal_entry_id
        AND je.company_id = pc.company_id
       WHERE ${where}
       ORDER BY pc.claim_date DESC, pc.claim_sequence DESC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams
    );

    return {
      items: rows,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        pages: Math.ceil(total / safeLimit),
      },
    };
  }

  /**
   * جلب مستخلص محدد بالمعرّف مع بنوده وتفاصيل المشروع والعميل والفاتورة والقيد
   */
  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         pc.*,
         p.project_number,
         p.name AS project_name,
         p.cost_center_id,
         c.name AS customer_name,
         cur.code AS currency_code,
         inv.invoice_number,
         je.entry_number_display AS journal_entry_number
       FROM progress_claims pc
       JOIN projects p
         ON p.id = pc.project_id
        AND p.company_id = pc.company_id
       JOIN customers c
         ON c.id = pc.customer_id
        AND c.company_id = pc.company_id
       LEFT JOIN currencies cur
         ON cur.id = pc.currency_id
       LEFT JOIN invoices inv
         ON inv.id = pc.invoice_id
        AND inv.company_id = pc.company_id
       LEFT JOIN journal_entries je
         ON je.id = pc.journal_entry_id
        AND je.company_id = pc.company_id
       WHERE pc.id = $1 AND pc.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    const claim = rows[0] || null;
    if (!claim) return null;

    const itemsRes = await client.query(
      `SELECT
         pci.*,
         boq.item_code AS boq_item_code,
         boq.contract_quantity AS boq_contract_quantity,
         boq.unit_name AS boq_unit_name
       FROM progress_claim_items pci
       LEFT JOIN project_boq_items boq
         ON boq.id = pci.boq_item_id
        AND boq.company_id = pci.company_id
       WHERE pci.claim_id = $1 AND pci.company_id = $2
       ORDER BY pci.id ASC`,
      [id, companyId]
    );

    return {
      ...claim,
      items: itemsRes.rows,
    };
  }

  /**
   * قفل سجل مستخلص داخل معاملة
   */
  static async lockById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM progress_claims
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  /**
   * حساب التسلسل التالي للمستخلص وإجمالي قيمة المستخلصات المرحلة السابقة للمشروع
   */
  static async getNextSequenceAndPreviousAmount(companyId, projectId, client = pool) {
    const { rows } = await client.query(
      `SELECT
         COALESCE(MAX(claim_sequence), 0) + 1 AS next_seq,
         COALESCE(SUM(CASE WHEN status = 'posted' THEN gross_current_amount ELSE 0 END), 0)::numeric AS prev_amount
       FROM progress_claims
       WHERE project_id = $1 AND company_id = $2`,
      [projectId, companyId]
    );

    return {
      nextSequence: Number(rows[0]?.next_seq || 1),
      previousClaimsAmount: Number(rows[0]?.prev_amount || 0),
    };
  }

  /**
   * إنشاء مستخلص جديد مع بنوده
   */
  static async createWithItems(companyId, data = {}, items = [], client = pool) {
    const { rows } = await client.query(
      `INSERT INTO progress_claims (
         company_id, project_id, claim_number, claim_sequence, claim_type,
         claim_date, period_from, period_to, customer_id, currency_id, exchange_rate,
         gross_cumulative_amount, previous_claims_amount, gross_current_amount,
         advance_deduction, retention_amount, other_deductions,
         tax_rate, tax_amount, net_receivable_amount, status, notes, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
       RETURNING *`,
      [
        companyId,
        data.project_id,
        data.claim_number,
        data.claim_sequence,
        data.claim_type || 'interim',
        data.claim_date,
        data.period_from || null,
        data.period_to || null,
        data.customer_id,
        data.currency_id,
        data.exchange_rate ?? 1,
        data.gross_cumulative_amount ?? 0,
        data.previous_claims_amount ?? 0,
        data.gross_current_amount ?? 0,
        data.advance_deduction ?? 0,
        data.retention_amount ?? 0,
        data.other_deductions ?? 0,
        data.tax_rate ?? 0,
        data.tax_amount ?? 0,
        data.net_receivable_amount ?? 0,
        data.status || 'draft',
        data.notes || null,
        data.created_by,
      ]
    );

    const claim = rows[0];

    for (const item of items) {
      await client.query(
        `INSERT INTO progress_claim_items (
           company_id, claim_id, boq_item_id, description,
           unit_price, previous_quantity, current_quantity, completion_percent, notes
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          companyId,
          claim.id,
          item.boq_item_id || null,
          item.description,
          item.unit_price ?? 0,
          item.previous_quantity ?? 0,
          item.current_quantity ?? 0,
          item.completion_percent ?? 0,
          item.notes || null,
        ]
      );
    }

    return claim;
  }

  /**
   * اعتماد مستخلص (عادة عند الاعتماد التلقائي من محرك الموافقات)
   */
  static async markApproved(companyId, id, userId, client = pool) {
    const { rows } = await client.query(
      `UPDATE progress_claims
          SET status = 'approved',
              approved_by = $1,
              approved_at = NOW(),
              updated_at = NOW()
        WHERE id = $2 AND company_id = $3
        RETURNING *`,
      [userId, id, companyId]
    );
    return rows[0] || null;
  }

  /**
   * إلغاء مستخلص غير مرحّل
   */
  static async cancelEditable(companyId, id, client = pool) {
    const { rows } = await client.query(
      `UPDATE progress_claims
          SET status = 'cancelled',
              updated_at = NOW()
        WHERE id = $1
          AND company_id = $2
          AND status IN ('draft', 'returned_for_edit', 'rejected')
        RETURNING *`,
      [id, companyId]
    );
    return rows[0] || null;
  }
}

module.exports = ProgressClaim;