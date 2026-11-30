// services/journalHelper.js
const ApiError = require('../errors/ApiError');

/**
 * ═══════════════════════════════════════════════════════════════
 * JOURNAL HELPER — أدوات مساعدة لضمان سلامة القيود المحاسبية
 * ═══════════════════════════════════════════════════════════════
 *
 * المبدأ: "لا قيد بدون توازن مضمون"
 *
 * الدوال:
 *   - round2(n): تقريب لخانتين عشريتين
 *   - assertBalanced(lines, context): يتحقق من توازن السطور وصحة cost_center_id إن وُجد
 *   - validateCostCenters(client, companyId, lines, context): يتحقق من وجود ونشاط مراكز التكلفة للشركة
 *   - assertOpenAccountingPeriod(client, companyId, entryDate, context): يتحقق من عدم إغلاق/قفل الفترة المحاسبية
 *   - requireActiveAccounts(client, companyId, codes, context): يجلب ويتحقق من الحسابات
 *   - verifyJournalEntry(client, journalEntryId, context): يتحقق من قيد موجود
 *   - calculateTotals(items): يحسب الإجماليات
 *   - buildGoodsReceiptLines(...)
 *   - buildNoteLines(...)
 *   - buildPaymentLines(...)
 *   - buildRefundLines(...)
 *   - buildCreditApplyLines(...)
 *   - buildExpenseLines(...)
 *   - buildExpensePayLines(...)
 *   - buildPayrollLines(...)
 *   - buildProductionConsumptionLines(...)
 *   - buildProductionLaborOverheadLines(...)
 *   - buildProductionOutputLines(...)
 * ═══════════════════════════════════════════════════════════════
 */

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// ═══════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * يتحقق من توازن السطور قبل الإنشاء
 * @param {Array} lines - [{account_id, cost_center_id, debit, credit, description}, ...]
 * @param {string} context - للرسالة (مثل "في إذن الاستلام")
 * @throws {ApiError} إذا غير متوازن أو أقل من سطرين أو بيانات السطر غير صالحة
 */
function assertBalanced(lines, context = '') {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new ApiError(
      400,
      `قيد محاسبي غير صالح ${context}: يجب أن يحتوي سطرين على الأقل (المُدخل: ${lines?.length || 0})`
    );
  }

  const sumDebit = round2(lines.reduce((s, l) => s + Number(l.debit || 0), 0));
  const sumCredit = round2(lines.reduce((s, l) => s + Number(l.credit || 0), 0));

  if (Math.abs(sumDebit - sumCredit) > 0.01) {
    throw new ApiError(
      400,
      `قيد محاسبي غير متوازن ${context}: مدين=${sumDebit.toFixed(2)}, دائن=${sumCredit.toFixed(2)}، الفرق=${(sumDebit - sumCredit).toFixed(2)}`
    );
  }

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const d = Number(l.debit || 0);
    const c = Number(l.credit || 0);

    if (!l.account_id) {
      throw new ApiError(400, `قيد ${context}: السطر ${i + 1} بدون account_id`);
    }

    if (l.cost_center_id !== undefined && l.cost_center_id !== null && l.cost_center_id !== '') {
      if (typeof l.cost_center_id !== 'string' || !UUID_REGEX.test(l.cost_center_id)) {
        throw new ApiError(400, `قيد ${context}: السطر ${i + 1} يحتوي cost_center_id غير صالح`);
      }
    }

    if (!Number.isFinite(d) || !Number.isFinite(c)) {
      throw new ApiError(400, `قيد ${context}: السطر ${i + 1} يحتوي قيمة غير رقمية`);
    }

    if (d < 0 || c < 0) {
      throw new ApiError(
        400,
        `قيد ${context}: السطر ${i + 1} يحتوي قيمة سالبة (debit=${d}, credit=${c})`
      );
    }

    if (d > 0 && c > 0) {
      throw new ApiError(
        400,
        `قيد ${context}: السطر ${i + 1} يحتوي debit و credit معاً (${d} و ${c})`
      );
    }

    if (d === 0 && c === 0) {
      throw new ApiError(
        400,
        `قيد ${context}: السطر ${i + 1} بدون debit أو credit`
      );
    }
  }
}

