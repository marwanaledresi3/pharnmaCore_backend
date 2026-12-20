// models/CashRegister.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const { resolveAccount } = require('../services/accountResolver');
const { withTenantRead, paginate } = require('../services/treasury/treasuryHelper');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const VALID_TRANSFER_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'in_transit',
  'confirmed',
  'rejected',
  'cancelled',
];

function parsePositiveFinite(value, fieldName) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw new ApiError(400, `القيمة في (${fieldName}) يجب أن تكون أكبر من صفر`);
  }
  return num;
}

class CashRegister {
  static async resolveAccount(client, companyId, { cash_register_id = null, branch_id = null } = {}) {
    const exec = async (db) => {
      if (cash_register_id) {
        const r = await db.query(
          `SELECT id, account_id, currency_id, name, require_shift
           FROM cash_registers
           WHERE id = $1 AND company_id = $2 AND is_active = true`,
          [cash_register_id, companyId]
        );
        if (!r.rowCount) {
          throw new ApiError(400, 'الصندوق النقدي المحدد غير موجود أو غير نشط');
        }
        return r.rows[0];
      }

      if (branch_id) {
        const br = await db.query(
          `SELECT id, account_id, currency_id, name, require_shift
           FROM cash_registers
           WHERE company_id = $1 AND branch_id = $2 AND is_active = true
           ORDER BY is_default DESC, created_at ASC
           LIMIT 1`,
          [companyId, branch_id]
        );
        if (br.rowCount) return br.rows[0];
      }

      const def = await db.query(
        `SELECT id, account_id, currency_id, name, require_shift
         FROM cash_registers
         WHERE company_id = $1 AND is_default = true AND is_active = true
         LIMIT 1`,
        [companyId]
      );
      if (!def.rowCount) {
        throw new ApiError(400, 'لا يوجد صندوق نقدي افتراضي نشط للشركة');
      }
      return def.rows[0];
    };

    if (client) return exec(client);
    return withTenantRead(companyId, exec);
  }

