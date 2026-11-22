// services/treasury/bankAccountService.js
const ApiError = require('../../errors/ApiError');
const BankAccount = require('../../models/BankAccount');
const JournalEntry = require('../../models/JournalEntry');
const { assertBalanced, verifyJournalEntry } = require('../journalHelper');
const {
  withTenantTx,
  withTenantRead,
  round2,
  resolveOrEnsureAccount,
  todayDb,
} = require('./treasuryHelper');

async function resolveOrCreateBankGlAccount(client, companyId, { account_id, account_name }) {
  if (account_id) {
    const check = await client.query(
      `SELECT a.id, a.is_active, a.account_type,
              EXISTS(SELECT 1 FROM chart_of_accounts c WHERE c.parent_id = a.id) AS has_children
       FROM chart_of_accounts a
       WHERE a.id = $1 AND a.company_id = $2`,
      [account_id, companyId]
    );
    if (!check.rowCount) {
      throw new ApiError(400, 'الحساب المحاسبي المحدد غير موجود في هذه الشركة');
    }
    const acc = check.rows[0];
    if (!acc.is_active) throw new ApiError(400, 'الحساب المحاسبي المحدد غير نشط');
    if (acc.has_children) throw new ApiError(400, 'الحساب المحاسبي المحدد رئيسي ولا يقبل الترحيل');
    if (acc.account_type !== 'asset') throw new ApiError(400, 'الحساب المحاسبي للبنك يجب أن يكون من نوع أصول (asset)');
    return acc.id;
  }

  // البحث عن حساب البنك الرئيسي 1112 وإنشاء حساب فرعي تحته (111201, 111202...)
  const parentRes = await client.query(
    `SELECT id FROM chart_of_accounts WHERE company_id = $1 AND code = '1112' LIMIT 1`,
    [companyId]
  );
  if (!parentRes.rowCount) {
    throw new ApiError(400, 'حساب البنك الرئيسي (1112) غير موجود في شجرة الحسابات');
  }
  const parentId = parentRes.rows[0].id;

  const maxRes = await client.query(
    `SELECT COALESCE(MAX(CAST(code AS BIGINT)), 111200) + 1 AS next_code
     FROM chart_of_accounts
     WHERE company_id = $1 AND parent_id = $2 AND code ~ '^[0-9]+$'`,
    [companyId, parentId]
  );
  const nextCode = String(maxRes.rows[0].next_code);

  const inserted = await client.query(
    `INSERT INTO chart_of_accounts (company_id, code, name, account_type, parent_id, is_active)
     VALUES ($1, $2, $3, 'asset', $4, TRUE)
     RETURNING id`,
    [companyId, nextCode, String(account_name).trim(), parentId]
  );
  return inserted.rows[0].id;
}

const list = async (companyId, filters) => BankAccount.list(companyId, filters);

const getById = async (companyId, id) => {
  const acc = await BankAccount.findById(null, companyId, id);
  if (!acc) throw new ApiError(404, 'الحساب البنكي غير موجود');
  return acc;
};

