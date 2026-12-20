// models/JournalEntry.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const NumberingService = require('../services/numberingService');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function paginate(page, limit, def = 20, max = 100) {
  const safeLimit = Math.min(Math.max(Number(limit) || def, 1), max);
  const safePage = Math.max(Number(page) || 1, 1);
  return { page: safePage, limit: safeLimit, offset: (safePage - 1) * safeLimit };
}

// ⚠️ يجب أن يطابق CHECK constraint في journal_entries.source_type (بعد Migration 013)
const VALID_SOURCE_TYPES = [
  'sales',
  'purchase',
  'payment',
  'expense',
  'sale_return',
  'purchase_return',
  'manual',
  'adjustment',
  'sales_invoice',
  'sale_cogs',
  'purchase_payment',
  'sales_payment',
  'purchase_invoice',
  'goods_receipt',
  'credit_note',
  'debit_note',
  'payroll',
  'depreciation',
  'asset_disposal',
  'asset_purchase',
  'asset_maintenance',
  'custody',
  'custody_settlement',
  'advance',
  'advance_payment',
  // مصادر وحدة البنوك والصناديق
  'cash_transfer',
  'cash_transfer_dispatch',
  'cash_transfer_receipt',
  'bank_transaction',
  'bank_opening',
  'cash_register_opening',
  'cheque',
  'cash_shift_variance',
  'bank_reconciliation',
  // التصنيع والخدمات والمقاولات وإقفال الفترات (Migration 013)
  'manufacturing',
  'production_order',
  'material_issue',
  'production_receipt',
  'scrap',
  'service_contract',
  'work_order',
  'project_cost',
  'progress_claim',
  'subcontractor_bill',
  'period_closing',
];