/**
 * يتحقق من أن جميع مراكز التكلفة المذكورة في السطور موجودة ونشطة ضمن الشركة
 */
async function validateCostCenters(client, companyId, lines, context = '') {
  if (!Array.isArray(lines) || lines.length === 0) return;

  const ccIds = [
    ...new Set(
      lines
        .map((l) => l.cost_center_id)
        .filter((id) => typeof id === 'string' && id.trim() !== '')
    ),
  ];

  if (ccIds.length === 0) return;

  for (const id of ccIds) {
    if (!UUID_REGEX.test(id)) {
      throw new ApiError(400, `قيد ${context}: cost_center_id غير صالح (${id})`);
    }
  }

  const r = await client.query(
    `SELECT id, is_active
     FROM cost_centers
     WHERE company_id = $1 AND id = ANY($2::uuid[])`,
    [companyId, ccIds]
  );

  const foundMap = new Map(r.rows.map((row) => [row.id, row]));
  for (const id of ccIds) {
    const cc = foundMap.get(id);
    if (!cc) {
      throw new ApiError(400, `قيد ${context}: مركز التكلفة (${id}) غير موجود في هذه الشركة`);
    }
    if (cc.is_active === false) {
      throw new ApiError(400, `قيد ${context}: مركز التكلفة (${id}) غير نشط`);
    }
  }
}

/**
 * يتحقق من حالة الفترة المحاسبية لتاريخ القيد قبل الترحيل
 */
async function assertOpenAccountingPeriod(client, companyId, entryDate, context = '') {
  if (!entryDate) return;

  const r = await client.query(
    `SELECT id, name, status
     FROM accounting_periods
     WHERE company_id = $1
       AND $2::date BETWEEN start_date AND end_date
     ORDER BY start_date DESC
     LIMIT 1`,
    [companyId, entryDate]
  );

  if (!r.rowCount) return;
  const period = r.rows[0];
  if (period.status && period.status !== 'open') {
    throw new ApiError(
      400,
      `لا يمكن ترحيل القيد ${context}: الفترة المحاسبية (${period.name || period.id}) في حالة "${period.status}"`
    );
  }
}

/**
 * يجلب الحسابات المطلوبة ويتحقق من وجودها ونشاطها
 */
async function requireActiveAccounts(client, companyId, codes, context = '') {
  if (!Array.isArray(codes) || codes.length === 0) {
    throw new ApiError(400, `لا توجد حسابات مطلوبة ${context}`);
  }

  const uniqueCodes = [...new Set(codes)];

  const r = await client.query(
    `SELECT code, id, is_active, name
     FROM chart_of_accounts
     WHERE company_id = $1 AND code = ANY($2::text[])`,
    [companyId, uniqueCodes]
  );

  const found = new Map();
  for (const row of r.rows) found.set(row.code, row);

  const missing = [];
  const inactive = [];

  for (const code of uniqueCodes) {
    const row = found.get(code);
    if (!row) {
      missing.push(code);
    } else if (!row.is_active) {
      inactive.push(code);
    }
  }

  if (missing.length > 0 || inactive.length > 0) {
    const parts = [];
    if (missing.length > 0) {
      parts.push(`مفقودة: ${missing.join(', ')}`);
    }
    if (inactive.length > 0) {
      parts.push(`غير نشطة: ${inactive.join(', ')}`);
    }
    throw new ApiError(
      500,
      `لا يمكن إتمام العملية ${context} — الحسابات المحاسبية التالية ${parts.join(' | ')}. ` +
      `يرجى التحقق من شجرة الحسابات (chart_of_accounts).`
    );
  }

  const accounts = {};
  for (const [code, row] of found.entries()) {
    accounts[code] = row.id;
  }
  return accounts;
}

/**
 * يتحقق من قيد موجود (بعد الإنشاء) — defensive
 */
