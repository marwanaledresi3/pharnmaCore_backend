// routes/userPreferenceRoutes.js
const router = require('express').Router();
const { body } = require('express-validator');
const ctrl = require('../controllers/UserPreferenceController');
const { authenticate } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');

router.use(authenticate);

router.get('/me', ctrl.getMine);

router.put(
  '/me',
  [
    body('theme_mode').optional().isIn(['light', 'dark', 'system']),
    body('language').optional().isString().isLength({ max: 10 }),
    body('sidebar_collapsed').optional().isBoolean(),
    body('table_density').optional().isIn(['compact', 'comfortable', 'spacious']),
    body('pinned_routes').optional().isArray(),
    body('dashboard_widgets').optional().isObject(),
    body('shortcuts_enabled').optional().isBoolean(),
    body('sound_enabled').optional().isBoolean(),
    body('onboarding_dismissed').optional().isBoolean(),
  ],
  validate,
  ctrl.updateMine
);

module.exports = router;