// models/Subcontractor.js
const { pool } = require('../config/pool');

const VALID_CONTRACT_STATUSES = ['draft', 'pending_approval', 'active', 'completed', 'cancelled', 'suspended'];
const VALID_BILL_STATUSES = [
  'draft',
  'submitted',
  'pending_approval',
  'returned_for_edit',
  'approved',
  'posted',
  'rejected',
  'cancelled',
];

class Subcontractor {
  static VALID_CONTRACT_STATUSES = VALID_CONTRACT_STATUSES;
  static VALID_BILL_STATUSES = VALID_BILL_STATUSES;

  // ── Subcontractors ────────────────────────────────────────────────────────

  static async listSubcontractors(companyId, filters = {}, client = pool) {
    const params = [companyId];
    const conds = ['sc.company_id = $1'];

    if (filters.is_active !== undefined) {
      params.push(filters.is_active);
      conds.push(`sc.is_active = $${params.length}`);
    }

    if (filters.search && String(filters.search).trim()) {
      params.push(`%${String(filters.search).trim()}%`);
      const p = params.length;
      conds.push(`(sc.name ILIKE $${p} OR sc.code ILIKE $${p} OR sc.specialty ILIKE $${p})`);
    }

    const { rows } = await client.query(
      `SELECT
         sc.*,
         s.name AS supplier_name
       FROM subcontractors sc
       LEFT JOIN suppliers s
         ON s.id = sc.supplier_id
        AND s.company_id = sc.company_id
       WHERE ${conds.join(' AND ')}
       ORDER BY sc.name ASC`,
      params
    );

    return rows;
  }

  static async findSubcontractorById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         sc.*,
         s.name AS supplier_name
       FROM subcontractors sc
       LEFT JOIN suppliers s
         ON s.id = sc.supplier_id
        AND s.company_id = sc.company_id
       WHERE sc.id = $1 AND sc.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async lockSubcontractorById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM subcontractors
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async createSubcontractor(companyId, data = {}, client = pool) {
    // Trigger trg_subcontractors_ensure_supplier ينشئ مورداً تلقائياً إذا لم يُمرر supplier_id
    const { rows } = await client.query(
      `INSERT INTO subcontractors (
         company_id, code, name, supplier_id, specialty,
         tax_number, phone, email, address, is_active, notes
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING *`,
      [
        companyId,
        data.code || null,
        data.name,
        data.supplier_id || null,
        data.specialty || null,
        data.tax_number || null,
        data.phone || null,
        data.email || null,
        data.address || null,
        data.is_active !== undefined ? Boolean(data.is_active) : true,
        data.notes || null,
      ]
    );
    return rows[0];
  }

  static async updateSubcontractor(companyId, id, patch = {}, client = pool) {
    const allowed = [
      'code',
      'name',
      'specialty',
      'tax_number',
      'phone',
      'email',
      'address',
      'is_active',
      'notes',
    ];
    const fields = [];
    const params = [];

    for (const k of allowed) {
      if (patch[k] !== undefined) {
        params.push(patch[k]);
        fields.push(`${k} = $${params.length}`);
      }
    }

    if (!fields.length) {
      return this.findSubcontractorById(companyId, id, client);
    }

    params.push(id, companyId);
    const { rows } = await client.query(
      `UPDATE subcontractors
          SET ${fields.join(', ')}, updated_at = NOW()
        WHERE id = $${params.length - 1} AND company_id = $${params.length}
        RETURNING *`,
      params
    );

    return rows[0] || null;
  }

  // ── Subcontractor Contracts ───────────────────────────────────────────────

  static async listContracts(companyId, filters = {}, client = pool) {
    const params = [companyId];
    const conds = ['c.company_id = $1'];

    if (filters.project_id) {
      params.push(filters.project_id);
      conds.push(`c.project_id = $${params.length}`);
    }

    if (filters.subcontractor_id) {
      params.push(filters.subcontractor_id);
      conds.push(`c.subcontractor_id = $${params.length}`);
    }

    if (filters.status) {
      params.push(filters.status);
      conds.push(`c.status = $${params.length}`);
    }

    const { rows } = await client.query(
      `SELECT
         c.*,
         p.project_number,
         p.name AS project_name,
         sc.name AS subcontractor_name,
         cur.code AS currency_code
       FROM subcontractor_contracts c
       JOIN projects p
         ON p.id = c.project_id
        AND p.company_id = c.company_id
       JOIN subcontractors sc
         ON sc.id = c.subcontractor_id
        AND sc.company_id = c.company_id
       LEFT JOIN currencies cur
         ON cur.id = c.currency_id
       WHERE ${conds.join(' AND ')}
       ORDER BY c.contract_date DESC, c.created_at DESC`,
      params
    );

    return rows;
  }

