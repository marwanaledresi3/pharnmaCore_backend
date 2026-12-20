// services/treasury/bankReconciliationService.js
const ApiError = require('../../errors/ApiError');
const BankAccount = require('../../models/BankAccount');
const BankReconciliation = require('../../models/BankReconciliation');
const NumberingService = require('../numberingService');
const { withTenantTx, withTenantRead, round2 } = require('./treasuryHelper');

function parseUtcDayMs(dateVal) {
  if (dateVal instanceof Date) {
    return Date.UTC(dateVal.getUTCFullYear(), dateVal.getUTCMonth(), dateVal.getUTCDate());
  }
  const s = String(dateVal).slice(0, 10);
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, (m || 1) - 1, d || 1);
}

async function recomputeStatementLineStatus(client, companyId, statementLineId) {
  const lineRes = await client.query(
    `SELECT id, debit_amount, credit_amount, match_status
     FROM bank_statement_lines
     WHERE id = $1 AND company_id = $2
     FOR UPDATE`,
    [statementLineId, companyId]
  );
  if (!lineRes.rowCount) return;
  const line = lineRes.rows[0];
  const lineTotal = round2(Math.max(Number(line.debit_amount), Number(line.credit_amount)));

  const sumRes = await client.query(
    `SELECT COALESCE(SUM(bri.matched_amount), 0)::numeric AS total_matched
     FROM bank_reconciliation_items bri
     JOIN bank_reconciliations br ON br.id = bri.reconciliation_id
     WHERE bri.statement_line_id = $1
       AND bri.company_id = $2
       AND br.company_id = $2
       AND bri.match_status = 'matched'
       AND br.status <> 'cancelled'`,
    [statementLineId, companyId]
  );

  const matched = round2(sumRes.rows[0].total_matched);
  if (matched > lineTotal + 0.01) {
    throw new ApiError(400, `إجمالي المطابقة (${matched}) يتجاوز مبلغ سطر كشف البنك (${lineTotal})`);
  }

  let newStatus = 'unmatched';
  if (matched >= lineTotal - 0.01) newStatus = 'matched';
  else if (matched > 0) newStatus = 'partial';

  await client.query(
    `UPDATE bank_statement_lines
     SET matched_amount = $1, match_status = $2
     WHERE id = $3 AND company_id = $4`,
    [matched, newStatus, statementLineId, companyId]
  );
}

async function recomputeUnreconciledDifference(client, companyId, reconciliationId) {
  const recRes = await client.query(
    `SELECT * FROM bank_reconciliations WHERE id = $1 AND company_id = $2`,
    [reconciliationId, companyId]
  );
  if (!recRes.rowCount) return 0;
  const rec = recRes.rows[0];

  const unmatchedStmtRes = await client.query(
    `SELECT COALESCE(SUM(
       CASE
         WHEN credit_amount > 0 THEN (credit_amount - matched_amount)
         ELSE -(debit_amount - matched_amount)
       END
     ), 0)::numeric AS net_unmatched_stmt
     FROM bank_statement_lines
     WHERE company_id = $1
       AND bank_account_id = $2
       AND transaction_date BETWEEN $3::date AND $4::date
       AND match_status IN ('unmatched', 'partial')`,
    [companyId, rec.bank_account_id, rec.period_from, rec.period_to]
  );

  const unmatchedBookRes = await client.query(
    `SELECT COALESCE(SUM(
       CASE
         WHEN t.direction = 'in' THEN (t.amount - COALESCE(m.matched, 0))
         ELSE -(t.amount - COALESCE(m.matched, 0))
       END
     ), 0)::numeric AS net_unmatched_book
     FROM bank_account_transactions t
     LEFT JOIN (
       SELECT bri.bank_transaction_id, SUM(bri.matched_amount) AS matched
       FROM bank_reconciliation_items bri
       JOIN bank_reconciliations br ON br.id = bri.reconciliation_id
       WHERE bri.company_id = $1
         AND br.company_id = $1
         AND bri.match_status = 'matched'
         AND br.status <> 'cancelled'
       GROUP BY bri.bank_transaction_id
     ) m ON m.bank_transaction_id = t.id
     WHERE t.company_id = $1
       AND t.bank_account_id = $2
       AND t.status = 'posted'
       AND t.transaction_date BETWEEN $3::date AND $4::date`,
    [companyId, rec.bank_account_id, rec.period_from, rec.period_to]
  );

  const stmtUnmatched = Number(unmatchedStmtRes.rows[0].net_unmatched_stmt);
  const bookUnmatched = Number(unmatchedBookRes.rows[0].net_unmatched_book);

  const rawGap = round2(Number(rec.statement_closing_balance) - Number(rec.book_closing_balance));
  const unreconciled = round2(rawGap - (stmtUnmatched - bookUnmatched));

  await client.query(
    `UPDATE bank_reconciliations
     SET unreconciled_difference = $1
     WHERE id = $2 AND company_id = $3`,
    [unreconciled, reconciliationId, companyId]
  );
  return unreconciled;
}

