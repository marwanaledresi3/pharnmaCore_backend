// services/serviceContractService.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const ServiceContract = require('../models/ServiceContract');
const NumberingService = require('./numberingService');
const approvalEngine = require('./approvals/approvalEngineService');
const { setTenantContext, round2 } = require('./treasury/treasuryHelper');

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseIsoDateOnly(value, fieldName) {
  if (value === undefined || value === null || value === '') {
    throw new ApiError(400, `${fieldName} مطلوب`);
  }
  const raw = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  const match = ISO_DATE_RE.exec(raw);
  if (!match) {
    throw new ApiError(400, `صيغة التاريخ يجب أن تكون YYYY-MM-DD في (${fieldName})`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcDate = new Date(Date.UTC(year, month - 1, day));

  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    throw new ApiError(400, `التاريخ غير موجود أو غير صالح في (${fieldName}): ${raw}`);
  }

  return { iso: raw, date: utcDate };
}

function parsePositiveNumber(value, fieldName) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw new ApiError(400, `القيمة في (${fieldName}) يجب أن تكون أكبر من صفر`);
  }
  return num;
}

function parseNonNegativeNumber(value, fieldName, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new ApiError(400, `القيمة في (${fieldName}) لا يمكن أن تكون سالبة`);
  }
  return num;
}

function parsePercentNumber(value, fieldName, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    throw new ApiError(400, `النسبة المئوية في (${fieldName}) يجب أن تكون بين 0 و100`);
  }
  return num;
}

function parseIntegerNumber(value, fieldName, fallback = 0, min = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isInteger(num) || num < min) {
    throw new ApiError(400, `القيمة في (${fieldName}) يجب أن تكون عدداً صحيحاً لا يقل عن ${min}`);
  }
  return num;
}

function validateDateRange(startDate, endDate) {
  const start = parseIsoDateOnly(startDate, 'تاريخ البداية (start_date)');
  const end = parseIsoDateOnly(endDate, 'تاريخ النهاية (end_date)');
  if (end.date < start.date) {
    throw new ApiError(400, 'تاريخ نهاية العقد يجب أن يكون مساوياً أو لاحقاً لتاريخ البداية');
  }
  return { startIso: start.iso, endIso: end.iso };
}

function normalizeContractItems(rawItems, defaultTaxRate = 0) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return [];

  return rawItems.map((it, idx) => {
    const label = `البند رقم (${idx + 1})`;
    if (!it || !String(it.description || '').trim()) {
      throw new ApiError(400, `وصف البند (description) مطلوب في ${label}`);
    }

    const qty = parsePositiveNumber(it.quantity ?? 1, `${label}.quantity`);
    const unitPrice = parseNonNegativeNumber(it.unit_price, `${label}.unit_price`, 0);
    const taxRate = parsePercentNumber(it.tax_rate, `${label}.tax_rate`, defaultTaxRate);

    return {
      product_id: it.product_id || null,
      description: String(it.description).trim(),
      unit_id: it.unit_id || null,
      quantity: qty,
      unit_price: unitPrice,
      tax_rate: taxRate,
      sort_order: it.sort_order !== undefined ? Number(it.sort_order) : idx,
    };
  });
}

function mapPgServiceError(err) {
  if (err instanceof ApiError) return err;

  if (err.code === '23505') {
    return new ApiError(409, 'رقم عقد الخدمة أو السجل المرتبط موجود مسبقاً');
  }
  if (err.code === '23503') {
    return new ApiError(400, 'مرجع مرتبط غير موجود أو غير صالح');
  }
  if (err.code === '23514' || err.code === '22007' || err.code === '22008') {
    return new ApiError(400, 'إحدى القيم أو التواريخ المدخلة تخالف قيود قاعدة البيانات');
  }

  const msg = err?.message || '';
  if (
    err.code === 'P0001' ||
    msg.includes('not enabled') ||
    msg.includes('Cannot regenerate') ||
    msg.includes('periodic_amount') ||
    msg.includes('Automatic periodic schedule') ||
    msg.includes('already invoiced') ||
    msg.includes('already ') ||
    msg.includes('Cannot bill contract') ||
    msg.includes('Cannot post journal entry into')
  ) {
    return new ApiError(400, msg || 'تعذر إتمام عملية عقد الخدمة');
  }

  return err;
}