async function verifyJournalEntry(client, journalEntryId, context = '') {
  if (!journalEntryId) {
    throw new ApiError(500, `لا يوجد journal_entry_id ${context}`);
  }

  const r = await client.query(
    `SELECT
       COALESCE(SUM(debit), 0) AS total_debit,
       COALESCE(SUM(credit), 0) AS total_credit,
       COUNT(*)::int AS lines_count
     FROM journal_entry_lines
     WHERE journal_entry_id = $1`,
    [journalEntryId]
  );

  const row = r.rows[0];
  const d = round2(row.total_debit);
  const c = round2(row.total_credit);
  const n = row.lines_count;

  if (n < 2) {
    throw new ApiError(
      500,
      `فشل إنشاء القيد ${context}: عدد السطور ${n} أقل من 2`
    );
  }

  if (Math.abs(d - c) > 0.01) {
    throw new ApiError(
      500,
      `فشل إنشاء القيد ${context}: غير متوازن (مدين=${d}, دائن=${c})`
    );
  }

  return { total_debit: d, total_credit: c, lines_count: n };
}

/**
 * يحسب الإجماليات من البنود
 */
function calculateTotals(items) {
  let subtotal = 0;
  let discountTotal = 0;
  let taxTotal = 0;

  for (const item of items) {
    const qty = Number(item.quantity) || 0;
    const price = Number(item.unit_price) || 0;
    const discRate = Number(item.discount_rate) || 0;
    const taxRate = Number(item.tax_rate) || 0;

    const lineGross = qty * price;
    const discAmt = round2((lineGross * discRate) / 100);
    const net = round2(lineGross - discAmt);
    const taxAmt = round2((net * taxRate) / 100);

    subtotal += net;
    discountTotal += discAmt;
    taxTotal += taxAmt;
  }

  subtotal = round2(subtotal);
  discountTotal = round2(discountTotal);
  taxTotal = round2(taxTotal);
  const total = round2(subtotal + taxTotal);

  return { subtotal, discount_total: discountTotal, tax_total: taxTotal, total };
}

/**
 * يبني سطور القيد لاستلام بضاعة
 */
function buildGoodsReceiptLines({
  accounts,
  subtotal,
  taxTotal,
  total,
  paymentType,
  reference,
  costCenterId = null,
}) {
  const lines = [];
  const ccId = costCenterId || null;

  lines.push({
    account_id: accounts['113'],
    cost_center_id: ccId,
    debit: subtotal,
    credit: 0,
    description: `استلام بضاعة ${reference}`,
  });

  if (taxTotal > 0.01) {
    lines.push({
      account_id: accounts['114'],
      cost_center_id: ccId,
      debit: taxTotal,
      credit: 0,
      description: `ضريبة استلام ${reference}`,
    });
  }

  const creditAccountId =
    paymentType === 'cash' ? accounts['1111'] : accounts['211'];
  lines.push({
    account_id: creditAccountId,
    cost_center_id: ccId,
    debit: 0,
    credit: total,
    description:
      paymentType === 'cash'
        ? `دفع نقدي استلام ${reference}`
        : `ذمم مورد استلام ${reference}`,
  });

  return lines;
}

/**
 * يبني سطور قيد إشعار مدين/دائن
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

  if (isCredit && isCustomer) {
    return [
      {
        account_id: accounts['411'],
        cost_center_id: ccId,
        debit: total,
        credit: 0,
        description: `إشعار دائن ${reference}`,
      },
      {
        account_id: accounts['112'],
        cost_center_id: null,
        debit: 0,
        credit: total,
        description: `إشعار دائن ${reference}`,
      },
    ];
  }

  if (isCredit && !isCustomer) {
    return [
      {
        account_id: accounts['211'],
        cost_center_id: null,
        debit: total,
        credit: 0,
        description: `إشعار دائن ${reference}`,
      },
      {
        account_id: accounts['511'],
        cost_center_id: ccId,
        debit: 0,
        credit: total,
        description: `إشعار دائن ${reference}`,
      },
    ];
  }

  if (!isCredit && isCustomer) {
    return [
      {
        account_id: accounts['112'],
        cost_center_id: null,
        debit: total,
        credit: 0,
        description: `إشعار مدين ${reference}`,
      },
      {
        account_id: accounts['411'],
        cost_center_id: ccId,
        debit: 0,
        credit: total,
        description: `إشعار مدين ${reference}`,
      },
    ];
  }

  return [
    {
      account_id: accounts['518'],
      cost_center_id: ccId,
      debit: total,
      credit: 0,
      description: `إشعار مدين ${reference}`,
    },
    {
      account_id: accounts['211'],
      cost_center_id: null,
      debit: 0,
      credit: total,
      description: `إشعار مدين ${reference}`,
    },
  ];
}

/**
 * يبني سطور قيد دفع/قبض
 */
