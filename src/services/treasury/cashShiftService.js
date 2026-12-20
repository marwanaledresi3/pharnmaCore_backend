// services/treasury/cashShiftService.js
const ApiError = require('../../errors/ApiError');
const CashRegisterShift = require('../../models/CashRegisterShift');
const JournalEntry = require('../../models/JournalEntry');
const NumberingService = require('../numberingService');
const { assertBalanced, verifyJournalEntry } = require('../journalHelper');
const { resolveAccount } = require('../accountResolver');
const {
  withTenantTx,
  withTenantRead,
  round2,
  todayDb,
} = require('./treasuryHelper');
const approvalEngine = require('../approvals/approvalEngineService');

async function assertUserHasRegisterAccess(client, companyId, userId, cashRegisterId, actionCol) {
  const r = await client.query(
    `SELECT cru.*
     FROM cash_register_users cru
     WHERE cru.company_id = $1 AND cru.cash_register_id = $2 AND cru.user_id = $3`,
    [companyId, cashRegisterId, userId]
  );
  if (r.rowCount) {
    if (actionCol && !r.rows[0][actionCol]) {
      throw new ApiError(403, 'لا تملك صلاحية تنفيذ هذا الإجراء على هذا الصندوق');
    }
    return;
  }

  const regRes = await client.query(
    `SELECT responsible_user_id FROM cash_registers WHERE id = $1 AND company_id = $2`,
    [cashRegisterId, companyId]
  );
  if (regRes.rowCount && regRes.rows[0].responsible_user_id === userId) {
    return;
  }

  const roleRes = await client.query(
    `SELECT 1
     FROM user_roles ur
     JOIN roles ro ON ro.id = ur.role_id
     WHERE ur.user_id = $1 AND ro.company_id = $2 AND ro.name IN ('Owner', 'Admin', 'Manager')
     LIMIT 1`,
    [userId, companyId]
  );
  if (!roleRes.rowCount) {
    throw new ApiError(403, 'غير مصرح لك بالوصول إلى هذا الصندوق');
  }
}

const list = async (companyId, filters) =>
  withTenantRead(companyId, (client) => CashRegisterShift.list(companyId, filters, client));

const getById = async (companyId, id) =>
  withTenantRead(companyId, async (client) => {
    const shift = await CashRegisterShift.findById(client, companyId, id);
    if (!shift) throw new ApiError(404, 'الوردية غير موجودة');
    return shift;
  });

const getActiveForRegister = async (companyId, cashRegisterId) =>
  withTenantRead(companyId, (client) =>
    CashRegisterShift.findOpenByRegister(client, companyId, cashRegisterId)
  );

const listAuthorizedRegisters = async (companyId, userId) => {
  return withTenantRead(companyId, async (client) => {
    const isAdminRes = await client.query(
      `SELECT 1 FROM user_roles ur JOIN roles ro ON ro.id = ur.role_id WHERE ur.user_id = $1 AND ro.company_id = $2 AND ro.name IN ('Owner', 'Admin', 'Manager') LIMIT 1`,
      [userId, companyId]
    );

    if (isAdminRes.rowCount) {
      const r = await client.query(
        `SELECT cr.*, COALESCE(vb.current_balance, cr.opening_balance)::numeric AS current_balance
         FROM cash_registers cr
         LEFT JOIN v_cash_register_balances vb ON vb.cash_register_id = cr.id
         WHERE cr.company_id = $1 AND cr.is_active = TRUE
         ORDER BY cr.is_default DESC, cr.name ASC`,
        [companyId]
      );
      return r.rows;
    }

    const r = await client.query(
      `SELECT cr.*, COALESCE(vb.current_balance, cr.opening_balance)::numeric AS current_balance
       FROM cash_registers cr
       LEFT JOIN v_cash_register_balances vb ON vb.cash_register_id = cr.id
       WHERE cr.company_id = $1
         AND cr.is_active = TRUE
         AND (
           cr.responsible_user_id = $2
           OR EXISTS (
             SELECT 1 FROM cash_register_users cru
             WHERE cru.cash_register_id = cr.id AND cru.user_id = $2 AND cru.can_view = TRUE
           )
         )
       ORDER BY cr.is_default DESC, cr.name ASC`,
      [companyId, userId]
    );
    return r.rows;
  });
};

