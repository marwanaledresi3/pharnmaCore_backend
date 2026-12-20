// services/journalHelper.js
const ApiError = require('../errors/ApiError');

/**
 * ═══════════════════════════════════════════════════════════════
 * JOURNAL HELPER — أدوات مساعدة لضمان سلامة القيود المحاسبية
 * ═══════════════════════════════════════════════════════════════
 *
 * المبدأ: "لا قيد بدون توازن مضمون"
 */

// ═══════════════════════════════════════════════════════════════
// Helpers أساسية
// ═══════════════════════════════════════════════════════════════

function round2(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 100) / 100;
}

/**
 * التحقق من توازن السطور (سطران على الأقل، ومجموع المدين = مجموع الدائن)
 */
function assertBalanced(lines, context = '') {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new ApiError(
      400,
      `قيد محاسبي غير صالح ${context}: يجب أن يحتوي سطرين على الأقل (المُدخل: ${lines?.length || 0})`
    );
  }

  let totalDebit = 0;
  let totalCredit = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const d = round2(line.debit);
    const c = round2(line.credit);

    if (d < 0 || c < 0) {
      throw new ApiError(400, `المدين والدائن يجب أن يكونا >= 0 (السطر ${i + 1}) ${context}`);
    }
    if (d > 0 && c > 0) {
      throw new ApiError(400, `لا يمكن أن يحتوي السطر على مدين ودائن معاً (السطر ${i + 1}) ${context}`);
    }
    if (d === 0 && c === 0) {
      throw new ApiError(400, `يجب أن يحتوي السطر على مدين أو دائن > 0 (السطر ${i + 1}) ${context}`);
    }
    if (!line.account_id) {
      throw new ApiError(400, `السطر ${i + 1} يجب أن يحتوي على account_id ${context}`);
    }

    totalDebit += d;
    totalCredit += c;
  }

  totalDebit = round2(totalDebit);
  totalCredit = round2(totalCredit);

  if (Math.abs(totalDebit - totalCredit) > 0.005) {
    throw new ApiError(
      400,
      `القيد غير متوازن ${context}: مدين=${totalDebit}، دائن=${totalCredit}`
    );
  }

  return { totalDebit, totalCredit };
}

function calculateTotals(lines) {
  let totalDebit = 0;
  let totalCredit = 0;

  for (const line of lines) {
    totalDebit += round2(line.debit);
    totalCredit += round2(line.credit);
  }

  return {
    totalDebit: round2(totalDebit),
    totalCredit: round2(totalCredit),
    linesCount: lines.length,
  };
}

// ═══════════════════════════════════════════════════════════════
// التحقق من مراكز التكلفة
// ═══════════════════════════════════════════════════════════════

async function validateCostCenters(client, companyId, lines, context = '') {
  const costCenterIds = [...new Set(
    lines
      .map((l) => l.cost_center_id)
      .filter((id) => id != null && String(id).trim() !== '')
  )];

  if (costCenterIds.length === 0) return;

  const res = await client.query(
    `SELECT id, is_active FROM cost_centers WHERE id = ANY($1::uuid[]) AND company_id = $2`,
    [costCenterIds, companyId]
  );

  const found = new Set(res.rows.map((r) => r.id));
  const missing = costCenterIds.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw new ApiError(400, `مراكز التكلفة التالية غير موجودة ${context}: ${missing.join(', ')}`);
  }

  const inactive = res.rows.filter((r) => !r.is_active).map((r) => r.id);
  if (inactive.length > 0) {
    throw new ApiError(400, `مراكز التكلفة التالية غير نشطة ${context}: ${inactive.join(', ')}`);
  }
}

// ═══════════════════════════════════════════════════════════════
// التحقق من الفترة المحاسبية (تم الإصلاح: start_date / end_date)
// ═══════════════════════════════════════════════════════════════

async function assertOpenAccountingPeriod(client, companyId, date, context = '') {
  if (!date) return;

  const res = await client.query(
    `SELECT id, name, status
     FROM accounting_periods
     WHERE company_id = $1
       AND $2::date BETWEEN start_date AND end_date
     ORDER BY start_date DESC
     LIMIT 1`,
    [companyId, date]
  );

  if (!res.rowCount) {
    throw new ApiError(
      400,
      `لا توجد فترة محاسبية للتاريخ ${date} ${context}. يرجى التحقق من إعدادات الفترات المحاسبية.`
    );
  }

  const period = res.rows[0];
  if (period.status !== 'open') {
    throw new ApiError(
      400,
      `لا يمكن ترحيل القيد ${context}: الفترة المحاسبية (${period.name || period.id}) في حالة "${period.status}"`
    );
  }
}

