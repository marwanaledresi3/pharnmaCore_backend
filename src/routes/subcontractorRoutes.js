// routes/subcontractorRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/SubcontractorController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');

router.use(authenticate, requireCompany, requireModule('projects_contracting'));

// Subcontractors
router.get('/', authorize('projects.view'), ctrl.listSubcontractors);
router.post(
  '/',
  authorize('projects.subcontractors'),
  [body('name').isString().trim().notEmpty().isLength({ max: 200 }), body('supplier_id').optional({ nullable: true }).isUUID()],
  validate,
  ctrl.createSubcontractor
);
router.patch('/:id', authorize('projects.subcontractors'), [param('id').isUUID()], validate, ctrl.updateSubcontractor);

// Contracts
router.get('/contracts', authorize('projects.view'), [query('project_id').optional().isUUID(), query('subcontractor_id').optional().isUUID()], validate, ctrl.listContracts);
router.post(
  '/contracts',
  authorize('projects.subcontractors'),
  [
    body('project_id').isUUID(),
    body('subcontractor_id').isUUID(),
    body('title').isString().trim().notEmpty().isLength({ max: 250 }),
    body('contract_value').optional().isFloat({ min: 0 }),
  ],
  validate,
  ctrl.createContract
);
router.post('/contracts/:id/activate', authorize('projects.subcontractors'), [param('id').isUUID()], validate, ctrl.activateContract);
router.post('/contracts/:id/submit', authorize('projects.subcontractors'), [param('id').isUUID()], validate, ctrl.submitContract);

// Bills
router.get('/bills', authorize('projects.view'), [query('project_id').optional().isUUID(), query('subcontractor_id').optional().isUUID()], validate, ctrl.listBills);
router.get('/bills/:id', authorize('projects.view'), [param('id').isUUID()], validate, ctrl.getBill);
router.post(
  '/bills',
  authorize('projects.subcontractors'),
  [
    body('project_id').isUUID(),
    body('subcontractor_id').isUUID(),
    body('contract_id').optional({ nullable: true }).isUUID(),
    body('items').isArray({ min: 1 }),
    body('items.*.description').isString().trim().notEmpty(),
    body('items.*.current_quantity').isFloat({ gt: 0 }),
    body('items.*.unit_price').isFloat({ min: 0 }),
  ],
  validate,
  ctrl.createBill
);
router.post('/bills/:id/submit', authorize('projects.subcontractors'), [param('id').isUUID()], validate, ctrl.submitBill);
router.post('/bills/:id/post', authorize('projects.sub_bills.post'), [param('id').isUUID()], validate, ctrl.postBill);

module.exports = router;