function buildPaymentLines({
  accounts,
  amount,
  direction,
  reference,
  description,
  costCenterId = null,
}) {
  const desc = description || reference || '';
  const ccId = costCenterId || null;

  if (direction === 'receive') {
    return [
      {
        account_id: accounts.cashAccountId,
        cost_center_id: null,
        debit: amount,
        credit: 0,
        description: `قبض — ${desc}`,
      },
      {
        account_id: accounts.partyAccountId,
        cost_center_id: ccId,
        debit: 0,
        credit: amount,
        description: `قبض — ${desc}`,
      },
    ];
  }

  return [
    {
      account_id: accounts.partyAccountId,
      cost_center_id: ccId,
      debit: amount,
      credit: 0,
      description: `دفع — ${desc}`,
    },
    {
      account_id: accounts.cashAccountId,
      cost_center_id: null,
      debit: 0,
      credit: amount,
      description: `دفع — ${desc}`,
    },
  ];
}

/**
 * يبني سطور قيد استرداد لعميل
 */
function buildRefundLines({ accounts, amount, reference, costCenterId = null }) {
  return [
    {
      account_id: accounts.partyAccountId,
      cost_center_id: costCenterId || null,
      debit: amount,
      credit: 0,
      description: `استرداد — ${reference || ''}`,
    },
    {
      account_id: accounts.cashAccountId,
      cost_center_id: null,
      debit: 0,
      credit: amount,
      description: `استرداد — ${reference || ''}`,
    },
  ];
}

/**
 * يبني سطور قيد تخصيص رصيد
 */
function buildCreditApplyLines({ accounts, amount, reference, costCenterId = null }) {
  const ccId = costCenterId || null;
  return [
    {
      account_id: accounts.partyAccountId,
      cost_center_id: ccId,
      debit: amount,
      credit: 0,
      description: `تخصيص رصيد — ${reference || ''}`,
    },
    {
      account_id: accounts.partyAccountId,
      cost_center_id: ccId,
      debit: 0,
      credit: amount,
      description: `تخصيص رصيد — ${reference || ''}`,
    },
  ];
}

/**
 * يبني سطور قيد إنشاء مصروف
 */
function buildExpenseLines({
  accounts,
  amountBase,
  paidBase,
  creditBase,
  description,
  costCenterId = null,
}) {
  const lines = [
    {
      account_id: accounts.expenseAccountId,
      cost_center_id: costCenterId || null,
      debit: amountBase,
      credit: 0,
      description: description || 'مصروف',
    },
  ];

  if (paidBase > 0) {
    lines.push({
      account_id: accounts.cashAccountId,
      cost_center_id: null,
      debit: 0,
      credit: paidBase,
      description: 'دفع نقدي',
    });
  }

  if (creditBase > 0) {
    lines.push({
      account_id: accounts.payableAccountId,
      cost_center_id: null,
      debit: 0,
      credit: creditBase,
      description: `ذمة مورد — ${description || ''}`,
    });
  }

  return lines;
}

/**
 * يبني سطور قيد دفع مصروف (Dr payable / Cr cash)
 */
function buildExpensePayLines({
  accounts,
  amountBase,
  reference,
  costCenterId = null,
}) {
  return [
    {
      account_id: accounts.payableAccountId,
      cost_center_id: costCenterId || null,
      debit: amountBase,
      credit: 0,
      description: `دفع ذمة مورد — ${reference || ''}`,
    },
    {
      account_id: accounts.cashAccountId,
      cost_center_id: null,
      debit: 0,
      credit: amountBase,
      description: `صرف نقدي — ${reference || ''}`,
    },
  ];
}

