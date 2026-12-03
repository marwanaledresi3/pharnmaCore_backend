// services/budget/budgetService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const Budget = require('../../models/Budget');
const BudgetItem = require('../../models/BudgetItem');
const NumberingService = require('../numberingService');
const approvalEngine = require('../approvals/approvalEngineService');
const { setTenantContext, round2 } = require('../treasury/treasuryHelper');

async function runInTx(companyId, userId, exec, { afterCommit } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    const result = await exec(client);
    await client.query('COMMIT');
    if (typeof afterCommit === 'function') {
      try { await afterCommit(result); }
      catch (e) { console.error('[budgetService] afterCommit failed:', e.message); }
    }
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (e) {}
    throw err;
  } finally {
    client.release();
  }
}

async function ensureBudgetingModuleEnabled(client, companyId) {
  const { rows } = await client.query(
    `SELECT public.fn_is_module_enabled($1, 'budgeting') AS enabled`,
    [companyId]
  );
  if (!rows[0]?.enabled) {
    throw new ApiError(403, 'وحدة الميزانيات غير مفعلة لهذه الشركة');
  }
}

async function list(companyId, filters = {}) {
  return Budget.list(companyId, filters);
}

async function getById(companyId, id) {
  const budget = await Budget.findById(companyId, id);
  if (!budget) throw new ApiError(404, 'الميزانية غير موجودة');

  // جلب البنود
  const items = await BudgetItem.listByBudget(id);
  budget.items = items;

  return budget;
}

async function create(companyId, userId, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensureBudgetingModuleEnabled(client, companyId);

    if (!String(payload.name || '').trim()) {
      throw new ApiError(400, 'اسم الميزانية (name) مطلوب');
    }

    if (!payload.fiscal_year_id) {
      throw new ApiError(400, 'السنة المالية (fiscal_year_id) مطلوبة');
    }

    if (!payload.start_date || !payload.end_date) {
      throw new ApiError(400, 'تاريخا البداية والنهاية مطلوبان');
    }

    if (new Date(payload.end_date) < new Date(payload.start_date)) {
      throw new ApiError(400, 'تاريخ النهاية يجب أن يكون بعد تاريخ البداية');
    }

    if (!Budget.VALID_BUDGET_TYPES.includes(payload.budget_type || 'operational')) {
      throw new ApiError(400, `نوع الميزانية غير صالح: ${payload.budget_type}`);
    }

    // العملة
    let currencyId = payload.currency_id;
    if (!currencyId) {
      const { rows } = await client.query(
        `SELECT currency_id FROM companies WHERE id = $1`,
        [companyId]
      );
      currencyId = rows[0]?.currency_id;
    }
    if (!currencyId) {
      throw new ApiError(400, 'العملة (currency_id) مطلوبة');
    }

    const budgetNumber = payload.budget_number
      ? String(payload.budget_number).trim()
      : await NumberingService.next(client, companyId, 'budget', {
          prefix: 'BDG-',
          pad: 5,
        });

    const budget = await Budget.create(
      companyId,
      {
        budget_number: budgetNumber,
        fiscal_year_id: payload.fiscal_year_id,
        name: String(payload.name).trim(),
        budget_type: payload.budget_type || 'operational',
        start_date: payload.start_date,
        end_date: payload.end_date,
        total_budget: round2(payload.total_budget || 0),
        currency_id: currencyId,
        exchange_rate: payload.exchange_rate || 1,
        status: payload.status || 'draft',
        notes: payload.notes || null,
        created_by: userId,
      },
      client
    );

    // إنشاء البنود إن وُجدت
    if (Array.isArray(payload.items) && payload.items.length > 0) {
      for (let i = 0; i < payload.items.length; i++) {
        const item = payload.items[i];
        await BudgetItem.create(
          companyId,
          {
            budget_id: budget.id,
            account_id: item.account_id || null,
            cost_center_id: item.cost_center_id || null,
            item_name: String(item.item_name || '').trim(),
            item_type: item.item_type || 'expense',
            period_type: item.period_type || 'annual',
            budgeted_amount: round2(item.budgeted_amount || 0),
            notes: item.notes || null,
            sort_order: item.sort_order ?? i,
          },
          client
        );
      }
    }

    return getById(companyId, budget.id);
  });
}