  /**
   * قفل سجل الصندوق وحساب رصيده الدقيق داخل المعاملة لمنع السالب عند التزامن
   */
  static async lockAndGetBalance(client, companyId, cashRegisterId) {
    const regRes = await client.query(
      `SELECT * FROM cash_registers WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [cashRegisterId, companyId]
    );
    if (!regRes.rowCount) {
      throw new ApiError(404, 'الصندوق النقدي غير موجود');
    }
    const register = regRes.rows[0];
    if (!register.is_active) {
      throw new ApiError(400, `الصندوق "${register.name}" غير نشط`);
    }

    const balRes = await client.query(
      `SELECT COALESCE(SUM(jel.debit - jel.credit), 0)::numeric AS current_balance
       FROM journal_entry_lines jel
       JOIN journal_entries je ON je.id = jel.journal_entry_id AND je.company_id = $2
       WHERE jel.account_id = $1
         AND je.company_id = $2
         AND je.status = 'posted'`,
      [register.account_id, companyId]
    );
    const currentBalance = round2(balRes.rows[0].current_balance);
    return { register, currentBalance };
  }

  /**
   * إنشاء صندوق نقدي جديد عبر accountResolver
   */
  /**
   * إنشاء صندوق نقدي جديد عبر accountResolver أو account_id صريح
   */
  static async create(client, companyId, data) {
    const {
      name,
      code,
      account_id = null,
      branch_id,
      currency_id,
      responsible_user_id,
      opening_balance = 0,
      opening_balance_date = null,
      require_shift = true,
      require_shift_close_approval = true,
      is_default = false,
      notes,
    } = data;

    if (!name || !String(name).trim()) {
      throw new ApiError(400, 'اسم الصندوق مطلوب');
    }

    const openBal = round2(opening_balance || 0);
    if (!Number.isFinite(openBal) || openBal < 0) {
      throw new ApiError(400, 'الرصيد الافتتاحي لا يمكن أن يكون سالباً');
    }

    let targetCurrencyId = currency_id;
    if (!targetCurrencyId) {
      const compRes = await client.query(
        `SELECT currency_id FROM companies WHERE id = $1`,
        [companyId]
      );
      if (!compRes.rowCount) throw new ApiError(404, 'الشركة غير موجودة');
      targetCurrencyId = compRes.rows[0].currency_id;
    } else {
      const curCheck = await client.query(`SELECT id FROM currencies WHERE id = $1`, [targetCurrencyId]);
      if (!curCheck.rowCount) throw new ApiError(400, `Currency ${targetCurrencyId} not found`);
    }

    if (branch_id) {
      const bCheck = await client.query(
        `SELECT id FROM branches WHERE id = $1 AND company_id = $2`,
        [branch_id, companyId]
      );
      if (!bCheck.rowCount) throw new ApiError(400, 'الفرع المحدد غير موجود في هذه الشركة');
    }

    if (responsible_user_id) {
      const uCheck = await client.query(
        `SELECT id FROM users WHERE id = $1 AND company_id = $2`,
        [responsible_user_id, companyId]
      );
      if (!uCheck.rowCount) throw new ApiError(400, 'المستخدم المسؤول غير موجود في هذه الشركة');
    }

    let newAccountId = null;
    let nextAccountCode = null;

    if (account_id) {
      // ✅ عند تمرير account_id صراحةً (مثل stepCashRegister): نستخدمه مباشرةً دون إنشاء حساب فرعي جديد
      const accCheck = await client.query(
        `SELECT id, is_active, account_type
         FROM chart_of_accounts
         WHERE id = $1 AND company_id = $2`,
        [account_id, companyId]
      );
      if (!accCheck.rowCount) {
        throw new ApiError(400, 'الحساب المحاسبي المحدد للصندوق غير موجود في هذه الشركة');
      }
      if (!accCheck.rows[0].is_active) {
        throw new ApiError(400, 'الحساب المحاسبي المحدد للصندوق غير نشط');
      }
      if (accCheck.rows[0].account_type !== 'asset') {
        throw new ApiError(400, 'حساب الصندوق يجب أن يكون من نوع asset');
      }
      const hasChildren = await client.query(
        `SELECT 1 FROM chart_of_accounts
         WHERE parent_id = $1 AND company_id = $2 LIMIT 1`,
        [account_id, companyId]
      );
      if (hasChildren.rowCount) {
        throw new ApiError(400, 'الحساب المحاسبي المحدد للصندوق هو حساب أب ولا يصلح للترحيل');
      }
      newAccountId = account_id;
    } else {
      // ✅ عند إنشاء صندوق إضافي بدون account_id:
      // ننشئه كحساب شقيق تحت أب CASH_MAIN (مثل 1111) حتى لا يتحول CASH_MAIN إلى حساب أب
      const cashMainId = await resolveAccount(client, companyId, 'CASH_MAIN');
      const cashMainRes = await client.query(
        `SELECT id, code, parent_id
         FROM chart_of_accounts
         WHERE id = $1 AND company_id = $2`,
        [cashMainId, companyId]
      );
      const groupParentId = cashMainRes.rows[0].parent_id;

      const maxCodeRes = await client.query(
        `SELECT COALESCE(MAX(CAST(code AS BIGINT)), 111100) + 1 AS next_code
         FROM chart_of_accounts
         WHERE company_id = $1
           AND code ~ '^1111[0-9]{2,}$'`,
        [companyId]
      );
      nextAccountCode = String(maxCodeRes.rows[0].next_code);

      while (true) {
        const dup = await client.query(
          `SELECT 1 FROM chart_of_accounts WHERE company_id = $1 AND code = $2 LIMIT 1`,
          [companyId, nextAccountCode]
        );
        if (!dup.rowCount) break;
        nextAccountCode = String(BigInt(nextAccountCode) + 1n);
      }

      const accInsert = await client.query(
        `INSERT INTO chart_of_accounts (company_id, code, name, account_type, parent_id, is_active)
         VALUES ($1, $2, $3, 'asset', $4, true)
         RETURNING id`,
        [companyId, nextAccountCode, String(name).trim(), groupParentId]
      );
      newAccountId = accInsert.rows[0].id;
    }

    if (Boolean(is_default)) {
      await client.query(
        `UPDATE cash_registers SET is_default = false WHERE company_id = $1 AND is_default = true`,
        [companyId]
      );
    }

    const registerCode = code && String(code).trim()
      ? String(code).trim()
      : nextAccountCode
        ? `CASH-${nextAccountCode.slice(-2)}`
        : `CASH-${Date.now().toString().slice(-4)}`;

    const r = await client.query(
      `INSERT INTO cash_registers (
        company_id, branch_id, code, name, account_id, currency_id,
        responsible_user_id, opening_balance, opening_balance_date,
        require_shift, require_shift_close_approval,
        is_default, is_active, notes
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, true, $13)
      RETURNING *`,
      [
        companyId,
        branch_id || null,
        registerCode,
        String(name).trim(),
        newAccountId,
        targetCurrencyId,
        responsible_user_id || null,
        openBal,
        opening_balance_date || new Date().toISOString().slice(0, 10),
        Boolean(require_shift),
        Boolean(require_shift_close_approval),
        Boolean(is_default),
        notes || null,
      ]
    );

    const created = r.rows[0];

    if (responsible_user_id) {
      await client.query(
        `INSERT INTO cash_register_users (
           company_id, cash_register_id, user_id, can_view, can_operate, can_open_shift, can_close_shift
         )
         VALUES ($1, $2, $3, true, true, true, true)
         ON CONFLICT (cash_register_id, user_id) DO NOTHING`,
        [companyId, created.id, responsible_user_id]
      );
    }

    return created;
  }

  static async update(client, companyId, id, data) {
    const {
      name,
      code,
      branch_id,
      responsible_user_id,
      require_shift,
      require_shift_close_approval,
      is_default,
      is_active,
      notes,
    } = data;

    const lock = await client.query(
      `SELECT * FROM cash_registers WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    if (!lock.rowCount) return null;
    const existing = lock.rows[0];

    if (branch_id !== undefined && branch_id !== null) {
      const bCheck = await client.query(
        `SELECT id FROM branches WHERE id = $1 AND company_id = $2`,
        [branch_id, companyId]
      );
      if (!bCheck.rowCount) throw new ApiError(400, 'الفرع المحدد غير موجود في هذه الشركة');
    }

    if (responsible_user_id !== undefined && responsible_user_id !== null) {
      const uCheck = await client.query(
        `SELECT id FROM users WHERE id = $1 AND company_id = $2`,
        [responsible_user_id, companyId]
      );
      if (!uCheck.rowCount) throw new ApiError(400, 'المستخدم المسؤول غير موجود في هذه الشركة');
    }

    if (is_default === true) {
      await client.query(
        `UPDATE cash_registers SET is_default = false WHERE company_id = $1 AND id <> $2`,
        [companyId, id]
      );
    }

    const r = await client.query(
      `UPDATE cash_registers
       SET name = COALESCE($1, name),
           code = COALESCE($2, code),
           branch_id = $3,
           responsible_user_id = $4,
           require_shift = COALESCE($5, require_shift),
           require_shift_close_approval = COALESCE($6, require_shift_close_approval),
           is_default = COALESCE($7, is_default),
           is_active = COALESCE($8, is_active),
           notes = COALESCE($9, notes)
       WHERE id = $10 AND company_id = $11
       RETURNING *`,
      [
        name !== undefined ? String(name).trim() : null,
        code !== undefined ? String(code).trim() : null,
        branch_id !== undefined ? branch_id : existing.branch_id,
        responsible_user_id !== undefined ? responsible_user_id : existing.responsible_user_id,
        require_shift !== undefined ? Boolean(require_shift) : null,
        require_shift_close_approval !== undefined ? Boolean(require_shift_close_approval) : null,
        is_default !== undefined ? Boolean(is_default) : null,
        is_active !== undefined ? Boolean(is_active) : null,
        notes !== undefined ? notes : null,
        id,
        companyId,
      ]
    );

    if (name !== undefined || is_active !== undefined) {
      await client.query(
        `UPDATE chart_of_accounts
         SET name = COALESCE($1, name),
             is_active = COALESCE($2, is_active)
         WHERE id = $3 AND company_id = $4`,
        [
          name !== undefined ? String(name).trim() : null,
          is_active !== undefined ? Boolean(is_active) : null,
          existing.account_id,
          companyId,
        ]
      );
    }

    if (responsible_user_id) {
      await client.query(
        `INSERT INTO cash_register_users (
           company_id, cash_register_id, user_id, can_view, can_operate, can_open_shift, can_close_shift
         )
         VALUES ($1, $2, $3, true, true, true, true)
         ON CONFLICT (cash_register_id, user_id) DO NOTHING`,
        [companyId, id, responsible_user_id]
      );
    }

    return r.rows[0];
  }

  static async findById(client, companyId, id) {
    const exec = async (db) => {
      const r = await db.query(
        `SELECT cr.*,
                coa.code AS account_code,
                coa.name AS account_name,
                b.name AS branch_name,
                c.code AS currency_code,
                c.symbol AS currency_symbol,
                u.name AS responsible_user_name,
                COALESCE((
                  SELECT SUM(jel.debit - jel.credit)
                  FROM journal_entry_lines jel
                  JOIN journal_entries je ON je.id = jel.journal_entry_id AND je.company_id = cr.company_id
                  WHERE jel.account_id = cr.account_id
                    AND je.company_id = cr.company_id
                    AND je.status = 'posted'
                ), 0)::numeric AS current_balance
         FROM cash_registers cr
         JOIN chart_of_accounts coa ON coa.id = cr.account_id AND coa.company_id = cr.company_id
         JOIN currencies c ON c.id = cr.currency_id
         LEFT JOIN branches b ON b.id = cr.branch_id AND b.company_id = cr.company_id
         LEFT JOIN users u ON u.id = cr.responsible_user_id AND u.company_id = cr.company_id
         WHERE cr.id = $1 AND cr.company_id = $2`,
        [id, companyId]
      );
      return r.rows[0] || null;
    };

    if (client) return exec(client);
    return withTenantRead(companyId, exec);
  }

  static async list(companyId, filters = {}) {
    return withTenantRead(companyId, async (client) => {
      const { branch_id, is_active, search } = filters;
      const params = [companyId];
      const conds = ['cr.company_id = $1'];

      if (branch_id) {
        params.push(branch_id);
        conds.push(`cr.branch_id = $${params.length}`);
      }
      if (is_active !== undefined) {
        params.push(is_active === true || is_active === 'true');
        conds.push(`cr.is_active = $${params.length}`);
      }
      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        const p = params.length;
        conds.push(`(cr.name ILIKE $${p} OR cr.code ILIKE $${p} OR coa.code ILIKE $${p})`);
      }

      const where = conds.join(' AND ');
      const { rows } = await client.query(
        `SELECT cr.*,
                coa.code AS account_code,
                coa.name AS account_name,
                b.name AS branch_name,
                c.code AS currency_code,
                c.symbol AS currency_symbol,
                u.name AS responsible_user_name,
                COALESCE((
                  SELECT SUM(jel.debit - jel.credit)
                  FROM journal_entry_lines jel
                  JOIN journal_entries je ON je.id = jel.journal_entry_id AND je.company_id = cr.company_id
                  WHERE jel.account_id = cr.account_id
                    AND je.company_id = cr.company_id
                    AND je.status = 'posted'
                ), 0)::numeric AS current_balance
         FROM cash_registers cr
         JOIN chart_of_accounts coa ON coa.id = cr.account_id AND coa.company_id = cr.company_id
         JOIN currencies c ON c.id = cr.currency_id
         LEFT JOIN branches b ON b.id = cr.branch_id AND b.company_id = cr.company_id
         LEFT JOIN users u ON u.id = cr.responsible_user_id AND u.company_id = cr.company_id
         WHERE ${where}
         ORDER BY cr.is_default DESC, cr.created_at ASC`,
        params
      );
      return rows;
    });
  }

