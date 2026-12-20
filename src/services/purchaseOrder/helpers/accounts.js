// services/purchaseOrder/helpers/accounts.js
const ApiError = require('../../../errors/ApiError');
const CashRegister = require('../../../models/CashRegister');
const BankAccount = require('../../../models/BankAccount');
const CashRegisterShift = require('../../../models/CashRegisterShift');
const { resolveAccount, resolveAccountsByRoles } = require('../../accountResolver');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function extractAccountId(resolved) {
  if (!resolved) return null;
  return typeof resolved === 'string' ? resolved : resolved.id || null;
}

async function getBuyerAccounts(client, companyId) {
  return resolveAccountsByRoles(client, companyId, [
    'INVENTORY',
    'ACCOUNTS_PAYABLE',
    'VAT_INPUT',
  ]);
}

async function getSupplierAccounts(client, companyId) {
  return resolveAccountsByRoles(client, companyId, [
    'ACCOUNTS_RECEIVABLE',
    'SALES_REVENUE',
    'VAT_OUTPUT',
    'COGS',
    'INVENTORY',
  ]);
}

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
    requireBankAccount = false,
  } = {}
) {
  const m = String(method || 'cash').toLowerCase();
  const useBank = ['bank', 'cheque', 'card', 'wallet'].includes(m);
  const dir = String(direction || 'out').toLowerCase();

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

    if (!targetBankId && requireBankAccount) {
      throw new ApiError(
        400,
        'لا يمكن تسجيل حركة بنكية لعدم وجود حساب بنكي نشط؛ أضف حساباً بنكياً ثم أعد المحاولة'
      );
    }

    if (targetBankId) {
      const { account: bankAcc, currentBalance } = await BankAccount.lockAndGetBalance(
        client, companyId, targetBankId
      );
      if (!bankAcc || bankAcc.is_active === false) {
        throw new ApiError(400, 'الحساب البنكي المحدد غير موجود أو غير نشط');
      }
      if (!bankAcc.account_id) {
        throw new ApiError(400, `الحساب البنكي "${bankAcc.account_name}" غير مرتبط بحساب أستاذ`);
      }

      const requiredAmt = round2(Number(amount || 0));
      const balanceNum = Number(currentBalance || 0);
      if (dir === 'out' && requiredAmt > 0 && balanceNum < requiredAmt - 0.01) {
        throw new ApiError(
          400,
          `الرصيد البنكي غير كافٍ في "${bankAcc.account_name}" (المتاح: ${balanceNum}, المطلوب: ${requiredAmt})`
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

    const bankGlId = extractAccountId(await resolveAccount(client, companyId, 'BANK_DEFAULT'));
    if (!bankGlId) {
      throw new ApiError(400, 'حساب البنك الافتراضي (BANK_DEFAULT) غير مضبوط');
    }

    return {
      accountId: bankGlId,
      cashRegisterId: null,
      bankAccountId: null,
      shiftId: null,
      label: 'البنك',
    };
  }

  const resolved = await CashRegister.resolveAccount(client, companyId, {
    cash_register_id: cashRegisterId,
    branch_id: branchId,
  });

  const { register, currentBalance } = await CashRegister.lockAndGetBalance(
    client, companyId, resolved.id
  );
  if (!register || register.is_active === false) {
    throw new ApiError(400, 'الصندوق النقدي المحدد غير موجود أو غير نشط');
  }
  if (!register.account_id) {
    throw new ApiError(400, `الصندوق "${register.name}" غير مرتبط بحساب أستاذ`);
  }

  const requiredBase = round2(Number(amountBase || amount || 0));
  const balanceNum = Number(currentBalance || 0);
  if (dir === 'out' && requiredBase > 0 && balanceNum < requiredBase - 0.01) {
    throw new ApiError(
      400,
      `رصيد الصندوق "${register.name}" غير كافٍ (المتاح: ${balanceNum}, المطلوب: ${requiredBase})`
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

module.exports = {
  getBuyerAccounts,
  getSupplierAccounts,
  getCashAccount,
};