async function update(companyId, userId, id, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensureBudgetingModuleEnabled(client, companyId);

    const existing = await Budget.lockById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'الميزانية غير موجودة');

    if (['active', 'closed'].includes(existing.status)) {
      throw new ApiError(400, `لا يمكن تعديل ميزانية في حالة (${existing.status})`);
    }

    if (payload.budget_type && !Budget.VALID_BUDGET_TYPES.includes(payload.budget_type)) {
      throw new ApiError(400, `نوع الميزانية غير صالح: ${payload.budget_type}`);
    }

    return Budget.update(companyId, id, payload, client);
  });
}

async function addItem(companyId, userId, budgetId, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensureBudgetingModuleEnabled(client, companyId);

    const budget = await Budget.lockById(companyId, budgetId, client);
    if (!budget) throw new ApiError(404, 'الميزانية غير موجودة');

    if (['active', 'closed'].includes(budget.status)) {
      throw new ApiError(400, 'لا يمكن إضافة بنود لميزانية مفعلة أو مغلقة');
    }

    if (!String(payload.item_name || '').trim()) {
      throw new ApiError(400, 'اسم البند (item_name) مطلوب');
    }

    if (!BudgetItem.VALID_ITEM_TYPES.includes(payload.item_type || 'expense')) {
      throw new ApiError(400, `نوع البند غير صالح: ${payload.item_type}`);
    }

    if (!payload.account_id && !payload.cost_center_id) {
      throw new ApiError(400, 'يجب ربط البند بحساب أو مركز تكلفة');
    }

    return BudgetItem.create(
      companyId,
      {
        budget_id: budgetId,
        account_id: payload.account_id || null,
        cost_center_id: payload.cost_center_id || null,
        item_name: String(payload.item_name).trim(),
        item_type: payload.item_type || 'expense',
        period_type: payload.period_type || 'annual',
        budgeted_amount: round2(payload.budgeted_amount || 0),
        notes: payload.notes || null,
        sort_order: payload.sort_order || 0,
      },
      client
    );
  });
}

async function removeItem(companyId, userId, budgetId, itemId) {
  return runInTx(companyId, userId, async (client) => {
    await ensureBudgetingModuleEnabled(client, companyId);

    const budget = await Budget.lockById(companyId, budgetId, client);
    if (!budget) throw new ApiError(404, 'الميزانية غير موجودة');

    if (['active', 'closed'].includes(budget.status)) {
      throw new ApiError(400, 'لا يمكن حذف بنود من ميزانية مفعلة أو مغلقة');
    }

    const item = await BudgetItem.findById(companyId, itemId, client);
    if (!item || item.budget_id !== budgetId) {
      throw new ApiError(404, 'البند غير موجود');
    }

    return BudgetItem.remove(companyId, itemId, client);
  });
}

async function submit(companyId, userId, id) {
  let approvalOutcome = null;
  const result = await runInTx(
    companyId,
    userId,
    async (client) => {
      await ensureBudgetingModuleEnabled(client, companyId);

      const budget = await Budget.lockById(companyId, id, client);
      if (!budget) throw new ApiError(404, 'الميزانية غير موجودة');

      if (!['draft', 'rejected'].includes(budget.status)) {
        throw new ApiError(400, `لا يمكن إرسال الميزانية للاعتماد في حالة (${budget.status})`);
      }

      approvalOutcome = await approvalEngine.submitDocument(
        companyId,
        userId,
        {
          document_type: 'project_budget',
          entity_table: 'budgets',
          entity_id: budget.id,
          document_number: budget.budget_number,
          title: `ميزانية ${budget.budget_number}: ${budget.name}`,
          amount: round2(Number(budget.total_budget || 0) * Number(budget.exchange_rate || 1)),
          currency_id: budget.currency_id,
        },
        client
      );

      if (approvalOutcome.auto_approved) {
        await Budget.update(companyId, id, { status: 'active' }, client);
      } else {
        await Budget.update(companyId, id, { status: 'pending_approval' }, client);
      }

      return getById(companyId, id);
    },
    {
      afterCommit: async () => {
        await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
      },
    }
  );

  return {
    ...result,
    auto_approved: approvalOutcome?.auto_approved || false,
    approval_request: approvalOutcome?.request || null,
  };
}

async function remove(companyId, userId, id) {
  return runInTx(companyId, userId, async (client) => {
    await ensureBudgetingModuleEnabled(client, companyId);

    const existing = await Budget.lockById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'الميزانية غير موجودة');

    if (['active', 'closed'].includes(existing.status)) {
      throw new ApiError(400, `لا يمكن حذف ميزانية في حالة (${existing.status})`);
    }

    return Budget.remove(companyId, id, client);
  });
}

module.exports = {
  list,
  getById,
  create,
  update,
  submit,
  remove,
  addItem,
  removeItem,
};