const assignUsers = async (companyId, userId, cashRegisterId, users) => {
  if (!Array.isArray(users) || users.length === 0) {
    throw new ApiError(400, 'يجب تحديد مستخدم واحد على الأقل');
  }

  return withTenantTx(companyId, userId, async (client) => {
    const reg = await client.query(
      `SELECT id FROM cash_registers WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [cashRegisterId, companyId]
    );
    if (!reg.rowCount) throw new ApiError(404, 'الصندوق النقدي غير موجود');

    const results = [];
    for (const item of users) {
      const uChk = await client.query(
        `SELECT id FROM users WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
        [item.user_id, companyId]
      );
      if (!uChk.rowCount) throw new ApiError(400, `المستخدم ${item.user_id} غير موجود أو غير نشط`);

      const r = await client.query(
        `INSERT INTO cash_register_users (
           company_id, cash_register_id, user_id,
           can_view, can_operate, can_open_shift, can_close_shift, can_approve_shift
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (cash_register_id, user_id)
         DO UPDATE SET
           can_view          = EXCLUDED.can_view,
           can_operate       = EXCLUDED.can_operate,
           can_open_shift    = EXCLUDED.can_open_shift,
           can_close_shift   = EXCLUDED.can_close_shift,
           can_approve_shift = EXCLUDED.can_approve_shift,
           updated_at        = NOW()
         RETURNING *`,
        [
          companyId,
          cashRegisterId,
          item.user_id,
          item.can_view ?? true,
          item.can_operate ?? true,
          item.can_open_shift ?? true,
          item.can_close_shift ?? true,
          item.can_approve_shift ?? false,
        ]
      );
      results.push(r.rows[0]);
    }
    return results;
  });
};

