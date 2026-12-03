// routes/pharmaRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/PharmaController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');

router.use(authenticate, requireCompany, requireModule('pharma_safety'));

router.post('/check', authorize('pharma.check'), [
  body('product_ids').isArray({ min: 1, max: 200 }),
  body('product_ids.*').isUUID(),
  body('customer_id').optional({ nullable: true }).isUUID(),
  body('prescription_id').optional({ nullable: true }).isUUID(),
  body('items').optional().isArray({ min: 1, max: 200 }),
  body('items.*.product_id').isUUID(),
  body('items.*.quantity').isFloat({ gt: 0 }),
  body('patient').optional().isObject(),
  body('patient.allergies').optional().isArray(),
  body('patient.conditions').optional().isArray(),
  body('source_type').optional().isIn(['manual','pos_transaction','sales_order','sales_quotation']),
  body('reference_id').optional({ nullable: true }).isUUID(),
  body('persist').optional().isBoolean(),
], validate, ctrl.check);

router.get('/patients/:customerId/profile', authorize('pharma.patient.view'), [
  param('customerId').isUUID(),
], validate, ctrl.getPatientProfile);

router.put('/patients/:customerId/profile', authorize('pharma.patient.manage'), [
  param('customerId').isUUID(),
  body('is_pregnant').isBoolean(),
  body('is_breastfeeding').isBoolean(),
  body('allergies').isArray({ max: 100 }),
  body('allergies.*').isString().trim().isLength({ min: 1, max: 200 }),
  body('chronic_conditions').isArray({ max: 100 }),
  body('chronic_conditions.*').isString().trim().isLength({ min: 1, max: 200 }),
], validate, ctrl.savePatientProfile);

router.get('/prescriptions', authorize('pharma.prescriptions.view'), [
  query('customer_id').isUUID(),
  query('status').optional().isIn(['active', 'cancelled']),
], validate, ctrl.listPrescriptions);

router.post('/prescriptions', authorize('pharma.prescriptions.manage'), [
  body('prescription_number').isString().trim().isLength({ min: 1, max: 50 }),
  body('customer_id').isUUID(),
  body('patient_name').isString().trim().isLength({ min: 1, max: 200 }),
  body('prescriber_name').optional({ nullable: true }).isString().trim().isLength({ max: 200 }),
  body('prescriber_license').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
  body('prescribed_date').optional().isISO8601({ strict: true }),
  body('valid_until').optional({ nullable: true }).isISO8601({ strict: true }),
  body('notes').optional({ nullable: true }).isString().isLength({ max: 2000 }),
  body('items').isArray({ min: 1, max: 100 }),
  body('items.*.product_id').isUUID(),
  body('items.*.prescribed_quantity').isFloat({ gt: 0, max: 99999999999 }),
  body('items.*.dosage_instructions').optional({ nullable: true }).isString().isLength({ max: 1000 }),
], validate, ctrl.createPrescription);

router.post('/prescriptions/:id/cancel', authorize('pharma.prescriptions.manage'), [
  param('id').isUUID(),
], validate, ctrl.cancelPrescription);

router.post('/ingest', authorize('pharma.ingest'), [
  body('global_product_id').optional({ nullable: true }).isUUID(),
  body('min_similarity').optional().isFloat({ min: 0.3, max: 1 }),
], validate, ctrl.ingest);

router.get('/rules', authorize('pharma.rules.view'), [
  query('severity').optional().isIn(['contraindicated','major','moderate','minor','unknown']),
  query('search').optional().isString().trim().isLength({ max: 100 }),
  query('limit').optional().isInt({ min: 1, max: 200 }),
], validate, ctrl.listRules);

router.get('/checks', authorize('pharma.reports.view'), [
  query('decision').optional().isIn(['cleared','blocked','overridden']),
  query('source_type').optional().isIn(['manual','pos_transaction','sales_order','sales_quotation']),
  query('limit').optional().isInt({ min: 1, max: 200 }),
], validate, ctrl.listChecks);

router.get('/unresolved', authorize('pharma.unresolved.view'), [
  query('status').optional().isIn(['pending','resolved','ignored']),
  query('search').optional().isString().trim().isLength({ max: 100 }),
], validate, ctrl.listUnresolved);

router.post('/unresolved/:id/resolve', authorize('pharma.unresolved.resolve'), [
  param('id').isUUID(),
  body('ingredient_id').optional({ nullable: true }).isUUID(),
  body('ignore').optional().isBoolean(),
], validate, ctrl.resolveUnresolved);

router.get('/ingredients', authorize('pharma.view'), [
  query('q').isString().trim().isLength({ min: 2, max: 100 }),
], validate, ctrl.searchIngredients);

module.exports = router;