// ═══════════════════════════════════════════════════════════════
// التحقق من الحسابات المربوطة بأدوار محاسبية
// ═══════════════════════════════════════════════════════════════

async function requireActiveAccountsByRole(client, companyId, roleKeys, context = '') {
  if (!Array.isArray(roleKeys) || roleKeys.length === 0) {
    throw new ApiError(400, `لا توجد أدوار محاسبية مطلوبة ${context}`);
  }

  const uniqueRoles = [...new Set(roleKeys)];
  const accounts = {};

  for (const roleKey of uniqueRoles) {
    const res = await client.query(
      `SELECT public.fn_resolve_account_role($1, $2) AS account_id`,
      [companyId, roleKey]
    );

    if (!res.rowCount || !res.rows[0].account_id) {
      throw new ApiError(
        400,
        `الحساب المطلوب للدور '${roleKey}' غير مربوط أو غير صالح ${context}. يرجى إعداد ربط الحسابات.`
      );
    }

    accounts[roleKey] = res.rows[0].account_id;
  }

  return accounts;
}

// ═══════════════════════════════════════════════════════════════
// التحقق من قيد موجود (بعد الإنشاء)
// ═══════════════════════════════════════════════════════════════

async function verifyJournalEntry(client, journalEntryId, context = '') {
  if (!journalEntryId) {
    throw new ApiError(500, `لا يوجد journal_entry_id ${context}`);
  }

  const r = await client.query(
    `SELECT COALESCE(SUM(debit), 0) AS total_debit,
            COALESCE(SUM(credit), 0) AS total_credit,
            COUNT(*)::int AS lines_count
     FROM journal_entry_lines
     WHERE journal_entry_id = $1`,
    [journalEntryId]
  );

  if (!r.rowCount || r.rows[0].lines_count === 0) {
    throw new ApiError(500, `القيد فارغ ${context}`);
  }

  const { total_debit, total_credit, lines_count } = r.rows[0];

  if (lines_count < 2) {
    throw new ApiError(500, `القيد يجب أن يحتوي على سطرين على الأقل ${context}`);
  }

  if (Math.abs(Number(total_debit) - Number(total_credit)) > 0.005) {
    throw new ApiError(
      500,
      `القيد غير متوازن ${context}: مدين=${total_debit}، دائن=${total_credit}`
    );
  }

  return { totalDebit: Number(total_debit), totalCredit: Number(total_credit), linesCount: lines_count };
}

// ═══════════════════════════════════════════════════════════════
// بناء سطور القيود
// ═══════════════════════════════════════════════════════════════

function buildGoodsReceiptLines({
  accounts,
  paymentType,
  subtotal,
  taxTotal,
  total,
  reference,
  costCenterId = null,
}) {
  const lines = [];
  const ccId = costCenterId || null;

  lines.push({
    account_id: accounts.INVENTORY,
    cost_center_id: ccId,
    debit: round2(subtotal),
    credit: 0,
    description: `استلام بضاعة ${reference}`,
  });

  if (round2(taxTotal) > 0.01) {
    lines.push({
      account_id: accounts.VAT_INPUT,
      cost_center_id: ccId,
      debit: round2(taxTotal),
      credit: 0,
      description: `ضريبة استلام ${reference}`,
    });
  }

  const creditAccountId = paymentType === 'cash'
    ? accounts.CASH_MAIN
    : accounts.ACCOUNTS_PAYABLE;

  lines.push({
    account_id: creditAccountId,
    cost_center_id: ccId,
    debit: 0,
    credit: round2(total),
    description: paymentType === 'cash'
      ? `دفع نقدي استلام ${reference}`
      : `ذمم مورد استلام ${reference}`,
  });

  return lines;
}

/**
 * بناء سطور قيد إشعار (Credit/Debit Note) — تم الإصلاح بإعادة فرع إشعار مدين لعميل
 */