  static async findContractById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         c.*,
         p.project_number,
         p.name AS project_name,
         sc.name AS subcontractor_name,
         cur.code AS currency_code
       FROM subcontractor_contracts c
       JOIN projects p
         ON p.id = c.project_id
        AND p.company_id = c.company_id
       JOIN subcontractors sc
         ON sc.id = c.subcontractor_id
        AND sc.company_id = c.company_id
       LEFT JOIN currencies cur
         ON cur.id = c.currency_id
       WHERE c.id = $1 AND c.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async lockContractById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM subcontractor_contracts
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async createContract(companyId, data = {}, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO subcontractor_contracts (
         company_id, project_id, subcontractor_id, contract_number, title,
         contract_date, start_date, end_date, currency_id, contract_value,
         retention_percent, advance_percent, scope_of_work, status, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING *`,
      [
        companyId,
        data.project_id,
        data.subcontractor_id,
        data.contract_number,
        data.title,
        data.contract_date,
        data.start_date || null,
        data.end_date || null,
        data.currency_id,
        data.contract_value ?? 0,
        data.retention_percent ?? 10,
        data.advance_percent ?? 0,
        data.scope_of_work || null,
        data.status || 'draft',
        data.created_by,
      ]
    );
    return rows[0];
  }

  static async activateDraftContract(companyId, id, client = pool) {
    const { rows } = await client.query(
      `UPDATE subcontractor_contracts
          SET status = 'active', updated_at = NOW()
        WHERE id = $1 AND company_id = $2 AND status = 'draft'
        RETURNING *`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async markContractActive(companyId, id, client = pool) {
    const { rows } = await client.query(
      `UPDATE subcontractor_contracts
          SET status = 'active', updated_at = NOW()
        WHERE id = $1 AND company_id = $2
        RETURNING *`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  // ── Subcontractor Bills (مستخلصات مقاولي الباطن) ───────────────────────────

  static async listBills(companyId, filters = {}, client = pool) {
    const safeLimit = Math.min(Math.max(Number(filters.limit) || 20, 1), 100);
    const safePage = Math.max(Number(filters.page) || 1, 1);
    const offset = (safePage - 1) * safeLimit;

    const params = [companyId];
    const conds = ['sb.company_id = $1'];

    if (filters.project_id) {
      params.push(filters.project_id);
      conds.push(`sb.project_id = $${params.length}`);
    }

    if (filters.subcontractor_id) {
      params.push(filters.subcontractor_id);
      conds.push(`sb.subcontractor_id = $${params.length}`);
    }

    if (filters.contract_id) {
      params.push(filters.contract_id);
      conds.push(`sb.contract_id = $${params.length}`);
    }

    if (filters.status) {
      params.push(filters.status);
      conds.push(`sb.status = $${params.length}`);
    }

    const where = conds.join(' AND ');

    const countRes = await client.query(
      `SELECT COUNT(*)::int AS total
       FROM subcontractor_bills sb
       WHERE ${where}`,
      params
    );
    const total = countRes.rows[0]?.total || 0;

    const listParams = [...params, safeLimit, offset];
    const { rows } = await client.query(
      `SELECT
         sb.*,
         p.project_number,
         p.name AS project_name,
         sc.name AS subcontractor_name,
         con.contract_number,
         cur.code AS currency_code,
         inv.invoice_number,
         je.entry_number_display AS journal_entry_number
       FROM subcontractor_bills sb
       JOIN projects p
         ON p.id = sb.project_id
        AND p.company_id = sb.company_id
       JOIN subcontractors sc
         ON sc.id = sb.subcontractor_id
        AND sc.company_id = sb.company_id
       LEFT JOIN subcontractor_contracts con
         ON con.id = sb.contract_id
        AND con.company_id = sb.company_id
       LEFT JOIN currencies cur
         ON cur.id = sb.currency_id
       LEFT JOIN invoices inv
         ON inv.id = sb.invoice_id
        AND inv.company_id = sb.company_id
       LEFT JOIN journal_entries je
         ON je.id = sb.journal_entry_id
        AND je.company_id = sb.company_id
       WHERE ${where}
       ORDER BY sb.bill_date DESC, sb.created_at DESC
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

  static async findBillById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         sb.*,
         p.project_number,
         p.name AS project_name,
         sc.name AS subcontractor_name,
         con.contract_number,
         cur.code AS currency_code,
         inv.invoice_number,
         je.entry_number_display AS journal_entry_number
       FROM subcontractor_bills sb
       JOIN projects p
         ON p.id = sb.project_id
        AND p.company_id = sb.company_id
       JOIN subcontractors sc
         ON sc.id = sb.subcontractor_id
        AND sc.company_id = sb.company_id
       LEFT JOIN subcontractor_contracts con
         ON con.id = sb.contract_id
        AND con.company_id = sb.company_id
       LEFT JOIN currencies cur
         ON cur.id = sb.currency_id
       LEFT JOIN invoices inv
         ON inv.id = sb.invoice_id
        AND inv.company_id = sb.company_id
       LEFT JOIN journal_entries je
         ON je.id = sb.journal_entry_id
        AND je.company_id = sb.company_id
       WHERE sb.id = $1 AND sb.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    const bill = rows[0] || null;
    if (!bill) return null;

    const itemsRes = await client.query(
      `SELECT
         sbi.*,
         boq.item_code AS boq_item_code
       FROM subcontractor_bill_items sbi
       LEFT JOIN project_boq_items boq
         ON boq.id = sbi.boq_item_id
        AND boq.company_id = sbi.company_id
       WHERE sbi.bill_id = $1 AND sbi.company_id = $2
       ORDER BY sbi.id ASC`,
      [id, companyId]
    );

    return {
      ...bill,
      items: itemsRes.rows,
    };
  }

  static async lockBillById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM subcontractor_bills
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async getNextBillSequence(companyId, projectId, subcontractorId, client = pool) {
    const { rows } = await client.query(
      `SELECT COALESCE(MAX(bill_sequence), 0) + 1 AS next_seq
       FROM subcontractor_bills
       WHERE project_id = $1 AND subcontractor_id = $2 AND company_id = $3`,
      [projectId, subcontractorId, companyId]
    );
    return Number(rows[0]?.next_seq || 1);
  }

  static async createBillWithItems(companyId, data = {}, items = [], client = pool) {
    const { rows } = await client.query(
      `INSERT INTO subcontractor_bills (
         company_id, project_id, subcontractor_id, contract_id, bill_number, bill_sequence,
         bill_date, period_from, period_to, currency_id, exchange_rate,
         gross_current_amount, advance_deduction, retention_amount, other_deductions,
         tax_rate, tax_amount, net_payable_amount, status, notes, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
       RETURNING *`,
      [
        companyId,
        data.project_id,
        data.subcontractor_id,
        data.contract_id || null,
        data.bill_number,
        data.bill_sequence,
        data.bill_date,
        data.period_from || null,
        data.period_to || null,
        data.currency_id,
        data.exchange_rate ?? 1,
        data.gross_current_amount ?? 0,
        data.advance_deduction ?? 0,
        data.retention_amount ?? 0,
        data.other_deductions ?? 0,
        data.tax_rate ?? 0,
        data.tax_amount ?? 0,
        data.net_payable_amount ?? 0,
        data.status || 'draft',
        data.notes || null,
        data.created_by,
      ]
    );

    const bill = rows[0];

    for (const item of items) {
      await client.query(
        `INSERT INTO subcontractor_bill_items (
           company_id, bill_id, boq_item_id, description,
           unit_price, previous_quantity, current_quantity, notes
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          companyId,
          bill.id,
          item.boq_item_id || null,
          item.description,
          item.unit_price ?? 0,
          item.previous_quantity ?? 0,
          item.current_quantity ?? 0,
          item.notes || null,
        ]
      );
    }

    return bill;
  }

  static async markBillApproved(companyId, id, userId, client = pool) {
    const { rows } = await client.query(
      `UPDATE subcontractor_bills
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
}

module.exports = Subcontractor;