  static async createTransfer(client, companyId, data) {
    const {
      transfer_number,
      transfer_date,
      from_cash_register_id = null,
      to_cash_register_id = null,
      from_bank_account_id = null,
      to_bank_account_id = null,
      from_shift_id = null,
      to_shift_id = null,
      from_account_id,
      to_account_id,
      currency_id,
      to_currency_id = null,
      exchange_rate = 1,
      amount,
      to_amount = null,
      in_transit_account_id = null,
      external_reference = null,
      status = 'draft',
      notes = null,
      idempotency_key = null,
      created_by,
    } = data;

    const amountNum = round2(parsePositiveFinite(amount, 'amount'));
    const rateNum = parsePositiveFinite(exchange_rate ?? 1, 'exchange_rate');
    if (!VALID_TRANSFER_STATUSES.includes(status)) {
      throw new ApiError(400, `Invalid status: '${status}'`);
    }
    if (!currency_id) throw new ApiError(400, 'currency_id is required');
    if (!from_account_id || !to_account_id || from_account_id === to_account_id) {
      throw new ApiError(400, 'يجب تحديد حسابين مختلفين للتحويل المالي');
    }

    const r = await client.query(
      `INSERT INTO cash_transfers (
        company_id, transfer_number, transfer_date,
        from_cash_register_id, to_cash_register_id,
        from_bank_account_id, to_bank_account_id,
        from_shift_id, to_shift_id,
        from_account_id, to_account_id,
        currency_id, to_currency_id, exchange_rate,
        amount, to_amount, in_transit_account_id, external_reference,
        status, notes, idempotency_key, created_by
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
      RETURNING *`,
      [
        companyId,
        transfer_number,
        transfer_date || new Date().toISOString().slice(0, 10),
        from_cash_register_id,
        to_cash_register_id,
        from_bank_account_id,
        to_bank_account_id,
        from_shift_id,
        to_shift_id,
        from_account_id,
        to_account_id,
        currency_id,
        to_currency_id || currency_id,
        rateNum,
        amountNum,
        to_amount !== null ? round2(parsePositiveFinite(to_amount, 'to_amount')) : amountNum,
        in_transit_account_id,
        external_reference,
        status,
        notes,
        idempotency_key,
        created_by || null,
      ]
    );
    return r.rows[0];
  }