function buildNoteLines({
  accounts,
  noteType,
  partyType,
  total,
  reference,
  costCenterId = null,
}) {
  const isCustomer = partyType === 'customer';
  const isCredit = noteType === 'credit';
  const ccId = costCenterId || null;
  const amount = round2(total);

  // إشعار دائن لعميل (تخفيض ذمة العميل / مردود مبيعات)
  if (isCredit && isCustomer) {
    return [
      {
        account_id: accounts.SALES_REVENUE,
        cost_center_id: ccId,
        debit: amount,
        credit: 0,
        description: `إشعار دائن ${reference}`,
      },
      {
        account_id: accounts.ACCOUNTS_RECEIVABLE,
        cost_center_id: null,
        debit: 0,
        credit: amount,
        description: `إشعار دائن ${reference}`,
      },
    ];
  }

  // إشعار دائن لمورد (تخفيض ذمة المورد / خصم أو مرتجع)
  if (isCredit && !isCustomer) {
    return [
      {
        account_id: accounts.ACCOUNTS_PAYABLE,
        cost_center_id: null,
        debit: amount,
        credit: 0,
        description: `إشعار دائن ${reference}`,
      },
      {
        account_id: accounts.COGS || accounts.INVENTORY_VARIANCE || accounts.OTHER_EXPENSE,
        cost_center_id: ccId,
        debit: 0,
        credit: amount,
        description: `إشعار دائن ${reference}`,
      },
    ];
  }

  // إشعار مدين لعميل (زيادة ذمة العميل)
  if (!isCredit && isCustomer) {
    return [
      {
        account_id: accounts.ACCOUNTS_RECEIVABLE,
        cost_center_id: null,
        debit: amount,
        credit: 0,
        description: `إشعار مدين ${reference}`,
      },
      {
        account_id: accounts.OTHER_REVENUE || accounts.SALES_REVENUE,
        cost_center_id: ccId,
        debit: 0,
        credit: amount,
        description: `إشعار مدين ${reference}`,
      },
    ];
  }

  // إشعار مدين لمورد (زيادة ذمة المورد)
  return [
    {
      account_id: accounts.INVENTORY_VARIANCE || accounts.OTHER_EXPENSE,
      cost_center_id: ccId,
      debit: amount,
      credit: 0,
      description: `إشعار مدين ${reference}`,
    },
    {
      account_id: accounts.ACCOUNTS_PAYABLE,
      cost_center_id: null,
      debit: 0,
      credit: amount,
      description: `إشعار مدين ${reference}`,
    },
  ];
}

function buildPaymentLines({
  accounts,
  amount,
  direction,
  reference,
  description,
  costCenterId = null,
}) {
  const amt = round2(amount);
  const ccId = costCenterId || null;
  const { cashAccountId, partyAccountId } = accounts;

  if (direction === 'receive') {
    return [
      {
        account_id: cashAccountId,
        cost_center_id: null,
        debit: amt,
        credit: 0,
        description: description || `سند قبض ${reference}`,
      },
      {
        account_id: partyAccountId,
        cost_center_id: ccId,
        debit: 0,
        credit: amt,
        description: description || `سند قبض ${reference}`,
      },
    ];
  }

  return [
    {
      account_id: partyAccountId,
      cost_center_id: ccId,
      debit: amt,
      credit: 0,
      description: description || `سند صرف ${reference}`,
    },
    {
      account_id: cashAccountId,
      cost_center_id: null,
      debit: 0,
      credit: amt,
      description: description || `سند صرف ${reference}`,
    },
  ];
}

function buildRefundLines({
  accounts,
  amount,
  reference,
  description,
  costCenterId = null,
}) {
  const amt = round2(amount);
  const { cashAccountId, partyAccountId } = accounts;

  return [
    {
      account_id: partyAccountId,
      cost_center_id: costCenterId || null,
      debit: amt,
      credit: 0,
      description: description || `استرداد ${reference}`,
    },
    {
      account_id: cashAccountId,
      cost_center_id: null,
      debit: 0,
      credit: amt,
      description: description || `استرداد ${reference}`,
    },
  ];
}

function buildCreditApplyLines({
  accounts,
  amount,
  reference,
  costCenterId = null,
}) {
  const amt = round2(amount);
  const ccId = costCenterId || null;
  const { partyAccountId } = accounts;

  return [
    {
      account_id: partyAccountId,
      cost_center_id: ccId,
      debit: amt,
      credit: 0,
      description: `تخصيص رصيد ${reference}`,
    },
    {
      account_id: partyAccountId,
      cost_center_id: ccId,
      debit: 0,
      credit: amt,
      description: `تخصيص رصيد ${reference}`,
    },
  ];
}

