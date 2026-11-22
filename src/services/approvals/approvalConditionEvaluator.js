// services/approvals/approvalConditionEvaluator.js

function getFieldValue(context, fieldName) {
  if (fieldName === 'custom_field') {
    return context.metadata?.custom_field ?? null;
  }
  if (context[fieldName] !== undefined) return context[fieldName];
  if (context.metadata && context.metadata[fieldName] !== undefined) {
    return context.metadata[fieldName];
  }
  return null;
}

function evaluateSingleCondition(condition, context) {
  const actual = getFieldValue(context, condition.field_name);
  const expected = condition.value_json;

  if (actual === null || actual === undefined) return false;

  const numActual = Number(actual);
  const numExpected = Number(expected);

  switch (condition.operator) {
    case 'eq':
      return String(actual) === String(expected);
    case 'neq':
      return String(actual) !== String(expected);
    case 'gt':
      return Number.isFinite(numActual) && Number.isFinite(numExpected) && numActual > numExpected;
    case 'gte':
      return Number.isFinite(numActual) && Number.isFinite(numExpected) && numActual >= numExpected;
    case 'lt':
      return Number.isFinite(numActual) && Number.isFinite(numExpected) && numActual < numExpected;
    case 'lte':
      return Number.isFinite(numActual) && Number.isFinite(numExpected) && numActual <= numExpected;
    case 'in':
      return Array.isArray(expected) && expected.map(String).includes(String(actual));
    case 'between': {
      if (!expected || typeof expected !== 'object') return false;
      const min = Number(expected.min);
      const max = Number(expected.max);
      if (!Number.isFinite(numActual)) return false;
      const okMin = expected.min === undefined || expected.min === null || numActual >= min;
      const okMax = expected.max === undefined || expected.max === null || numActual <= max;
      return okMin && okMax;
    }
    default:
      return false;
  }
}

function matchesWorkflow(workflow, context) {
  const conditions = workflow.conditions || [];
  if (conditions.length === 0) return true;
  return conditions.every((c) => evaluateSingleCondition(c, context));
}

function stepAppliesToAmount(step, amount) {
  const amt = Number(amount || 0);
  if (step.min_amount !== null && step.min_amount !== undefined && amt < Number(step.min_amount)) {
    return false;
  }
  if (step.max_amount !== null && step.max_amount !== undefined && amt > Number(step.max_amount)) {
    return false;
  }
  return true;
}

function pickMatchingWorkflow(workflows, context) {
  for (const wf of workflows) {
    if (!matchesWorkflow(wf, context)) continue;
    const applicableSteps = (wf.steps || []).filter((s) => stepAppliesToAmount(s, context.amount));
    if (applicableSteps.length > 0 || wf.auto_approve_if_no_steps) {
      return { workflow: wf, steps: applicableSteps };
    }
  }
  return null;
}

module.exports = {
  evaluateSingleCondition,
  matchesWorkflow,
  stepAppliesToAmount,
  pickMatchingWorkflow,
};