async function runInTx(companyId, userId, exec, { afterCommit } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    const result = await exec(client);
    await client.query('COMMIT');

    if (typeof afterCommit === 'function') {
      try { await afterCommit(result); }
      catch (e) { console.error('[serviceContractService] afterCommit failed:', e.message); }
    }
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); }
    catch (e) { console.error('[serviceContractService] ROLLBACK failed:', e.message); }
    throw mapPgServiceError(err);
  } finally {
    client.release();
  }
}

async function ensureServicesModuleEnabled(client, companyId) {
  const { rows } = await client.query(
    `SELECT public.fn_is_module_enabled($1, 'services') AS enabled`,
    [companyId]
  );
  if (!rows[0]?.enabled) {
    throw new ApiError(403, 'وحدة الخدمات غير مفعلة لهذه الشركة');
  }
}

async function resolveCurrencyId(client, companyId, payloadCurrencyId) {
  if (payloadCurrencyId) {
    const { rowCount } = await client.query(
      `SELECT id FROM currencies WHERE id = $1`,
      [payloadCurrencyId]
    );
    if (!rowCount) throw new ApiError(400, 'العملة المحددة غير موجودة');
    return payloadCurrencyId;
  }
  const { rows } = await client.query(
    `SELECT currency_id FROM companies WHERE id = $1`,
    [companyId]
  );
  return rows[0]?.currency_id || null;
}

