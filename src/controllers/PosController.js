// controllers/PosController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/pos/posService');

// Sessions
const listSessions = asyncHandler(async (req, res) => {
  const data = await service.listSessions(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const openSession = asyncHandler(async (req, res) => {
  const data = await service.openSession(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data });
});

const closeSession = asyncHandler(async (req, res) => {
  const data = await service.closeSession(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body
  );
  res.json({ success: true, data });
});

// Transactions
const listTransactions = asyncHandler(async (req, res) => {
  const data = await service.listTransactions(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const getTransaction = asyncHandler(async (req, res) => {
  const data = await service.getTransactionById(req.user.company_id, req.params.id);
  res.json({ success: true, data });
});

const createTransaction = asyncHandler(async (req, res) => {
  const data = await service.createTransaction(
    req.user.company_id,
    req.user.id,
    req.body,
    (req.user.roles || []).includes('Owner') ||
      (req.user.permissions || []).includes('pharma.override_interaction')
  );
  res.status(201).json({ success: true, data });
});

const voidTransaction = asyncHandler(async (req, res) => {
  const data = await service.voidTransaction(
    req.user.company_id,
    req.user.id,
    req.params.id, req.body?.reason
  );
  res.json({ success: true, data });
});

module.exports = {
  listSessions,
  openSession,
  closeSession,
  listTransactions,
  getTransaction,
  createTransaction,
  voidTransaction,
};