const openShift = async (companyId, userId, payload) => {
  return withTenantTx(companyId, userId, async (client) => {
    const { cash_register_id, notes } = payload;
    if (!cash_register_id) throw new ApiError(400, 'cash_register_id مطلوب');

    const regRes = await client.query(
      `SELECT * FROM cash_registers WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [cash_register_id, companyId]
    );
    if (!regRes.rowCount) throw new ApiError(404, 'الصندوق النقدي غير موجود');
    const reg = regRes.rows[0];
    if (!reg.is_active) throw new ApiError(400, 'الصندوق النقدي غير نشط');

    await assertUserHasRegisterAccess(client, companyId, userId, cash_register_id, 'can_open_shift');

    const existingOpen = await CashRegisterShift.findOpenByRegister(client, companyId, cash_register_id);
    if (existingOpen) {
      throw new ApiError(409, `يوجد وردية مفتوحة بالفعل لهذا الصندوق (${existingOpen.shift_number})`);
    }

    let openingBalance;
    if (payload.opening_balance !== undefined && payload.opening_balance !== null) {
      openingBalance = round2(payload.opening_balance);
      if (!Number.isFinite(openingBalance) || openingBalance < 0) {
        throw new ApiError(400, 'الرصيد الافتتاحي لا يمكن أن يكون سالباً');
      }
    } else {
      const balRes = await client.query(
        `SELECT vb.current_balance
         FROM v_cash_register_balances vb
         JOIN cash_registers cr ON cr.id = vb.cash_register_id
         WHERE vb.cash_register_id = $1 AND cr.company_id = $2`,
        [cash_register_id, companyId]
      );
      openingBalance = round2(balRes.rows[0]?.current_balance ?? reg.opening_balance ?? 0);
    }

    const shiftNumber = await NumberingService.next(client, companyId, 'cash_shift', {
      prefix: 'SHF-',
      pad: 5,
    });

    const created = await CashRegisterShift.create(client, companyId, {
      cash_register_id,
      shift_number: shiftNumber,
      opened_by: userId,
      opening_balance: openingBalance,
      notes,
    });

    return CashRegisterShift.findById(client, companyId, created.id);
  });
};

const closeShift = async (companyId, userId, shiftId, payload) => {
  let approvalOutcome = null;
  const shiftResult = await withTenantTx(companyId, userId, async (client) => {
    const lock = await client.query(
      `SELECT s.*, cr.branch_id, cr.currency_id, cr.name AS register_name
       FROM cash_register_shifts s
       JOIN cash_registers cr ON cr.id = s.cash_register_id
       WHERE s.id = $1 AND s.company_id = $2 AND cr.company_id = $2
       FOR UPDATE OF s`,
      [shiftId, companyId]
    );
    if (!lock.rowCount) throw new ApiError(404, 'الوردية غير موجودة');
    const shift = lock.rows[0];

    if (shift.status !== 'open') {
      throw new ApiError(400, `لا يمكن إغلاق وردية في حالة "${shift.status}"`);
    }

    await assertUserHasRegisterAccess(client, companyId, userId, shift.cash_register_id, 'can_close_shift');

    const actual = round2(payload.actual_closing_balance);
    if (!Number.isFinite(actual) || actual < 0) {
      throw new ApiError(400, 'الرصيد النقدي الفعلي يجب أن يكون رقماً >= 0');
    }

    const totals = await CashRegisterShift.computeShiftTotals(client, companyId, shiftId);
    const expected = round2(
      Number(shift.opening_balance) +
      totals.total_receipts +
      totals.total_transfers_in -
      totals.total_payments -
      totals.total_transfers_out
    );
    const diff = round2(actual - expected);

    await client.query(
      `UPDATE cash_register_shifts
       SET total_receipts = $1,
           total_payments = $2,
           total_transfers_in = $3,
           total_transfers_out = $4,
           expected_closing_balance = $5,
           actual_closing_balance = $6,
           closed_by = $7,
           closed_at = NOW(),
           status = 'pending_review',
           notes = COALESCE($8, notes)
       WHERE id = $9 AND company_id = $10`,
      [
        totals.total_receipts,
        totals.total_payments,
        totals.total_transfers_in,
        totals.total_transfers_out,
        expected,
        actual,
        userId,
        payload.notes || null,
        shiftId,
        companyId,
      ]
    );

    approvalOutcome = await approvalEngine.submitDocument(
      companyId,
      userId,
      {
        document_type: 'cash_shift_close',
        entity_table: 'cash_register_shifts',
        entity_id: shiftId,
        document_number: shift.shift_number,
        title: `مراجعة إغلاق وردية ${shift.shift_number} (${shift.register_name})`,
        amount: actual,
        currency_id: shift.currency_id,
        branch_id: shift.branch_id,
        difference_amount: Math.abs(diff),
        metadata: {
          cash_register_id: shift.cash_register_id,
          expected_closing_balance: expected,
          actual_closing_balance: actual,
          difference_amount: diff,
        },
      },
      client
    );

    return CashRegisterShift.findById(client, companyId, shiftId);
  });

  if (approvalOutcome) {
    await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
  }
  return shiftResult;
};

const approveClose = async (companyId, userId, shiftId, payload = {}) => {
  return withTenantTx(companyId, userId, async (client) => {
    const lock = await client.query(
      `SELECT s.*, cr.account_id AS cash_gl_account_id, cr.name AS register_name
       FROM cash_register_shifts s
       JOIN cash_registers cr ON cr.id = s.cash_register_id
       WHERE s.id = $1 AND s.company_id = $2 AND cr.company_id = $2
       FOR UPDATE OF s`,
      [shiftId, companyId]
    );
    if (!lock.rowCount) throw new ApiError(404, 'الوردية غير موجودة');
    const shift = lock.rows[0];

    if (shift.status !== 'pending_review') {
      throw new ApiError(400, 'الوردية ليست في انتظار مراجعة الإغلاق');
    }

    await assertUserHasRegisterAccess(client, companyId, userId, shift.cash_register_id, 'can_approve_shift');

    if (shift.approval_request_id) {
      const arRes = await client.query(
        `SELECT status FROM approval_requests WHERE id = $1 AND company_id = $2`,
        [shift.approval_request_id, companyId]
      );
      const arStatus = arRes.rows[0]?.status;
      if (!arStatus || arStatus !== 'approved') {
        throw new ApiError(
          400,
          `إغلاق الوردية خاضع لمحرك الموافقات وحالته الحالية "${arStatus || 'unknown'}" — يجب اعتماده أولاً من مركز الموافقات`
        );
      }
    }

    const diff = round2(
      Number(shift.actual_closing_balance) - Number(shift.expected_closing_balance)
    );
    let varianceJeId = null;

    if (Math.abs(diff) > 0.01) {
      if (!shift.cash_gl_account_id) {
        throw new ApiError(400, 'الصندوق النقدي لا يملك حساباً محاسبياً مرتبطاً لتسوية الفروق');
      }

      const entryDate = await todayDb(client);
      let lines;

      if (diff < 0) {
        const shortageAmt = round2(Math.abs(diff));
        const shortageAccountId = await resolveAccount(client, companyId, 'CASH_SHORTAGE_EXPENSE');
        lines = [
          {
            account_id: shortageAccountId,
            debit: shortageAmt,
            credit: 0,
            description: `عجز جرد وردية ${shift.shift_number} (${shift.register_name})`,
          },
          {
            account_id: shift.cash_gl_account_id,
            debit: 0,
            credit: shortageAmt,
            description: `تسوية عجز صندوق ${shift.register_name}`,
          },
        ];
      } else {
        const overageAmt = round2(diff);
        const overageAccountId = await resolveAccount(client, companyId, 'CASH_OVERAGE_INCOME');
        lines = [
          {
            account_id: shift.cash_gl_account_id,
            debit: overageAmt,
            credit: 0,
            description: `تسوية زيادة صندوق ${shift.register_name}`,
          },
          {
            account_id: overageAccountId,
            debit: 0,
            credit: overageAmt,
            description: `زيادة جرد وردية ${shift.shift_number} (${shift.register_name})`,
          },
        ];
      }

      assertBalanced(lines, 'في قيد تسوية فرق الوردية');

      const je = await JournalEntry.create(client, companyId, {
        entry_date: entryDate,
        description: `تسوية جرد وردية ${shift.shift_number} (${diff < 0 ? 'عجز' : 'زيادة'}: ${Math.abs(diff)})`,
        source_type: 'cash_shift_variance',
        source_id: shift.id,
        created_by: userId,
        lines,
      });

      await verifyJournalEntry(client, je.id, 'في قيد تسوية فرق الوردية');
      await JournalEntry.post(client, companyId, je.id, userId);
      varianceJeId = je.id;
    }

    await client.query(
      `UPDATE cash_register_shifts
       SET status = 'closed',
           reviewed_by = $1,
           reviewed_at = NOW(),
           review_notes = $2,
           variance_journal_entry_id = $3
       WHERE id = $4 AND company_id = $5`,
      [userId, payload.review_notes || null, varianceJeId, shiftId, companyId]
    );

    return CashRegisterShift.findById(client, companyId, shiftId);
  });
};

module.exports = {
  list,
  getById,
  getActiveForRegister,
  listAuthorizedRegisters,
  assignUsers,
  openShift,
  closeShift,
  approveClose,
};