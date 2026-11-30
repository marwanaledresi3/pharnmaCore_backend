const express = require('express');
const router = express.Router();
const OnboardingController = require('../controllers/OnboardingController');
const {
  authenticate,
  requireCompany,
  authorize,
} = require('../middlewares/authMiddleware');
router.use(authenticate);

router.get('/', OnboardingController.getOnboardingState);
router.post('/apply-template', OnboardingController.applyTemplate);
router.patch('/step', OnboardingController.saveStep);
router.post('/complete', OnboardingController.completeOnboarding);
router.post('/skip', OnboardingController.skipOnboarding);

module.exports = router;