const create = async (companyId, userId, payload) => {
  return withTenantTx(companyId, userId, async (client) => {
    const bankName = String(payload.bank_name || '').trim();
    const accountName = String(payload.account_name || '').trim();
    const accountNumber = String(payload.account_number || '').trim();
    if (!bankName || !accountName || !accountNumber) {
      throw new ApiError(400, 'اسم البنك واسم الحساب ورقم الحساب حقول مطلوبة');
    }

    let currencyId = payload.currency_id;
    if (!currencyId) {
      const compRes = await client.query(`SELECT currency_id FROM companies WHERE id = $1`, [companyId]);
      if (!compRes.rowCount) throw new ApiError(404, 'الشركة غير موجودة');
      currencyId = compRes.rows[0].currency_id;
    } else {
      const curCheck = await client.query(`SELECT id FROM currencies WHERE id = $1`, [currencyId]);
      if (!curCheck.rowCount) throw new ApiError(400, 'العملة المحددة غير موجودة');
    }

    if (payload.branch_id) {
      const br = await client.query(
        `SELECT id FROM branches WHERE id = $1 AND company_id = $2`,
        [payload.branch_id, companyId]
      );
      if (!br.rowCount) throw new ApiError(400, 'الفرع المحدد غير موجود في هذه الشركة');
    }

    const glAccountId = await resolveOrCreateBankGlAccount(client, companyId, {
      account_id: payload.account_id || null,
      account_name: `${bankName} - ${accountName}`,
    });

    if (payload.is_default === true) {
      await client.query(
        `UPDATE bank_accounts SET is_default = FALSE WHERE company_id = $1 AND is_default = TRUE`,
        [companyId]
      );
    }

    const openingBalance = round2(payload.opening_balance || 0);
    if (openingBalance < 0) {
      throw new ApiError(400, 'الرصيد الافتتاحي لا يمكن أن يكون سالباً');
    }
    const openingDate = payload.opening_balance_date || (await todayDb(client));

    let created;
    try {
      created = await BankAccount.create(client, companyId, {
        ...payload,
        bank_name: bankName,
        account_name: accountName,
        account_number: accountNumber,
        currency_id: currencyId,
        account_id: glAccountId,
        opening_balance: openingBalance,
        opening_balance_date: openingDate,
        created_by: userId,
      });
    } catch (err) {
      if (err.code === '23505') {
        throw new ApiError(409, 'رقم الحساب البنكي أو الآيبان أو الحساب المحاسبي مرتبط مسبقاً بحساب آخر');
      }
      throw err;
    }

    // تسجيل القيد الافتتاحي في دفتر الأستاذ إذا كان الرصيد الافتتاحي > 0
    if (openingBalance > 0) {
      let offsetAccountId = payload.opening_offset_account_id || null;
      if (offsetAccountId) {
        const chk = await client.query(
          `SELECT id FROM chart_of_accounts WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
          [offsetAccountId, companyId]
        );
        if (!chk.rowCount) throw new ApiError(400, 'الحساب المقابل للرصيد الافتتاحي غير موجود أو غير نشط');
      } else {
        offsetAccountId = await resolveOrEnsureAccount(client, companyId, {
          code: '3200',
          name: 'الأرباح المحتجزة / أرصدة افتتاحية',
          accountType: 'equity',
          parentCode: '3000',
        });
      }

      const lines = [
        {
          account_id: glAccountId,
          debit: openingBalance,
          credit: 0,
          description: `رصيد افتتاحي حساب بنكي: ${accountName}`,
        },
        {
          account_id: offsetAccountId,
          debit: 0,
          credit: openingBalance,
          description: `مقابل رصيد افتتاحي بنكي: ${accountName}`,
        },
      ];
      assertBalanced(lines, 'في الرصيد الافتتاحي للحساب البنكي');

      const je = await JournalEntry.create(client, companyId, {
        entry_date: openingDate,
        description: `رصيد افتتاحي - ${bankName} (${accountName})`,
        source_type: 'bank_opening',
        source_id: created.id,
        created_by: userId,
        lines,
      });
      await verifyJournalEntry(client, je.id, 'في الرصيد الافتتاحي للحساب البنكي');
      await JournalEntry.post(client, companyId, je.id, userId);

      await client.query(
        `UPDATE bank_accounts SET opening_journal_entry_id = $1 WHERE id = $2`,
        [je.id, created.id]
      );
    }

    return BankAccount.findById(client, companyId, created.id);
  });
};

const update = async (companyId, userId, id, payload) => {
  return withTenantTx(companyId, userId, async (client) => {
    const lock = await client.query(
      `SELECT * FROM bank_accounts WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    if (!lock.rowCount) throw new ApiError(404, 'الحساب البنكي غير موجود');
    const existing = lock.rows[0];

    if (payload.is_default === true) {
      await client.query(
        `UPDATE bank_accounts SET is_default = FALSE WHERE company_id = $1 AND id <> $2 AND is_default = TRUE`,
        [companyId, id]
      );
    }
    if (payload.is_active === false && existing.is_default) {
      throw new ApiError(400, 'لا يمكن إيقاف الحساب البنكي الافتراضي قبل تعيين حساب افتراضي آخر');
    }

    let updated;
    try {
      updated = await BankAccount.update(client, companyId, id, payload);
    } catch (err) {
      if (err.code === '23505') {
        throw new ApiError(409, 'بيانات الحساب البنكي تتعارض مع حساب آخر موجود');
      }
      throw err;
    }

    if (payload.account_name !== undefined || payload.bank_name !== undefined || payload.is_active !== undefined) {
      const newGlName = (payload.bank_name || payload.account_name)
        ? `${payload.bank_name || existing.bank_name} - ${payload.account_name || existing.account_name}`
        : null;
      await client.query(
        `UPDATE chart_of_accounts
         SET name = COALESCE($1, name),
             is_active = COALESCE($2, is_active)
         WHERE id = $3 AND company_id = $4`,
        [newGlName, payload.is_active !== undefined ? Boolean(payload.is_active) : null, existing.account_id, companyId]
      );
    }

    return BankAccount.findById(client, companyId, updated.id);
  });
};

const deactivate = async (companyId, userId, id) => {
  return update(companyId, userId, id, { is_active: false });
};

const getStatement = async (companyId, bankAccountId, { date_from, date_to } = {}) => {
  return withTenantRead(companyId, async (client) => {
    const account = await BankAccount.findById(client, companyId, bankAccountId);
    if (!account) throw new ApiError(404, 'الحساب البنكي غير موجود');

    let openingBalance = round2(account.opening_balance);
    if (date_from) {
      const priorRes = await client.query(
        `SELECT COALESCE(SUM(
           CASE WHEN direction = 'in' THEN amount ELSE -amount END
         ), 0)::numeric AS net_before
         FROM bank_account_transactions
         WHERE company_id = $1
           AND bank_account_id = $2
           AND status = 'posted'
           AND transaction_date < $3::date`,
        [companyId, bankAccountId, date_from]
      );
      openingBalance = round2(openingBalance + Number(priorRes.rows[0].net_before));
    }

    const params = [companyId, bankAccountId];
    const conds = ['t.company_id = $1', 't.bank_account_id = $2', "t.status = 'posted'"];
    if (date_from) {
      params.push(date_from);
      conds.push(`t.transaction_date >= $${params.length}::date`);
    }
    if (date_to) {
      params.push(date_to);
      conds.push(`t.transaction_date <= $${params.length}::date`);
    }

    const txRes = await client.query(
      `SELECT t.*, u.name AS created_by_name
       FROM bank_account_transactions t
       LEFT JOIN users u ON u.id = t.created_by
       WHERE ${conds.join(' AND ')}
       ORDER BY t.transaction_date ASC, t.created_at ASC, t.id ASC`,
      params
    );

    let running = openingBalance;
    let totalIn = 0;
    let totalOut = 0;

    const movements = txRes.rows.map((row) => {
      const amt = round2(row.amount);
      const debit = row.direction === 'in' ? amt : 0;
      const credit = row.direction === 'out' ? amt : 0;
      totalIn = round2(totalIn + debit);
      totalOut = round2(totalOut + credit);
      running = round2(running + debit - credit);
      return { ...row, debit, credit, running_balance: running };
    });

    return {
      bank_account: account,
      opening_balance: openingBalance,
      total_in: totalIn,
      total_out: totalOut,
      closing_balance: round2(openingBalance + totalIn - totalOut),
      movements,
    };
  });
};

module.exports = {
  list,
  getById,
  create,
  update,
  deactivate,
  getStatement,
};