/**
 * بناء سطور قيد مصروف — تم الإصلاح لدعم النقدي والآجل والجزئي (partial) والضريبة
 */
function buildExpenseLines({
  accounts,
  paymentType,
  subtotal,
  taxTotal = 0,
  total,
  paidBase = null,
  creditBase = null,
  description,
  costCenterId = null,
}) {
  const lines = [];
  const ccId = costCenterId || null;
  const subAmt = round2(subtotal);
  const taxAmt = round2(taxTotal);
  const totalAmt = round2(total ?? (subAmt + taxAmt));

  const expenseAccId = accounts.EXPENSE || accounts.expenseAccountId;
  const cashAccId = accounts.CASH_MAIN || accounts.cashAccountId;
  const payableAccId = accounts.ACCOUNTS_PAYABLE || accounts.payableAccountId;

  // 1. المصروف (مدين)
  lines.push({
    account_id: expenseAccId,
    cost_center_id: ccId,
    debit: subAmt,
    credit: 0,
    description: description || 'مصروف',
  });

  // 2. ضريبة المدخلات (مدين) - إذا وجدت
  if (taxAmt > 0.01) {
    lines.push({
      account_id: accounts.VAT_INPUT,
      cost_center_id: ccId,
      debit: taxAmt,
      credit: 0,
      description: `ضريبة ${description || ''}`.trim(),
    });
  }

  // 3. الطرف الدائن (يدعم cash / credit / partial)
  let paid = paidBase !== null ? round2(paidBase) : (paymentType === 'cash' ? totalAmt : 0);
  let credit = creditBase !== null ? round2(creditBase) : round2(totalAmt - paid);

  if (paid > 0.005) {
    lines.push({
      account_id: cashAccId,
      cost_center_id: null,
      debit: 0,
      credit: paid,
      description: `دفع نقدي ${description || ''}`.trim(),
    });
  }

  if (credit > 0.005) {
    lines.push({
      account_id: payableAccId,
      cost_center_id: null,
      debit: 0,
      credit: credit,
      description: `ذمم دائنة ${description || ''}`.trim(),
    });
  }

  return lines;
}

/**
 * بناء سطور قيد دفع مصروف — تم الإصلاح لتطابق expenseService.js (الافتراضي 'pay')
 */
function buildExpensePayLines({
  accounts,
  amount,
  amountBase,
  direction = 'pay',
  reference = '',
  description = '',
  costCenterId = null,
}) {
  const amt = round2(amount ?? amountBase);
  const cashAccountId = accounts.cashAccountId;
  const payableAccountId = accounts.expensePayableAccountId || accounts.payableAccountId;
  const desc = description || `دفع ذمة مورد — ${reference}`.trim();
  const ccId = costCenterId || null;

  if (direction === 'receive') {
    return [
      {
        account_id: cashAccountId,
        cost_center_id: null,
        debit: amt,
        credit: 0,
        description: desc,
      },
      {
        account_id: payableAccountId,
        cost_center_id: ccId,
        debit: 0,
        credit: amt,
        description: desc,
      },
    ];
  }

  return [
    {
      account_id: payableAccountId,
      cost_center_id: ccId,
      debit: amt,
      credit: 0,
      description: desc,
    },
    {
      account_id: cashAccountId,
      cost_center_id: null,
      debit: 0,
      credit: amt,
      description: desc,
    },
  ];
}

