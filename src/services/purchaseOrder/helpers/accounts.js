// services/purchaseOrder/helpers/accounts.js
const ApiError = require('../../../errors/ApiError');
const CashRegister = require('../../../models/CashRegister');
const BankAccount = require('../../../models/BankAccount');
const CashRegisterShift = require('../../../models/CashRegisterShift');

const CODES = {
  cash_box: '1111',
  bank: '1112',
  inventory: '113',
  receivable: '112',
  payable: '211',
  vat_input: '114',
  vat_output: '213',
  sales_revenue: '411',
  cogs: '511',
};

async function getBuyerAccounts(client, companyId) {
  return getAccountsByCodes(client, companyId, {
    inventory: CODES.inventory,
    payable: CODES.payable,
    vat_input: CODES.vat_input,
  });
}

async function getSupplierAccounts(client, companyId) {
  return getAccountsByCodes(client, companyId, {
    receivable: CODES.receivable,
    sales_revenue: CODES.sales_revenue,
    vat_output: CODES.vat_output,
    cogs: CODES.cogs,
    inventory: CODES.inventory,
  });
}

/**
 * تحديد الصندوق النقدي أو الحساب البنكي + الوردية + فحص الرصيد السالب عند الصرف
 */
async function getCashAccount(
  client,
  companyId,
  method = 'cash',
  cashRegisterId = null,
  branchId = null,
  {
    bankAccountId = null,
    direction = 'out',
    amount = 0,
    amountBase = 0,
  } = {}
) {
  const m = String(method || 'cash').toLowerCase();
  const useBank = ['bank', 'cheque', 'card', 'wallet'].includes(m);

  if (useBank) {
    let targetBankId = bankAccountId || null;
    if (!targetBankId) {
      const defBank = await client.query(
        `SELECT id FROM bank_accounts
         WHERE company_id = $1 AND is_active = TRUE
         ORDER BY is_default DESC, created_at ASC
         LIMIT 1`,
        [companyId]
      );
      if (defBank.rowCount) targetBankId = defBank.rows[0].id;
    }

    if (targetBankId) {
      const { account: bankAcc, currentBalance } = await BankAccount.lockAndGetBalance(
        client, companyId, targetBankId
      );
      if (direction === 'out' && amount > 0 && currentBalance < amount - 0.01) {
        throw new ApiError(
          400,
          `الرصيد البنكي غير كافٍ في "${bankAcc.account_name}" (المتاح: ${currentBalance}, المطلوب: ${amount})`
        );
      }
      return {
        accountId: bankAcc.account_id,
        cashRegisterId: null,
        bankAccountId: bankAcc.id,
        shiftId: null,
        label: `${bankAcc.bank_name} - ${bankAcc.account_name}`,
      };
    }

    const r = await client.query(
      `SELECT id, name FROM chart_of_accounts
       WHERE company_id = $1 AND code = $2 AND is_active = TRUE
       LIMIT 1`,
      [companyId, CODES.bank]
    );
    if (!r.rowCount) {
      throw new ApiError(500, `Bank account ${CODES.bank} not found for company ${companyId}.`);
    }
    return {
      accountId: r.rows[0].id,
      cashRegisterId: null,
      bankAccountId: null,
      shiftId: null,
      label: r.rows[0].name || 'البنك',
    };
  }

  // مسار الصندوق النقدي
  const resolved = await CashRegister.resolveAccount(client, companyId, {
    cash_register_id: cashRegisterId,
    branch_id: branchId,
  });

  const { register, currentBalance } = await CashRegister.lockAndGetBalance(
    client, companyId, resolved.id
  );

  if (direction === 'out' && amountBase > 0 && currentBalance < amountBase - 0.01) {
    throw new ApiError(
      400,
      `رصيد الصندوق "${register.name}" غير كافٍ (المتاح: ${currentBalance}, المطلوب: ${amountBase})`
    );
  }

  const openShift = await CashRegisterShift.findOpenByRegister(client, companyId, register.id);
  if (register.require_shift && !openShift) {
    throw new ApiError(400, `يجب فتح وردية على الصندوق "${register.name}" قبل إتمام الدفع النقدي`);
  }

  return {
    accountId: register.account_id,
    cashRegisterId: register.id,
    bankAccountId: null,
    shiftId: openShift?.id || null,
    label: register.name,
  };
}

async function getAccountsByCodes(client, companyId, codes) {
  const r = await client.query(
    `SELECT code, id FROM chart_of_accounts
     WHERE company_id = $1 AND code = ANY($2::text[]) AND is_active = TRUE`,
    [companyId, Object.values(codes)]
  );

  const map = {};
  for (const row of r.rows) {
    const key = Object.keys(codes).find((k) => codes[k] === row.code);
    if (key) map[key] = row.id;
  }

  for (const [key, code] of Object.entries(codes)) {
    if (!map[key]) {
      throw new ApiError(500, `Required account ${code} (${key}) not found or inactive for company ${companyId}`);
    }
  }
  return map;
}

module.exports = { CODES, getBuyerAccounts, getSupplierAccounts, getCashAccount, getAccountsByCodes };