async function validateOptionalReferences(client, companyId, payload) {
  if (payload.branch_id) {
    const res = await client.query(
      `SELECT id FROM branches WHERE id = $1 AND company_id = $2`,
      [payload.branch_id, companyId]
    );
    if (!res.rowCount) throw new ApiError(400, 'الفرع غير موجود في هذه الشركة');
  }
  if (payload.cost_center_id) {
    const res = await client.query(
      `SELECT id FROM cost_centers WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
      [payload.cost_center_id, companyId]
    );
    if (!res.rowCount) throw new ApiError(400, 'مركز التكلفة غير موجود أو غير نشط');
  }
}

async function list(companyId, filters = {}) {
  return ServiceContract.list(companyId, filters);
}

async function getById(companyId, id) {
  const contract = await ServiceContract.findById(companyId, id);
  if (!contract) throw new ApiError(404, 'عقد الخدمة غير موجود');
  return contract;
}

async function getProfitability(companyId, filters = {}) {
  return ServiceContract.getProfitabilityReport(companyId, filters);
}

async function listDueBillings(companyId, filters = {}) {
  return ServiceContract.listDueBillings(companyId, filters);
}

async function create(companyId, userId, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensureServicesModuleEnabled(client, companyId);

    if (!String(payload.title || '').trim()) {
      throw new ApiError(400, 'عنوان العقد (title) مطلوب');
    }
    if (!payload.customer_id) {
      throw new ApiError(400, 'العميل (customer_id) مطلوب');
    }

    const custRes = await client.query(
      `SELECT id FROM customers WHERE id = $1 AND company_id = $2`,
      [payload.customer_id, companyId]
    );
    if (!custRes.rowCount) {
      throw new ApiError(400, 'العميل غير موجود في هذه الشركة');
    }

    await validateOptionalReferences(client, companyId, payload);
    const { startIso, endIso } = validateDateRange(payload.start_date, payload.end_date);

    const currencyId = await resolveCurrencyId(client, companyId, payload.currency_id);
    if (!currencyId) {
      throw new ApiError(400, 'العملة مطلوبة للعقد');
    }

    const contractType = payload.contract_type || 'maintenance';
    if (!ServiceContract.VALID_CONTRACT_TYPES.includes(contractType)) {
      throw new ApiError(400, `نوع العقد غير صالح: ${contractType}`);
    }

    const billingCycle = payload.billing_cycle || 'monthly';
    if (!ServiceContract.VALID_BILLING_CYCLES.includes(billingCycle)) {
      throw new ApiError(400, `دورة الفوترة غير صالحة: ${billingCycle}`);
    }

    const taxRate = parsePercentNumber(payload.tax_rate, 'tax_rate', 0);
    const exchangeRate =
      payload.exchange_rate !== undefined &&
      payload.exchange_rate !== null &&
      payload.exchange_rate !== ''
        ? parsePositiveNumber(payload.exchange_rate, 'exchange_rate')
        : 1;
    const renewalNoticeDays = parseIntegerNumber(
      payload.renewal_notice_days,
      'renewal_notice_days',
      30,
      0
    );
    const includedHours = parseNonNegativeNumber(payload.included_hours, 'included_hours', 0);
    const overageHourlyRate = round2(
      parseNonNegativeNumber(payload.overage_hourly_rate, 'overage_hourly_rate', 0)
    );

    const normalizedItems = normalizeContractItems(payload.items, taxRate);
    let computedItemsTotal = 0;
    for (const it of normalizedItems) {
      computedItemsTotal = round2(computedItemsTotal + it.quantity * it.unit_price);
    }

    const periodicAmount =
      payload.periodic_amount !== undefined &&
      payload.periodic_amount !== null &&
      payload.periodic_amount !== ''
        ? round2(parseNonNegativeNumber(payload.periodic_amount, 'periodic_amount', 0))
        : computedItemsTotal;

    const contractValue =
      payload.contract_value !== undefined &&
      payload.contract_value !== null &&
      payload.contract_value !== ''
        ? round2(parseNonNegativeNumber(payload.contract_value, 'contract_value', 0))
        : periodicAmount || computedItemsTotal;

    const contractNumber = payload.contract_number
      ? String(payload.contract_number).trim()
      : await NumberingService.next(client, companyId, 'service_contract', {
          prefix: 'SC-',
          pad: 5,
        });

    const isImmediateActive = Boolean(payload.activate_immediately);

    const created = await ServiceContract.create(
      companyId,
      {
        contract_number: contractNumber,
        title: String(payload.title).trim(),
        contract_type: contractType,
        customer_id: payload.customer_id,
        branch_id: payload.branch_id || null,
        cost_center_id: payload.cost_center_id || null,
        account_manager_id: payload.account_manager_id || null,
        currency_id: currencyId,
        exchange_rate: exchangeRate,
        start_date: startIso,
        end_date: endIso,
        auto_renew: Boolean(payload.auto_renew),
        renewal_notice_days: renewalNoticeDays,
        billing_cycle: billingCycle,
        contract_value: contractValue,
        periodic_amount: periodicAmount,
        tax_rate: taxRate,
        included_hours: includedHours,
        overage_hourly_rate: overageHourlyRate,
        sla_response_hours:
          payload.sla_response_hours !== undefined ? payload.sla_response_hours : null,
        sla_resolution_hours:
          payload.sla_resolution_hours !== undefined ? payload.sla_resolution_hours : null,
        status: 'draft',
        terms_and_conditions: payload.terms_and_conditions || null,
        notes: payload.notes || null,
        created_by: userId,
        items: normalizedItems,
      },
      client
    );

    if (isImmediateActive) {
      await ServiceContract.transitionStatus(
        companyId,
        created.id,
        'active',
        { actorId: userId },
        client
      );
    }

    const shouldGenerateSchedule =
      payload.generate_schedule === true ||
      (payload.generate_schedule !== false && payload.auto_generate_schedule !== false);

    if (
      shouldGenerateSchedule &&
      periodicAmount > 0 &&
      !['milestone', 'on_completion'].includes(billingCycle)
    ) {
      await ServiceContract.generateBillingSchedule(companyId, created.id, client);
    }

    return ServiceContract.findById(companyId, created.id, client);
  });
}

async function update(companyId, userId, id, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensureServicesModuleEnabled(client, companyId);

    const existing = await ServiceContract.lockById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'عقد الخدمة غير موجود');

    if (!['draft', 'returned_for_edit'].includes(existing.status)) {
      throw new ApiError(400, `لا يمكن تعديل العقد في حالة (${existing.status})`);
    }

    if (
      payload.contract_type !== undefined &&
      !ServiceContract.VALID_CONTRACT_TYPES.includes(payload.contract_type)
    ) {
      throw new ApiError(400, `نوع العقد غير صالح: ${payload.contract_type}`);
    }
    if (
      payload.billing_cycle !== undefined &&
      !ServiceContract.VALID_BILLING_CYCLES.includes(payload.billing_cycle)
    ) {
      throw new ApiError(400, `دورة الفوترة غير صالحة: ${payload.billing_cycle}`);
    }
    if (
      payload.status !== undefined &&
      !ServiceContract.VALID_CONTRACT_STATUSES.includes(payload.status)
    ) {
      throw new ApiError(400, `حالة العقد غير صالحة: ${payload.status}`);
    }

    const effectiveStart =
      payload.start_date !== undefined ? payload.start_date : existing.start_date;
    const effectiveEnd = payload.end_date !== undefined ? payload.end_date : existing.end_date;
    const { startIso, endIso } = validateDateRange(effectiveStart, effectiveEnd);

    if (payload.customer_id) {
      const custRes = await client.query(
        `SELECT id FROM customers WHERE id = $1 AND company_id = $2`,
        [payload.customer_id, companyId]
      );
      if (!custRes.rowCount) {
        throw new ApiError(400, 'العميل غير موجود في هذه الشركة');
      }
    }
    if (payload.currency_id !== undefined) {
      await resolveCurrencyId(client, companyId, payload.currency_id);
    }
    await validateOptionalReferences(client, companyId, payload);

    if (payload.exchange_rate !== undefined)
      parsePositiveNumber(payload.exchange_rate, 'exchange_rate');
    if (payload.renewal_notice_days !== undefined) {
      parseIntegerNumber(payload.renewal_notice_days, 'renewal_notice_days', 30, 0);
    }
    if (payload.contract_value !== undefined)
      parseNonNegativeNumber(payload.contract_value, 'contract_value');
    if (payload.periodic_amount !== undefined)
      parseNonNegativeNumber(payload.periodic_amount, 'periodic_amount');
    if (payload.tax_rate !== undefined) parsePercentNumber(payload.tax_rate, 'tax_rate');
    if (payload.included_hours !== undefined)
      parseNonNegativeNumber(payload.included_hours, 'included_hours');
    if (payload.overage_hourly_rate !== undefined) {
      parseNonNegativeNumber(payload.overage_hourly_rate, 'overage_hourly_rate');
    }

    const allowed = [
      'title',
      'contract_type',
      'customer_id',
      'branch_id',
      'cost_center_id',
      'account_manager_id',
      'currency_id',
      'exchange_rate',
      'start_date',
      'end_date',
      'auto_renew',
      'renewal_notice_days',
      'billing_cycle',
      'contract_value',
      'periodic_amount',
      'tax_rate',
      'included_hours',
      'overage_hourly_rate',
      'sla_response_hours',
      'sla_resolution_hours',
      'terms_and_conditions',
      'notes',
    ];
    const patch = {};
    for (const k of allowed) {
      if (payload[k] !== undefined) {
        if (k === 'start_date') patch[k] = startIso;
        else if (k === 'end_date') patch[k] = endIso;
        else patch[k] = payload[k];
      }
    }

    const hasItemsPatch = Array.isArray(payload.items);
    const hasStatusPatch = payload.status !== undefined && payload.status !== existing.status;

    if (!Object.keys(patch).length && !hasItemsPatch && !hasStatusPatch) {
      throw new ApiError(400, 'لا توجد حقول للتحديث');
    }

    if (Object.keys(patch).length > 0) {
      await ServiceContract.updateEditable(companyId, id, patch, client);
    }

    if (hasItemsPatch) {
      const taxForItems =
        payload.tax_rate !== undefined ? Number(payload.tax_rate) : Number(existing.tax_rate || 0);
      const normalizedItems = normalizeContractItems(payload.items, taxForItems);
      await ServiceContract.replaceItems(companyId, id, normalizedItems, client);
    }

    if (hasStatusPatch) {
      await ServiceContract.transitionStatus(
        companyId,
        id,
        payload.status,
        { actorId: userId },
        client
      );
    }

    return ServiceContract.findById(companyId, id, client);
  });
}

async function submit(companyId, userId, id) {
  let approvalOutcome = null;

  const result = await runInTx(
    companyId,
    userId,
    async (client) => {
      await ensureServicesModuleEnabled(client, companyId);

      const contract = await ServiceContract.lockById(companyId, id, client);
      if (!contract) throw new ApiError(404, 'عقد الخدمة غير موجود');
      if (!['draft', 'returned_for_edit'].includes(contract.status)) {
        throw new ApiError(400, `لا يمكن إرسال العقد للاعتماد في حالة (${contract.status})`);
      }

      approvalOutcome = await approvalEngine.submitDocument(
        companyId,
        userId,
        {
          document_type: 'service_contract',
          entity_table: 'service_contracts',
          entity_id: contract.id,
          document_number: contract.contract_number,
          title: `عقد خدمة ${contract.contract_number}: ${contract.title}`,
          amount: round2(
            Number(contract.contract_value || 0) * Number(contract.exchange_rate || 1)
          ),
          currency_id: contract.currency_id,
          branch_id: contract.branch_id,
        },
        client
      );

      if (approvalOutcome.auto_approved) {
        await ServiceContract.transitionStatus(
          companyId,
          contract.id,
          'active',
          { actorId: userId },
          client
        );
      }

      return ServiceContract.findById(companyId, id, client);
    },
    {
      afterCommit: async () => {
        if (approvalOutcome) {
          await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
        }
      },
    }
  );

  return {
    ...result,
    auto_approved: approvalOutcome?.auto_approved || false,
    approval_request: approvalOutcome?.request || null,
  };
}

async function activate(companyId, userId, id) {
  return runInTx(companyId, userId, async (client) => {
    await ensureServicesModuleEnabled(client, companyId);

    const result = await ServiceContract.activate(companyId, id, userId, client);
    if (!result) throw new ApiError(404, 'عقد الخدمة غير موجود');
    if (result.conflictStatus) {
      throw new ApiError(400, `لا يمكن تفعيل العقد في حالة (${result.conflictStatus})`);
    }

    return result;
  });
}

async function changeStatus(companyId, userId, id, targetStatus, notes) {
  return runInTx(companyId, userId, async (client) => {
    await ensureServicesModuleEnabled(client, companyId);

    if (!ServiceContract.VALID_CONTRACT_STATUSES.includes(targetStatus)) {
      throw new ApiError(400, `حالة العقد غير صالحة: ${targetStatus}`);
    }

    const existing = await ServiceContract.lockById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'عقد الخدمة غير موجود');

    return ServiceContract.transitionStatus(
      companyId,
      id,
      targetStatus,
      { actorId: userId, notes },
      client
    );
  });
}

async function generateSchedule(companyId, userId, id) {
  return runInTx(companyId, userId, async (client) => {
    await ensureServicesModuleEnabled(client, companyId);

    const existing = await ServiceContract.lockById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'عقد الخدمة غير موجود');

    const generated = await ServiceContract.generateBillingSchedule(companyId, id, client);
    const full = await ServiceContract.findById(companyId, id, client);

    return {
      ...full,
      generated_installments: generated.installments_count,
      billing_schedules: generated.schedules,
    };
  });
}

async function postScheduleBilling(companyId, userId, scheduleId) {
  return runInTx(companyId, userId, async (client) => {
    await ensureServicesModuleEnabled(client, companyId);

    const { rows } = await client.query(
      `SELECT id, contract_id
         FROM contract_billing_schedules
        WHERE id = $1 AND company_id = $2
        FOR UPDATE`,
      [scheduleId, companyId]
    );
    if (!rows.length) throw new ApiError(404, 'القسط / الفاتورة المجدولة غير موجودة');

    const invoiceId = await ServiceContract.postBillingSchedule(
      companyId,
      scheduleId,
      userId,
      client
    );
    const full = await ServiceContract.findById(companyId, rows[0].contract_id, client);

    return {
      ...full,
      generated_invoice_id: invoiceId,
    };
  });
}

async function skipSchedule(companyId, userId, scheduleId) {
  return runInTx(companyId, userId, async (client) => {
    await ensureServicesModuleEnabled(client, companyId);

    const { rows } = await client.query(
      `SELECT id, status
         FROM contract_billing_schedules
        WHERE id = $1 AND company_id = $2
        FOR UPDATE`,
      [scheduleId, companyId]
    );
    if (!rows.length) throw new ApiError(404, 'القسط / الفاتورة المجدولة غير موجودة');
    if (rows[0].status !== 'scheduled') {
      throw new ApiError(400, `لا يمكن تخطي قسط في حالة (${rows[0].status})`);
    }

    return ServiceContract.skipSchedule(companyId, scheduleId, client);
  });
}

module.exports = {
  list,
  getById,
  getProfitability,
  listDueBillings,
  create,
  update,
  submit,
  activate,
  changeStatus,
  generateSchedule,
  postScheduleBilling,
  skipSchedule,
};