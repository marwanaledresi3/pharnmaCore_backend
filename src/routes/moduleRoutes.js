// routes/moduleRoutes.js
const router = require('express').Router();
const { body, param } = require('express-validator');
const ctrl = require('../controllers/ModuleController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');

router.use(authenticate, requireCompany);

// متاح لأي مستخدم مصادق داخل الشركة لبناء الواجهة والقوائم
router.get('/my', ctrl.getMyModules);

// الكتالوج والأنشطة
router.get('/industries', authorize('modules.view'), ctrl.listIndustries);
router.get('/industries/:id/presets', authorize('modules.view'), [param('id').isUUID()], validate, ctrl.getIndustryPresets);
router.post('/industries/:id/apply', authorize('modules.manage'), [param('id').isUUID()], validate, ctrl.applyPresets);

router.put(
  '/company/industries',
  authorize('modules.manage'),
  [
    body('primary_industry_id').optional({ nullable: true }).isUUID(),
    body('industry_ids').optional().isArray(),
    body('industry_ids.*').isUUID(),
    body('apply_presets').optional().isBoolean(),
  ],
  validate,
  ctrl.setCompanyIndustries
);

router.get('/catalog', authorize('modules.view'), ctrl.listCatalog);
router.get('/', authorize('modules.view'), ctrl.getCompanyState);

router.post(
  '/:code/enable',
  authorize('modules.manage'),
  [
    param('code').isString().trim().notEmpty(),
    body('config').optional().isObject(),
    body('auto_enable_dependencies').optional().isBoolean(),
  ],
  validate,
  ctrl.enableModule
);

router.post(
  '/:code/disable',
  authorize('modules.manage'),
  [param('code').isString().trim().notEmpty()],
  validate,
  ctrl.disableModule
);

router.patch(
  '/:code/config',
  authorize('modules.manage'),
  [
    param('code').isString().trim().notEmpty(),
    body('config').isObject(),
  ],
  validate,
  ctrl.updateModuleConfig
);

module.exports = router;