/**
 * يبني سطور قيد مسير رواتب
 */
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
    account_id: accounts['512'],
    cost_center_id: ccId,
    debit: round2(gross),
    credit: 0,
    description: `رواتب — مسير ${reference}`,
  });

  if (employerSocial > 0.01) {
    lines.push({
      account_id: accounts['5240'],
      cost_center_id: ccId,
      debit: round2(employerSocial),
      credit: 0,
      description: `تأمينات — حصة الشركة — ${reference}`,
    });
  }

  lines.push({
    account_id: accounts['2130'],
    cost_center_id: null,
    debit: 0,
    credit: round2(net),
    description: `صافي رواتب مستحقة — ${reference}`,
  });

  const socialTotal = round2(employeeSocial + employerSocial);
  if (socialTotal > 0.01) {
    lines.push({
      account_id: accounts['2131'],
      cost_center_id: null,
      debit: 0,
      credit: socialTotal,
      description: `تأمينات مستحقة — ${reference}`,
    });
  }

  if (tax > 0.01) {
    lines.push({
      account_id: accounts['2132'],
      cost_center_id: null,
      debit: 0,
      credit: round2(tax),
      description: `ضريبة دخل مستحقة — ${reference}`,
    });
  }

  return lines;
}

/**
 * يبني سطور قيد صرف أو إرجاع مواد خام على أمر إنتاج (WIP)
 */
function buildProductionConsumptionLines({
  wipAccountId,
  inventoryAccountId,
  amount,
  consumptionType = 'issue',
  productName = '',
  reference = '',
  costCenterId = null,
}) {
  const amt = round2(amount);
  const ccId = costCenterId || null;
  if (amt <= 0) return [];

  if (consumptionType === 'return') {
    return [
      {
        account_id: inventoryAccountId,
        cost_center_id: ccId,
        debit: amt,
        credit: 0,
        description: `إرجاع خامات ${reference}: ${productName}`.trim(),
      },
      {
        account_id: wipAccountId,
        cost_center_id: ccId,
        debit: 0,
        credit: amt,
        description: `تخفيض WIP ${reference}: ${productName}`.trim(),
      },
    ];
  }

  return [
    {
      account_id: wipAccountId,
      cost_center_id: ccId,
      debit: amt,
      credit: 0,
      description: `صرف خامات ${reference}: ${productName}`.trim(),
    },
    {
      account_id: inventoryAccountId,
      cost_center_id: ccId,
      debit: 0,
      credit: amt,
      description: `تخفيض مخزون ${reference}: ${productName}`.trim(),
    },
  ];
}

/**
 * يبني سطور قيد تحميل العمالة أو المصاريف الصناعية على أمر إنتاج (WIP)
 */
function buildProductionLaborOverheadLines({
  wipAccountId,
  offsetAccountId,
  amount,
  costCategory = 'direct_labor',
  reference = '',
  costCenterId = null,
}) {
  const amt = round2(amount);
  const ccId = costCenterId || null;

  return [
    {
      account_id: wipAccountId,
      cost_center_id: ccId,
      debit: amt,
      credit: 0,
      description: `تحميل WIP (${costCategory}) ${reference}`.trim(),
    },
    {
      account_id: offsetAccountId,
      cost_center_id: ccId,
      debit: 0,
      credit: amt,
      description: `تكلفة محملة (${costCategory}) ${reference}`.trim(),
    },
  ];
}

/**
 * يبني سطور قيد توريد منتج تام أو هالك وتقفيل WIP
 */
function buildProductionOutputLines({
  targetAccountId,
  wipAccountId,
  amount,
  outputType = 'finished_good',
  productName = '',
  reference = '',
  costCenterId = null,
}) {
  const amt = round2(amount);
  const ccId = costCenterId || null;
  if (amt <= 0) return [];

  return [
    {
      account_id: targetAccountId,
      cost_center_id: ccId,
      debit: amt,
      credit: 0,
      description:
        outputType === 'scrap'
          ? `هالك إنتاج ${reference}: ${productName}`.trim()
          : `استلام إنتاج ${reference}: ${productName}`.trim(),
    },
    {
      account_id: wipAccountId,
      cost_center_id: ccId,
      debit: 0,
      credit: amt,
      description: `تقفيل WIP ${reference}`.trim(),
    },
  ];
}

module.exports = {
  round2,
  assertBalanced,
  validateCostCenters,
  assertOpenAccountingPeriod,
  requireActiveAccounts,
  verifyJournalEntry,
  calculateTotals,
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