function buildPayrollLines({
  accounts,
  gross,
  net,
  employeeSocial,
  employerSocial,
  tax,
  reference,
  costCenterId = null,
}) {
  const lines = [];
  const ccId = costCenterId || null;

  lines.push({
    account_id: accounts.SALARIES_EXPENSE,
    cost_center_id: ccId,
    debit: round2(gross),
    credit: 0,
    description: `رواتب — مسير ${reference}`,
  });

  if (round2(employerSocial) > 0.01) {
    lines.push({
      account_id: accounts.SOCIAL_INSURANCE_EXPENSE,
      cost_center_id: ccId,
      debit: round2(employerSocial),
      credit: 0,
      description: `تأمينات — حصة الشركة — ${reference}`,
    });
  }

  lines.push({
    account_id: accounts.SALARIES_PAYABLE,
    cost_center_id: null,
    debit: 0,
    credit: round2(net),
    description: `صافي رواتب مستحقة — ${reference}`,
  });

  const socialTotal = round2(employeeSocial + employerSocial);
  if (socialTotal > 0.01) {
    lines.push({
      account_id: accounts.SOCIAL_INSURANCE_PAYABLE,
      cost_center_id: null,
      debit: 0,
      credit: socialTotal,
      description: `تأمينات مستحقة — ${reference}`,
    });
  }

  if (round2(tax) > 0.01) {
    lines.push({
      account_id: accounts.INCOME_TAX_PAYABLE,
      cost_center_id: null,
      debit: 0,
      credit: round2(tax),
      description: `ضريبة دخل مستحقة — ${reference}`,
    });
  }

  return lines;
}

function buildProductionConsumptionLines({
  accounts,
  items,
  reference,
}) {
  const lines = [];

  for (const item of items) {
    const cost = round2(item.line_cost);
    if (cost <= 0) continue;

    lines.push({
      account_id: accounts.WIP,
      cost_center_id: item.cost_center_id || null,
      debit: cost,
      credit: 0,
      description: `صرف خامات ${reference}: ${item.product_name}`.trim(),
    });

    lines.push({
      account_id: accounts.INVENTORY,
      cost_center_id: item.cost_center_id || null,
      debit: 0,
      credit: cost,
      description: `تخفيض مخزون ${reference}: ${item.product_name}`.trim(),
    });
  }

  return lines;
}

function buildProductionLaborOverheadLines({
  accounts,
  laborCost,
  overheadCost,
  reference,
  costCenterId = null,
}) {
  const lines = [];
  const ccId = costCenterId || null;

  if (round2(laborCost) > 0) {
    lines.push({
      account_id: accounts.WIP,
      cost_center_id: ccId,
      debit: round2(laborCost),
      credit: 0,
      description: `تكلفة عمالة — ${reference}`,
    });
    lines.push({
      account_id: accounts.LABOR_EXPENSE || accounts.SALARIES_EXPENSE,
      cost_center_id: ccId,
      debit: 0,
      credit: round2(laborCost),
      description: `استحقاق عمالة — ${reference}`,
    });
  }

  if (round2(overheadCost) > 0) {
    lines.push({
      account_id: accounts.WIP,
      cost_center_id: ccId,
      debit: round2(overheadCost),
      credit: 0,
      description: `تكاليف تصنيع — ${reference}`,
    });
    lines.push({
      account_id: accounts.OVERHEAD_EXPENSE || accounts.OTHER_EXPENSE,
      cost_center_id: ccId,
      debit: 0,
      credit: round2(overheadCost),
      description: `استحقاق تكاليف تصنيع — ${reference}`,
    });
  }

  return lines;
}

function buildProductionOutputLines({
  accounts,
  totalCost,
  outputType,
  productName,
  reference,
  costCenterId = null,
}) {
  const ccId = costCenterId || null;
  const fgOrScrapAccount = outputType === 'scrap'
    ? accounts.SCRAP
    : accounts.FINISHED_GOODS;

  return [
    {
      account_id: fgOrScrapAccount,
      cost_center_id: ccId,
      debit: round2(totalCost),
      credit: 0,
      description: `استلام إنتاج: ${productName}`,
    },
    {
      account_id: accounts.WIP,
      cost_center_id: ccId,
      debit: 0,
      credit: round2(totalCost),
      description: `تقفيل WIP لأمر ${reference}`,
    },
  ];
}

// ═══════════════════════════════════════════════════════════════
// Exports
// ═══════════════════════════════════════════════════════════════

module.exports = {
  round2,
  assertBalanced,
  calculateTotals,
  validateCostCenters,
  assertOpenAccountingPeriod,
  requireActiveAccountsByRole,
  verifyJournalEntry,
  buildGoodsReceiptLines,
  buildNoteLines,
  buildPaymentLines,
  buildRefundLines,
  buildCreditApplyLines,
  buildExpenseLines,
  buildExpensePayLines,
  buildPayrollLines,
  buildProductionConsumptionLines,
  buildProductionLaborOverheadLines,
  buildProductionOutputLines,
};