  static async findTransferById(client, companyId, id) {
    const exec = async (db) => {
      const r = await db.query(
        `SELECT ct.*,
                ct.from_cash_register_id AS from_register_id,
                ct.to_cash_register_id AS to_register_id,
                fr.name AS from_register_name,
                tr.name AS to_register_name,
                fb.bank_name || ' - ' || fb.account_name AS from_bank_name,
                tb.bank_name || ' - ' || tb.account_name AS to_bank_name,
                fa.code AS from_account_code,
                fa.name AS from_account_name,
                ta.code AS to_account_code,
                ta.name AS to_account_name,
                c.code AS currency_code,
                c.symbol AS currency_symbol,
                tc.code AS to_currency_code,
                u.name AS created_by_name,
                ua.name AS approved_by_name,
                ud.name AS dispatched_by_name,
                ur.name AS received_by_name
         FROM cash_transfers ct
         LEFT JOIN cash_registers fr ON fr.id = ct.from_cash_register_id AND fr.company_id = ct.company_id
         LEFT JOIN cash_registers tr ON tr.id = ct.to_cash_register_id AND tr.company_id = ct.company_id
         LEFT JOIN bank_accounts fb ON fb.id = ct.from_bank_account_id AND fb.company_id = ct.company_id
         LEFT JOIN bank_accounts tb ON tb.id = ct.to_bank_account_id AND tb.company_id = ct.company_id
         JOIN chart_of_accounts fa ON fa.id = ct.from_account_id AND fa.company_id = ct.company_id
         JOIN chart_of_accounts ta ON ta.id = ct.to_account_id AND ta.company_id = ct.company_id
         JOIN currencies c ON c.id = ct.currency_id
         LEFT JOIN currencies tc ON tc.id = ct.to_currency_id
         LEFT JOIN users u  ON u.id  = ct.created_by AND u.company_id = ct.company_id
         LEFT JOIN users ua ON ua.id = ct.approved_by AND ua.company_id = ct.company_id
         LEFT JOIN users ud ON ud.id = ct.dispatched_by AND ud.company_id = ct.company_id
         LEFT JOIN users ur ON ur.id = ct.received_by AND ur.company_id = ct.company_id
         WHERE ct.id = $1 AND ct.company_id = $2`,
        [id, companyId]
      );
      return r.rows[0] || null;
    };

    if (client) return exec(client);
    return withTenantRead(companyId, exec);
  }

