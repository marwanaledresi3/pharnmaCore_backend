// routes/projectMaterialRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/ProjectMaterialController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');

router.use(authenticate, requireCompany, requireModule('projects_contracting'));

router.get(
  '/',
  authorize('projects.view'),
  [
    query('project_id').optional().isUUID(),
    query('issue_type').optional().isIn(['issue', 'return']),
    query('status').optional().isIn(['draft', 'posted', 'cancelled']),
  ],
  validate,
  ctrl.list
);

router.get('/:id', authorize('projects.view'), [param('id').isUUID()], validate, ctrl.getOne);

router.post(
  '/',
  authorize('projects.materials.issue'),
  [
    body('project_id').isUUID(),
    body('warehouse_id').optional().isUUID(),
    body('phase_id').optional({ nullable: true }).isUUID(),
    body('issue_type').optional().isIn(['issue', 'return']),
    body('auto_post').optional().isBoolean(),
    body('items').isArray({ min: 1 }),
    body('items.*.product_id').isUUID(),
    body('items.*.quantity').isFloat({ gt: 0 }),
    body('items.*.batch_id').optional({ nullable: true }).isUUID(),
  ],
  validate,
  ctrl.create
);

router.post('/:id/post', authorize('projects.materials.issue'), [param('id').isUUID()], validate, ctrl.post);
router.post('/:id/cancel', authorize('projects.materials.issue'), [param('id').isUUID()], validate, ctrl.cancel);

module.exports = router;