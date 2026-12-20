
// services/approvals/approvalConditionEvaluator.js

function getFieldValue(context, fieldName) {
  if (!context || !fieldName) return null;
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
  if (!condition) return false;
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
      return Array.isArray(expected) && expected.length > 0 && expected.map(String).includes(String(actual));
    case 'between': {
      if (!expected || typeof expected !== 'object' || !Number.isFinite(numActual)) return false;
      const hasMin = expected.min !== undefined && expected.min !== null;
      const hasMax = expected.max !== undefined && expected.max !== null;
      if (!hasMin && !hasMax) return false;

      const min = Number(expected.min);
      const max = Number(expected.max);
      if (hasMin && !Number.isFinite(min)) return false;
      if (hasMax && !Number.isFinite(max)) return false;

      const okMin = !hasMin || numActual >= min;
      const okMax = !hasMax || numActual <= max;
      return okMin && okMax;
    }
    default:
      return false;
  }
}

function matchesWorkflow(workflow, context) {
  const conditions = workflow?.conditions || [];
  if (conditions.length === 0) return true;
  return conditions.every((c) => evaluateSingleCondition(c, context));
}

function stepAppliesToAmount(step, amount) {
  const amt = Number(amount || 0);
  if (!Number.isFinite(amt)) return false;
  if (step.min_amount !== null && step.min_amount !== undefined) {
    const min = Number(step.min_amount);
    if (Number.isFinite(min) && amt < min) return false;
  }
  if (step.max_amount !== null && step.max_amount !== undefined) {
    const max = Number(step.max_amount);
    if (Number.isFinite(max) && amt > max) return false;
  }
  return true;
}

function pickMatchingWorkflow(workflows, context) {
  for (const wf of workflows || []) {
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