class JournalEntry {
  // ═══════════════════════════════════════════════════════════════
  // مساعدات داخلية للتحقق من مراكز التكلفة والفترات المالية والمشاريع
  // ═══════════════════════════════════════════════════════════════
  static async _validateProject(client, companyId, projectId) {
    if (!projectId) return null;
    const projRes = await client.query(
      `SELECT id FROM projects WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
      [projectId, companyId]
    );
    if (!projRes.rowCount) {
      throw new ApiError(400, 'Project not found or inactive in this company');
    }
    return projectId;
  }

  static async _validateCostCenters(client, companyId, lines) {
    const ccIds = new Set();
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].cost_center_id) {
        ccIds.add(lines[i].cost_center_id);
      }
    }
    if (ccIds.size === 0) return;

    const ccRes = await client.query(
      `SELECT
         cc.id,
         cc.code,
         cc.is_active,
         cc.is_postable,
         EXISTS (
           SELECT 1 FROM cost_centers child
            WHERE child.parent_id = cc.id
              AND child.company_id = cc.company_id
              AND child.is_active = true
         ) AS has_active_children
       FROM cost_centers cc
       WHERE cc.company_id = $1 AND cc.id = ANY($2::uuid[])`,
      [companyId, Array.from(ccIds)]
    );

    if (ccRes.rowCount !== ccIds.size) {
      const found = ccRes.rows.map((r) => r.id);
      const missing = Array.from(ccIds).filter((id) => !found.includes(id));
      throw new ApiError(
        400,
        `One or more cost centers not found in this company: ${missing.join(', ')}`
      );
    }

    for (const cc of ccRes.rows) {
      if (!cc.is_active || !cc.is_postable) {
        throw new ApiError(400, `Cost center ${cc.code} is inactive or non-postable`);
      }
      if (cc.has_active_children) {
        throw new ApiError(400, `Cost center ${cc.code} is a group center (has child cost centers)`);
      }
    }
  }

  static async _assertPeriodOpenForPosting(client, companyId, entryDate) {
    if (!entryDate) return;

    const res = await client.query(
      `SELECT id, name, status
         FROM accounting_periods
        WHERE company_id = $1
          AND $2::date BETWEEN start_date AND end_date
        LIMIT 1`,
      [companyId, entryDate]
    );

    const period = res.rows[0];
    if (period && ['locked', 'closed'].includes(period.status)) {
      throw new ApiError(
        400,
        `Cannot post journal entry into ${period.status} accounting period (${period.name})`
      );
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // LIST
  // ═══════════════════════════════════════════════════════════════
  static async list(companyId, {
    status,
    source_type,
    cost_center_id,
    project_id,
    date_from,
    date_to,
    search,
    page = 1,
    limit = 20,
  } = {}) {
    const { page: pg, limit: lm, offset } = paginate(page, limit);
    const params = [companyId];
    const conds = ['je.company_id = $1'];

    if (status) {
      params.push(status);
      conds.push(`je.status = $${params.length}`);
    }
    if (source_type) {
      params.push(source_type);
      conds.push(`je.source_type = $${params.length}`);
    }
    if (cost_center_id) {
      params.push(cost_center_id);
      const p = params.length;
      conds.push(`EXISTS (
        SELECT 1 FROM journal_entry_lines jel_cc
         WHERE jel_cc.journal_entry_id = je.id
           AND jel_cc.cost_center_id = $${p}
      )`);
    }
    if (project_id) {
      params.push(project_id);
      conds.push(`je.project_id = $${params.length}`);
    }
    if (date_from) {
      params.push(date_from);
      conds.push(`je.entry_date >= $${params.length}`);
    }
    if (date_to) {
      params.push(date_to);
      conds.push(`je.entry_date <= $${params.length}`);
    }
    if (search && String(search).trim()) {
      params.push(`%${String(search).trim()}%`);
      const p = params.length;
      conds.push(`(
        je.description ILIKE $${p}
        OR je.entry_number::text ILIKE $${p}
        OR je.entry_number_display ILIKE $${p}
        OR pr.name ILIKE $${p}
        OR pr.project_number ILIKE $${p}
      )`);
    }

    const where = conds.join(' AND ');
    params.push(lm, offset);

    const rows = await pool.query(
      `SELECT
         je.id,
         je.entry_number,
         je.entry_number_display,
         je.entry_date,
         je.project_id,
         pr.name AS project_name,
         pr.project_number AS project_number,
         je.description,
         je.source_type,
         je.source_id,
         je.status,
         je.created_by,
         u.name AS created_by_name,
         je.created_at,
         je.posted_at,
         COALESCE(SUM(jel.debit), 0)::numeric AS total_debit,
         COALESCE(SUM(jel.credit), 0)::numeric AS total_credit,
         COUNT(jel.id)::int AS lines_count
       FROM journal_entries je
       LEFT JOIN journal_entry_lines jel ON jel.journal_entry_id = je.id
       LEFT JOIN projects pr ON pr.id = je.project_id AND pr.company_id = je.company_id
       LEFT JOIN users u ON u.id = je.created_by AND u.company_id = je.company_id
       WHERE ${where}
       GROUP BY je.id, pr.name, pr.project_number, u.name
       ORDER BY je.entry_date DESC, je.entry_number DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM journal_entries je
       LEFT JOIN projects pr ON pr.id = je.project_id AND pr.company_id = je.company_id
       WHERE ${where}`,
      params.slice(0, -2)
    );

    const total = countRes.rows[0].total;
    return {
      items: rows.rows,
      pagination: {
        page: pg,
        limit: lm,
        total,
        pages: Math.ceil(total / lm),
      },
    };
  }

  // ═══════════════════════════════════════════════════════════════
  // FIND BY ID
  // ✅ يدعم client (داخل transaction) + بيانات مركز التكلفة والمشروع
  // ═══════════════════════════════════════════════════════════════
  static async findById(companyId, id, client = null) {
    const executor = client || pool;

    const head = await executor.query(
      `SELECT
         je.id, je.entry_number, je.entry_date, je.project_id,
         pr.name AS project_name, pr.project_number AS project_number,
         je.description, je.entry_number_display,
         je.source_type, je.source_id, je.status,
         je.created_by, u.name AS created_by_name,
         je.created_at, je.posted_at
       FROM journal_entries je
       LEFT JOIN projects pr ON pr.id = je.project_id AND pr.company_id = je.company_id
       LEFT JOIN users u ON u.id = je.created_by AND u.company_id = je.company_id
       WHERE je.id = $1 AND je.company_id = $2`,
      [id, companyId]
    );
    const entry = head.rows[0];
    if (!entry) return null;

    const lines = await executor.query(
      `SELECT
         jel.id,
         jel.account_id,
         a.code AS account_code,
         a.name AS account_name,
         jel.cost_center_id,
         cc.code AS cost_center_code,
         cc.name AS cost_center_name,
         jel.debit,
         jel.credit,
         jel.description
       FROM journal_entry_lines jel
       JOIN journal_entries je ON je.id = jel.journal_entry_id AND je.company_id = $2
       JOIN chart_of_accounts a ON a.id = jel.account_id AND a.company_id = $2
       LEFT JOIN cost_centers cc ON cc.id = jel.cost_center_id AND cc.company_id = $2
       WHERE jel.journal_entry_id = $1
       ORDER BY jel.id ASC`,
      [id, companyId]
    );
    entry.lines = lines.rows;
    return entry;
  }

  // ═══════════════════════════════════════════════════════════════
  // NEXT NUMBER
  // ═══════════════════════════════════════════════════════════════
  static async nextNumber(client, companyId) {
    await this._syncNumberSequence(client, companyId);
    return NumberingService.next(client, companyId, 'journal_entry', {
      resetYearly: false,
    });
  }

  static async _syncNumberSequence(client, companyId) {
    // Older and SQL-generated entries may not have advanced company_sequences.
    await client.query(
      `INSERT INTO company_sequences (company_id, seq_name, next_value)
       SELECT $1, 'journal_entry', COALESCE(MAX(entry_number), 0) + 1
       FROM journal_entries
       WHERE company_id = $1
       ON CONFLICT (company_id, seq_name)
       DO UPDATE SET next_value = GREATEST(
         company_sequences.next_value,
         EXCLUDED.next_value
       )`,
      [companyId]
    );
  }

  // ═══════════════════════════════════════════════════════════════
  // CREATE
  // ═══════════════════════════════════════════════════════════════
  static async create(client, companyId, {
    entry_date,
    project_id,
    description,
    source_type,
    source_id,
    created_by,
    lines,
  }) {
    if (!Array.isArray(lines) || lines.length < 2) {
      throw new ApiError(400, 'Entry must have at least 2 lines');
    }

    const st = source_type || 'manual';
    if (!VALID_SOURCE_TYPES.includes(st)) {
      throw new ApiError(
        400,
        `Invalid source_type: '${st}'. Allowed: ${VALID_SOURCE_TYPES.join(', ')}`
      );
    }

    let totalDebit = 0;
    let totalCredit = 0;
    const accountIds = new Set();

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.account_id) {
        throw new ApiError(400, `Line ${i + 1}: account_id is required`);
      }
      accountIds.add(line.account_id);

      const d = round2(line.debit || 0);
      const c = round2(line.credit || 0);

      if (d < 0 || c < 0) {
        throw new ApiError(400, `Line ${i + 1}: debit/credit must be >= 0`);
      }
      if (d > 0 && c > 0) {
        throw new ApiError(400, `Line ${i + 1}: cannot have both debit and credit`);
      }
      if (d === 0 && c === 0) {
        throw new ApiError(400, `Line ${i + 1}: must have debit OR credit > 0`);
      }

      totalDebit = round2(totalDebit + d);
      totalCredit = round2(totalCredit + c);
    }

    if (Math.abs(totalDebit - totalCredit) > 0.005) {
      throw new ApiError(
        400,
        `Entry not balanced (debit: ${totalDebit}, credit: ${totalCredit})`
      );
    }

    const validProjectId = await this._validateProject(client, companyId, project_id || null);

    const accountsRes = await client.query(
      `SELECT
         a.id, a.code, a.is_active,
         EXISTS (
           SELECT 1 FROM chart_of_accounts c WHERE c.parent_id = a.id AND c.company_id = a.company_id
         ) AS has_children
       FROM chart_of_accounts a
       WHERE a.company_id = $1 AND a.id = ANY($2::uuid[])`,
      [companyId, Array.from(accountIds)]
    );

    if (accountsRes.rowCount !== accountIds.size) {
      const found = accountsRes.rows.map((r) => r.id);
      const missing = Array.from(accountIds).filter((id) => !found.includes(id));
      throw new ApiError(
        400,
        `One or more accounts not found in this company: ${missing.join(', ')}`
      );
    }

    for (const acc of accountsRes.rows) {
      if (!acc.is_active) {
        throw new ApiError(400, `Account ${acc.code} is inactive`);
      }
      if (acc.has_children) {
        throw new ApiError(400, `Account ${acc.code} is not postable (has children)`);
      }
    }

    await this._validateCostCenters(client, companyId, lines);

    await this._syncNumberSequence(client, companyId);

    const { value: entryNumber } = await NumberingService.nextRaw(
      client,
      companyId,
      'journal_entry',
      { prefix: 'JE-', pad: 5, resetYearly: false }
    );

    const head = await client.query(
      `INSERT INTO journal_entries
        (company_id, entry_number, entry_date, project_id, description,
        source_type, source_id, created_by, status)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'draft')
      RETURNING id, entry_number, entry_number_display,
                entry_date, project_id, description, status, created_at`,
      [
        companyId,
        entryNumber,
        entry_date,
        validProjectId,
        description || null,
        st,
        source_id || null,
        created_by,
      ]
    );
    const entry = head.rows[0];

    for (const line of lines) {
      await client.query(
        `INSERT INTO journal_entry_lines
           (journal_entry_id, account_id, cost_center_id, debit, credit, description)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          entry.id,
          line.account_id,
          line.cost_center_id || null,
          round2(line.debit || 0),
          round2(line.credit || 0),
          line.description || null,
        ]
      );
    }

    return entry;
  }

  // ═══════════════════════════════════════════════════════════════
  // UPDATE
  // ═══════════════════════════════════════════════════════════════
  static async update(client, companyId, id, { entry_date, project_id, description, lines }) {
    if (!Array.isArray(lines) || lines.length < 2) {
      throw new ApiError(400, 'Entry must have at least 2 lines');
    }

    const check = await client.query(
      `SELECT status, project_id FROM journal_entries
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    if (!check.rowCount) return { notFound: true };
    if (check.rows[0].status !== 'draft') return { notDraft: true };

    let totalDebit = 0;
    let totalCredit = 0;
    const accountIds = new Set();

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.account_id) {
        throw new ApiError(400, `Line ${i + 1}: account_id is required`);
      }
      accountIds.add(line.account_id);

      const d = round2(line.debit || 0);
      const c = round2(line.credit || 0);

      if (d < 0 || c < 0) throw new ApiError(400, `Line ${i + 1}: debit/credit must be >= 0`);
      if (d > 0 && c > 0) throw new ApiError(400, `Line ${i + 1}: cannot have both debit and credit`);
      if (d === 0 && c === 0) throw new ApiError(400, `Line ${i + 1}: must have debit OR credit > 0`);

      totalDebit = round2(totalDebit + d);
      totalCredit = round2(totalCredit + c);
    }

    if (Math.abs(totalDebit - totalCredit) > 0.005) {
      throw new ApiError(
        400,
        `Entry not balanced (debit: ${totalDebit}, credit: ${totalCredit})`
      );
    }

    const nextProjectId =
      project_id !== undefined
        ? await this._validateProject(client, companyId, project_id || null)
        : check.rows[0].project_id || null;

    const accountsRes = await client.query(
      `SELECT
         a.id, a.code, a.is_active,
         EXISTS (
           SELECT 1 FROM chart_of_accounts c WHERE c.parent_id = a.id AND c.company_id = a.company_id
         ) AS has_children
       FROM chart_of_accounts a
       WHERE a.company_id = $1 AND a.id = ANY($2::uuid[])`,
      [companyId, Array.from(accountIds)]
    );

    if (accountsRes.rowCount !== accountIds.size) {
      const found = accountsRes.rows.map((r) => r.id);
      const missing = Array.from(accountIds).filter((id) => !found.includes(id));
      throw new ApiError(
        400,
        `One or more accounts not found in this company: ${missing.join(', ')}`
      );
    }

    for (const acc of accountsRes.rows) {
      if (!acc.is_active) throw new ApiError(400, `Account ${acc.code} is inactive`);
      if (acc.has_children) throw new ApiError(400, `Account ${acc.code} is not postable (has children)`);
    }

    await this._validateCostCenters(client, companyId, lines);

    await client.query(
      `UPDATE journal_entries SET entry_date = $1, project_id = $2, description = $3
       WHERE id = $4 AND company_id = $5`,
      [entry_date, nextProjectId, description || null, id, companyId]
    );

    await client.query(
      `DELETE FROM journal_entry_lines jel
       USING journal_entries je
       WHERE jel.journal_entry_id = je.id
         AND jel.journal_entry_id = $1
         AND je.company_id = $2`,
      [id, companyId]
    );

    for (const line of lines) {
      await client.query(
        `INSERT INTO journal_entry_lines
           (journal_entry_id, account_id, cost_center_id, debit, credit, description)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          id,
          line.account_id,
          line.cost_center_id || null,
          round2(line.debit || 0),
          round2(line.credit || 0),
          line.description || null,
        ]
      );
    }

    return { ok: true };
  }

  // ═══════════════════════════════════════════════════════════════
  // POST
  // ✅ يتحقق من الفترة المالية + source_type + توازن القيد قبل الترحيل
  // ═══════════════════════════════════════════════════════════════
  static async post(client, companyId, id, userId) {
    const lock = await client.query(
      `SELECT id, status, source_type, entry_date
       FROM journal_entries
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    const entry = lock.rows[0];
    if (!entry) return null;
    if (entry.status !== 'draft') {
      throw new ApiError(400, `Cannot post entry in status: ${entry.status}`);
    }

    await this._assertPeriodOpenForPosting(client, companyId, entry.entry_date);

    if (entry.source_type && !VALID_SOURCE_TYPES.includes(entry.source_type)) {
      throw new ApiError(
        400,
        `Invalid source_type: '${entry.source_type}'. Allowed: ${VALID_SOURCE_TYPES.join(', ')}`
      );
    }

    const balance = await client.query(
      `SELECT
         COALESCE(SUM(jel.debit), 0)::numeric AS total_debit,
         COALESCE(SUM(jel.credit), 0)::numeric AS total_credit,
         COUNT(jel.id)::int AS lines_count
       FROM journal_entry_lines jel
       JOIN journal_entries je ON je.id = jel.journal_entry_id
       WHERE jel.journal_entry_id = $1 AND je.company_id = $2`,
      [id, companyId]
    );
    const b = balance.rows[0];
    if (b.lines_count < 2) {
      throw new ApiError(400, `Cannot post entry with fewer than 2 lines (got ${b.lines_count})`);
    }
    if (Math.abs(Number(b.total_debit) - Number(b.total_credit)) > 0.005) {
      throw new ApiError(
        400,
        `Cannot post unbalanced entry (debit=${b.total_debit}, credit=${b.total_credit})`
      );
    }

    const r = await client.query(
      `UPDATE journal_entries
       SET status = 'posted', posted_at = NOW()
       WHERE id = $1 AND company_id = $2 AND status = 'draft'
       RETURNING id, status, posted_at`,
      [id, companyId]
    );
    return r.rows[0] || null;
  }

  // ═══════════════════════════════════════════════════════════════
  // UNPOST
  // ✅ يتحقق أيضاً أن الفترة المالية غير مقفلة أو مغلقة
  // ═══════════════════════════════════════════════════════════════
  static async unpost(client, companyId, id) {
    const lock = await client.query(
      `SELECT id, status, entry_date
       FROM journal_entries
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    const entry = lock.rows[0];
    if (!entry || entry.status !== 'posted') return null;

    await this._assertPeriodOpenForPosting(client, companyId, entry.entry_date);

    const r = await client.query(
      `UPDATE journal_entries
       SET status = 'draft', posted_at = NULL
       WHERE id = $1 AND company_id = $2 AND status = 'posted'
       RETURNING id, status`,
      [id, companyId]
    );
    return r.rows[0] || null;
  }

  // ═══════════════════════════════════════════════════════════════
  // DELETE
  // ✅ يحذف السطور صراحةً (في حال لا يوجد CASCADE)
  // ═══════════════════════════════════════════════════════════════
  static async delete(client, companyId, id) {
    const executor = client || pool;

    const lock = await executor.query(
      `SELECT id, status FROM journal_entries
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    const entry = lock.rows[0];
    if (!entry) return null;
    if (entry.status !== 'draft') {
      throw new ApiError(400, 'Only draft entries can be deleted');
    }

    await executor.query(
      `DELETE FROM journal_entry_lines jel
       USING journal_entries je
       WHERE jel.journal_entry_id = je.id
         AND jel.journal_entry_id = $1
         AND je.company_id = $2`,
      [id, companyId]
    );

    const r = await executor.query(
      `DELETE FROM journal_entries
       WHERE id = $1 AND company_id = $2 AND status = 'draft'
       RETURNING id, entry_number`,
      [id, companyId]
    );
    return r.rows[0] || null;
  }

  // ═══════════════════════════════════════════════════════════════
  // TRIAL BALANCE (يدعم التصفية بمركز التكلفة والمشروع)
  // ═══════════════════════════════════════════════════════════════
  static async trialBalance(companyId, {
    date_from,
    date_to,
    cost_center_id,
    project_id,
    include_zero_balances = false,
  } = {}) {
    const params = [companyId];
    const jeConds = [
      'je.id = jel.journal_entry_id',
      'je.company_id = a.company_id',
      "je.status = 'posted'",
    ];
    const jelConds = ['jel.account_id = a.id'];

    if (date_from) {
      params.push(date_from);
      jeConds.push(`je.entry_date >= $${params.length}`);
    }
    if (date_to) {
      params.push(date_to);
      jeConds.push(`je.entry_date <= $${params.length}`);
    }
    if (project_id) {
      params.push(project_id);
      jeConds.push(`je.project_id = $${params.length}`);
    }
    if (cost_center_id) {
      params.push(cost_center_id);
      jelConds.push(`jel.cost_center_id = $${params.length}`);
    }

    const havingClause = include_zero_balances
      ? ''
      : `HAVING COALESCE(SUM(jel.debit), 0) <> 0 OR COALESCE(SUM(jel.credit), 0) <> 0`;

    const r = await pool.query(
      `SELECT
         a.id AS account_id,
         a.code,
         a.name,
         a.account_type,
         COALESCE(SUM(jel.debit), 0)::numeric AS total_debit,
         COALESCE(SUM(jel.credit), 0)::numeric AS total_credit,
         COALESCE(SUM(jel.debit - jel.credit), 0)::numeric AS balance
       FROM chart_of_accounts a
       LEFT JOIN journal_entry_lines jel ON ${jelConds.join(' AND ')}
       LEFT JOIN journal_entries je ON ${jeConds.join(' AND ')}
       WHERE a.company_id = $1
       GROUP BY a.id, a.code, a.name, a.account_type
       ${havingClause}
       ORDER BY a.code ASC`,
      params
    );

    const totals = r.rows.reduce(
      (acc, row) => {
        acc.total_debit += Number(row.total_debit);
        acc.total_credit += Number(row.total_credit);
        return acc;
      },
      { total_debit: 0, total_credit: 0 }
    );

    return {
      accounts: r.rows,
      totals: {
        total_debit: round2(totals.total_debit),
        total_credit: round2(totals.total_credit),
      },
      balanced: Math.abs(totals.total_debit - totals.total_credit) < 0.01,
    };
  }

  static async validateCostCenters(client, companyId, lines) {
    const ccIds = [...new Set(lines.map((l) => l.cost_center_id).filter(Boolean))];
    if (!ccIds.length) return;

    const ccRes = await client.query(
      `SELECT
         cc.id, cc.code, cc.is_active, cc.is_postable,
         EXISTS (
           SELECT 1 FROM cost_centers c
            WHERE c.parent_id = cc.id AND c.company_id = cc.company_id AND c.is_active = TRUE
         ) AS has_children
       FROM cost_centers cc
       WHERE cc.company_id = $1 AND cc.id = ANY($2::uuid[])`,
      [companyId, ccIds]
    );

    if (ccRes.rowCount !== ccIds.length) {
      throw new ApiError(400, 'أحد مراكز التكلفة المحددة غير موجود في هذه الشركة');
    }

    for (const cc of ccRes.rows) {
      if (!cc.is_active || !cc.is_postable) {
        throw new ApiError(400, `مركز التكلفة ${cc.code} غير نشط أو غير قابل للترحيل`);
      }
      if (cc.has_children) {
        throw new ApiError(400, `مركز التكلفة ${cc.code} رئيسي (لديه مراكز فرعية) ولا يمكن الترحيل عليه`);
      }
    }
  }
}

module.exports = JournalEntry;
module.exports.VALID_SOURCE_TYPES = VALID_SOURCE_TYPES;