const list = async (companyId, filters) =>
  withTenantRead(companyId, (client) => BankReconciliation.list(companyId, filters, client));

const getById = async (companyId, id) =>
  withTenantRead(companyId, async (client) => {
    const rec = await BankReconciliation.findById(client, companyId, id);
    if (!rec) throw new ApiError(404, 'جلسة التسوية البنكية غير موجودة');
    return rec;
  });

const create = async (companyId, userId, payload) => {
  return withTenantTx(companyId, userId, async (client) => {
    const { bank_account_id, period_from, period_to, statement_closing_balance } = payload;
    if (!bank_account_id || !period_from || !period_to || statement_closing_balance === undefined) {
      throw new ApiError(400, 'bank_account_id و period_from و period_to و statement_closing_balance مطلوبة');
    }
    if (parseUtcDayMs(period_from) > parseUtcDayMs(period_to)) {
      throw new ApiError(400, 'period_from يجب أن يكون قبل أو مساوياً لـ period_to');
    }

    const closingNum = Number(statement_closing_balance);
    if (!Number.isFinite(closingNum)) {
      throw new ApiError(400, 'statement_closing_balance غير صالح');
    }

    const ba = await BankAccount.findById(client, companyId, bank_account_id);
    if (!ba) throw new ApiError(404, 'الحساب البنكي غير موجود');

    const bookOpenRes = await client.query(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0)::numeric AS net
       FROM bank_account_transactions
       WHERE company_id = $1 AND bank_account_id = $2 AND status = 'posted' AND transaction_date < $3::date`,
      [companyId, bank_account_id, period_from]
    );
    const bookCloseRes = await client.query(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0)::numeric AS net
       FROM bank_account_transactions
       WHERE company_id = $1 AND bank_account_id = $2 AND status = 'posted' AND transaction_date <= $3::date`,
      [companyId, bank_account_id, period_to]
    );

    const bookOpening = round2(Number(ba.opening_balance) + Number(bookOpenRes.rows[0].net));
    const bookClosing = round2(Number(ba.opening_balance) + Number(bookCloseRes.rows[0].net));

    const recNumber = await NumberingService.next(client, companyId, 'bank_reconciliation', {
      prefix: 'BRC-',
      pad: 5,
    });

    const created = await BankReconciliation.create(client, companyId, {
      ...payload,
      reconciliation_number: recNumber,
      book_opening_balance: bookOpening,
      book_closing_balance: bookClosing,
      created_by: userId,
    });

    await recomputeUnreconciledDifference(client, companyId, created.id);
    return BankReconciliation.findById(client, companyId, created.id);
  });
};

