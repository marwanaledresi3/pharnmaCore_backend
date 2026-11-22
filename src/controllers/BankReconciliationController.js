// controllers/BankReconciliationController.js
const asyncHandler = require('../utils/asyncHandler');
const { pool } = require('../config/pool');
const bankStatementService = require('../services/treasury/bankStatementService');
const bankReconciliationService = require('../services/treasury/bankReconciliationService');

async function userCanOverrideReconciliation(user) {
  if ((user.roles || []).includes('Owner')) return true;
  if (Array.isArray(user.permissions) && user.permissions.includes('bank_reconciliation.override')) {
    return true;
  }
  const r = await pool.query(
    `SELECT 1
     FROM user_roles ur
     JOIN role_permissions rp ON rp.role_id = ur.role_id
     JOIN permissions p ON p.id = rp.permission_id
     WHERE ur.user_id = $1 AND p.code = 'bank_reconciliation.override'
     LIMIT 1`,
    [user.id]
  );
  return r.rowCount > 0;
}

const listImports = asyncHandler(async (req, res) => {
  const data = await bankStatementService.listImports(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const listStatementLines = asyncHandler(async (req, res) => {
  const data = await bankStatementService.listLines(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const importStatement = asyncHandler(async (req, res) => {
  const payload = { ...req.body };
  if (typeof payload.lines === 'string') {
    payload.lines = JSON.parse(payload.lines);
  }
  const data = await bankStatementService.importStatement(
    req.user.company_id,
    req.user.id,
    payload,
    req.file || null
  );
  res.status(201).json({ success: true, data });
});

const list = asyncHandler(async (req, res) => {
  const data = await bankReconciliationService.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const getOne = asyncHandler(async (req, res) => {
  const data = await bankReconciliationService.getById(req.user.company_id, req.params.id);
  res.json({ success: true, data });
});

const create = asyncHandler(async (req, res) => {
  const data = await bankReconciliationService.create(
    req.user.company_id,
    req.user.id,
    req.body
  );
  res.status(201).json({ success: true, data });
});

const autoMatch = asyncHandler(async (req, res) => {
  const data = await bankReconciliationService.autoMatch(
    req.user.company_id,
    req.user.id,
    req.params.id
  );
  res.json({ success: true, data });
});

const matchItems = asyncHandler(async (req, res) => {
  const data = await bankReconciliationService.matchItems(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body.items
  );
  res.json({ success: true, data });
});

const unmatchItem = asyncHandler(async (req, res) => {
  const data = await bankReconciliationService.unmatchItem(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.params.itemId
  );
  res.json({ success: true, data });
});

const approve = asyncHandler(async (req, res) => {
  const canOverride = await userCanOverrideReconciliation(req.user);
  const data = await bankReconciliationService.approve(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body,
    canOverride
  );
  res.json({ success: true, data });
});

module.exports = {
  listImports,
  listStatementLines,
  importStatement,
  list,
  getOne,
  create,
  autoMatch,
  matchItems,
  unmatchItem,
  approve,
};