  static async listTransfers(companyId, filters = {}) {
    return withTenantRead(companyId, async (client) => {
      const {
        cash_register_id,
        register_id,
        bank_account_id,
        status,
        date_from,
        date_to,
        search,
        page = 1,
        limit = 20,
      } = filters;

      const { page: safePage, limit: safeLimit, offset } = paginate(page, limit, 100);

      const params = [companyId];
      const conds = ['ct.company_id = $1'];
      const targetRegisterId = cash_register_id || register_id;

      if (targetRegisterId) {
        params.push(targetRegisterId);
        const p = params.length;
        conds.push(`(ct.from_cash_register_id = $${p} OR ct.to_cash_register_id = $${p})`);
      }
      if (bank_account_id) {
        params.push(bank_account_id);
        const p = params.length;
        conds.push(`(ct.from_bank_account_id = $${p} OR ct.to_bank_account_id = $${p})`);
      }
      if (status && VALID_TRANSFER_STATUSES.includes(status)) {
        params.push(status);
        conds.push(`ct.status = $${params.length}`);
      }
      if (date_from) {
        params.push(date_from);
        conds.push(`ct.transfer_date >= $${params.length}`);
      }
      if (date_to) {
        params.push(date_to);
        conds.push(`ct.transfer_date <= $${params.length}`);
      }
      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        const p = params.length;
        conds.push(`(
          ct.transfer_number ILIKE $${p}
          OR ct.external_reference ILIKE $${p}
          OR ct.notes ILIKE $${p}
          OR fr.name ILIKE $${p}
          OR tr.name ILIKE $${p}
          OR fb.account_name ILIKE $${p}
          OR tb.account_name ILIKE $${p}
        )`);
      }

      const where = conds.join(' AND ');
      params.push(safeLimit, offset);

      const { rows } = await client.query(
        `SELECT ct.*,
                ct.from_cash_register_id AS from_register_id,
                ct.to_cash_register_id   AS to_register_id,
                fr.name AS from_register_name,
                fr.code AS from_register_code,
                tr.name AS to_register_name,
                tr.code AS to_register_code,
                fb.bank_name || ' - ' || fb.account_name AS from_bank_name,
                tb.bank_name || ' - ' || tb.account_name AS to_bank_name,
                fa.code AS from_account_code,
                fa.name AS from_account_name,
                ta.code AS to_account_code,
                ta.name AS to_account_name,
                c.code  AS currency_code,
                c.symbol AS currency_symbol,
                tc.code AS to_currency_code,
                u.name  AS created_by_name
         FROM cash_transfers ct
         LEFT JOIN cash_registers fr ON fr.id = ct.from_cash_register_id AND fr.company_id = ct.company_id
         LEFT JOIN cash_registers tr ON tr.id = ct.to_cash_register_id AND tr.company_id = ct.company_id
         LEFT JOIN bank_accounts fb ON fb.id = ct.from_bank_account_id AND fb.company_id = ct.company_id
         LEFT JOIN bank_accounts tb ON tb.id = ct.to_bank_account_id AND tb.company_id = ct.company_id
         JOIN chart_of_accounts fa ON fa.id = ct.from_account_id AND fa.company_id = ct.company_id
         JOIN chart_of_accounts ta ON ta.id = ct.to_account_id AND ta.company_id = ct.company_id
         JOIN currencies c ON c.id = ct.currency_id
         LEFT JOIN currencies tc ON tc.id = ct.to_currency_id
         LEFT JOIN users u ON u.id = ct.created_by AND u.company_id = ct.company_id
         WHERE ${where}
         ORDER BY ct.transfer_date DESC, ct.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      const countRes = await client.query(
        `SELECT COUNT(*)::int AS total
         FROM cash_transfers ct
         LEFT JOIN cash_registers fr ON fr.id = ct.from_cash_register_id AND fr.company_id = ct.company_id
         LEFT JOIN cash_registers tr ON tr.id = ct.to_cash_register_id AND tr.company_id = ct.company_id
         LEFT JOIN bank_accounts fb ON fb.id = ct.from_bank_account_id AND fb.company_id = ct.company_id
         LEFT JOIN bank_accounts tb ON tb.id = ct.to_bank_account_id AND tb.company_id = ct.company_id
         WHERE ${where}`,
        params.slice(0, -2)
      );
      const total = countRes.rows[0].total;

      return {
        items: rows,
        pagination: {
          page: safePage,
          limit: safeLimit,
          total,
          pages: Math.ceil(total / safeLimit),
        },
      };
    });
  }
}

module.exports = CashRegister;
module.exports.VALID_TRANSFER_STATUSES = VALID_TRANSFER_STATUSES;