const matchItems = async (companyId, userId, reconciliationId, items) => {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ApiError(400, 'يجب إرسال بند مطابقة واحد على الأقل');
  }

  return withTenantTx(companyId, userId, async (client) => {
    const lock = await client.query(
      `SELECT * FROM bank_reconciliations WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [reconciliationId, companyId]
    );
    if (!lock.rowCount) throw new ApiError(404, 'جلسة التسوية غير موجودة');
    const rec = lock.rows[0];
    if (!['draft', 'in_progress'].includes(rec.status)) {
      throw new ApiError(400, 'لا يمكن تعديل مطابقة تسوية معتمدة أو ملغاة');
    }

    for (const item of items) {
      if (!item.statement_line_id && !item.bank_transaction_id) {
        throw new ApiError(400, 'يجب تحديد statement_line_id أو bank_transaction_id');
      }

      const amt = round2(item.matched_amount);
      if (!Number.isFinite(amt) || amt <= 0) {
        throw new ApiError(400, 'matched_amount يجب أن يكون أكبر من صفر');
      }

      if (item.bank_transaction_id) {
        const txRes = await client.query(
          `SELECT id, amount, bank_account_id, status
           FROM bank_account_transactions
           WHERE id = $1 AND company_id = $2
           FOR UPDATE`,
          [item.bank_transaction_id, companyId]
        );
        if (!txRes.rowCount) throw new ApiError(404, 'الحركة البنكية غير موجودة');
        const tx = txRes.rows[0];
        if (tx.bank_account_id !== rec.bank_account_id) {
          throw new ApiError(400, 'الحركة البنكية لا تتبع نفس الحساب البنكي للتسوية');
        }
        if (tx.status !== 'posted') {
          throw new ApiError(400, 'لا يمكن مطابقة حركة بنكية غير مرحّلة');
        }

        const matchedTxRes = await client.query(
          `SELECT COALESCE(SUM(bri.matched_amount), 0)::numeric AS used
           FROM bank_reconciliation_items bri
           JOIN bank_reconciliations br ON br.id = bri.reconciliation_id
           WHERE bri.bank_transaction_id = $1
             AND bri.company_id = $2
             AND br.company_id = $2
             AND bri.match_status = 'matched'
             AND br.status <> 'cancelled'`,
          [item.bank_transaction_id, companyId]
        );
        const alreadyUsed = round2(matchedTxRes.rows[0].used);
        if (alreadyUsed + amt > Number(tx.amount) + 0.01) {
          throw new ApiError(
            400,
            `مبلغ المطابقة يتجاوز المتبقي من الحركة البنكية (${round2(tx.amount - alreadyUsed)})`
          );
        }
      }

      await BankReconciliation.addItem(client, companyId, {
        reconciliation_id: reconciliationId,
        statement_line_id: item.statement_line_id || null,
        bank_transaction_id: item.bank_transaction_id || null,
        matched_amount: amt,
        match_type: item.match_type || 'exact',
        match_status: item.match_status || 'matched',
        difference_amount: item.difference_amount || 0,
        notes: item.notes || null,
        created_by: userId,
      });

      if (item.statement_line_id) {
        await recomputeStatementLineStatus(client, companyId, item.statement_line_id);
      }
    }

    await client.query(
      `UPDATE bank_reconciliations
       SET status = 'in_progress'
       WHERE id = $1 AND company_id = $2 AND status = 'draft'`,
      [reconciliationId, companyId]
    );
    await recomputeUnreconciledDifference(client, companyId, reconciliationId);

    return BankReconciliation.findById(client, companyId, reconciliationId);
  });
};

const autoMatch = async (companyId, userId, reconciliationId) => {
  return withTenantTx(companyId, userId, async (client) => {
    const recRes = await client.query(
      `SELECT * FROM bank_reconciliations WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [reconciliationId, companyId]
    );
    if (!recRes.rowCount) throw new ApiError(404, 'جلسة التسوية غير موجودة');
    const rec = recRes.rows[0];
    if (!['draft', 'in_progress'].includes(rec.status)) {
      throw new ApiError(400, 'لا يمكن المطابقة الآلية في هذه الحالة');
    }

    const linesRes = await client.query(
      `SELECT * FROM bank_statement_lines
       WHERE company_id = $1 AND bank_account_id = $2
         AND transaction_date BETWEEN $3::date AND $4::date
         AND match_status = 'unmatched'
       ORDER BY transaction_date ASC, line_number ASC
       FOR UPDATE`,
      [companyId, rec.bank_account_id, rec.period_from, rec.period_to]
    );

    const txRes = await client.query(
      `SELECT t.*
       FROM bank_account_transactions t
       WHERE t.company_id = $1 AND t.bank_account_id = $2 AND t.status = 'posted'
         AND t.transaction_date BETWEEN ($3::date - interval '3 days') AND ($4::date + interval '3 days')
         AND NOT EXISTS (
           SELECT 1 FROM bank_reconciliation_items bri
           JOIN bank_reconciliations br ON br.id = bri.reconciliation_id
           WHERE bri.bank_transaction_id = t.id
             AND bri.company_id = $1
             AND br.company_id = $1
             AND br.status <> 'cancelled'
         )
       ORDER BY t.transaction_date ASC
       FOR UPDATE OF t`,
      [companyId, rec.bank_account_id, rec.period_from, rec.period_to]
    );

    const usedTxIds = new Set();
    let matchedCount = 0;

    for (const line of linesRes.rows) {
      const expectedDir = Number(line.credit_amount) > 0 ? 'in' : 'out';
      const lineAmt = round2(Math.max(Number(line.debit_amount), Number(line.credit_amount)));
      const lineDateMs = parseUtcDayMs(line.transaction_date);

      const candidate = txRes.rows.find((tx) => {
        if (usedTxIds.has(tx.id)) return false;
        if (tx.direction !== expectedDir) return false;
        if (Math.abs(round2(tx.amount) - lineAmt) > 0.01) return false;
        const diffDays = Math.abs(parseUtcDayMs(tx.transaction_date) - lineDateMs) / 86400000;
        return diffDays <= 3;
      });

      if (candidate) {
        usedTxIds.add(candidate.id);
        await BankReconciliation.addItem(client, companyId, {
          reconciliation_id: reconciliationId,
          statement_line_id: line.id,
          bank_transaction_id: candidate.id,
          matched_amount: lineAmt,
          match_type: 'exact',
          match_status: 'matched',
          created_by: userId,
        });
        await recomputeStatementLineStatus(client, companyId, line.id);
        matchedCount++;
      }
    }

    if (matchedCount > 0) {
      await client.query(
        `UPDATE bank_reconciliations
         SET status = 'in_progress'
         WHERE id = $1 AND company_id = $2 AND status = 'draft'`,
        [reconciliationId, companyId]
      );
    }
    await recomputeUnreconciledDifference(client, companyId, reconciliationId);

    const updated = await BankReconciliation.findById(client, companyId, reconciliationId);
    return { matched_count: matchedCount, reconciliation: updated };
  });
};

const unmatchItem = async (companyId, userId, reconciliationId, itemId) => {
  return withTenantTx(companyId, userId, async (client) => {
    const recRes = await client.query(
      `SELECT status FROM bank_reconciliations WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [reconciliationId, companyId]
    );
    if (!recRes.rowCount) throw new ApiError(404, 'جلسة التسوية غير موجودة');
    if (!['draft', 'in_progress'].includes(recRes.rows[0].status)) {
      throw new ApiError(400, 'لا يمكن فك مطابقة تسوية معتمدة أو ملغاة');
    }

    const del = await client.query(
      `DELETE FROM bank_reconciliation_items
       WHERE id = $1 AND reconciliation_id = $2 AND company_id = $3
       RETURNING statement_line_id`,
      [itemId, reconciliationId, companyId]
    );
    if (!del.rowCount) throw new ApiError(404, 'بند المطابقة غير موجود');

    if (del.rows[0].statement_line_id) {
      await recomputeStatementLineStatus(client, companyId, del.rows[0].statement_line_id);
    }
    await recomputeUnreconciledDifference(client, companyId, reconciliationId);
    return BankReconciliation.findById(client, companyId, reconciliationId);
  });
};

const approve = async (companyId, userId, reconciliationId, payload = {}, canOverride = false) => {
  return withTenantTx(companyId, userId, async (client) => {
    const lock = await client.query(
      `SELECT * FROM bank_reconciliations WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [reconciliationId, companyId]
    );
    if (!lock.rowCount) throw new ApiError(404, 'جلسة التسوية غير موجودة');
    const rec = lock.rows[0];
    if (['approved', 'cancelled'].includes(rec.status)) {
      throw new ApiError(400, `لا يمكن اعتماد تسوية في حالة "${rec.status}"`);
    }

    const unrec = await recomputeUnreconciledDifference(client, companyId, reconciliationId);
    const hasDiff = Math.abs(unrec) > 0.01;

    if (hasDiff) {
      if (!canOverride) {
        throw new ApiError(403, 'لا تملك صلاحية اعتماد تسوية بوجود فرق غير مفسر');
      }
      if (!payload.exception_reason || !String(payload.exception_reason).trim()) {
        throw new ApiError(400, `يوجد فرق غير مفسر (${unrec}) — يجب إدخال سبب الاعتماد الاستثنائي`);
      }
    }

    await client.query(
      `UPDATE bank_reconciliations
       SET status = 'approved',
           exception_reason = $1,
           exception_approved_by = $2,
           approved_by = $3,
           approved_at = NOW()
       WHERE id = $4 AND company_id = $5`,
      [
        hasDiff ? String(payload.exception_reason).trim() : null,
        hasDiff ? userId : null,
        userId,
        reconciliationId,
        companyId,
      ]
    );

    return BankReconciliation.findById(client, companyId, reconciliationId);
  });
};

module.exports = {
  list,
  getById,
  create,
  matchItems,
  autoMatch,
  unmatchItem,
  approve,
};