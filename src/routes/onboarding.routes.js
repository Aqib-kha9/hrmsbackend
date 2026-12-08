const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth.middleware');
const { authorize, requirePermission } = require('../middleware/role.middleware');
const onboardingInvitationController = require('../controllers/onboarding_invitation.controller');
const letterController = require('../controllers/letter.controller');

// ── Public Routes (for prospective candidates completing self-onboarding) ──
router.get('/public/validate/:token', onboardingInvitationController.validateToken);
router.post('/public/draft/:token', onboardingInvitationController.saveDraft);
router.post('/public/submit/:token', onboardingInvitationController.submitSelfOnboarding);

// ── Protected Admin/HR Routes ──
router.use(authenticate);
router.post('/invite', requirePermission('onboarding:create'), onboardingInvitationController.createInvitation);
router.get('/invitations', requirePermission('onboarding:read'), onboardingInvitationController.getAllInvitations);
router.post('/approve/:id', requirePermission('onboarding:update'), onboardingInvitationController.approveInvitation);
router.post('/reject/:id', requirePermission('onboarding:update'), onboardingInvitationController.rejectInvitation);
router.delete('/invitations/:id', requirePermission('onboarding:delete'), onboardingInvitationController.deleteInvitation);
router.post('/invitations/:id/send-appointment-letter', requirePermission('onboarding:update'), letterController.issueAndSendAppointmentLetter);

module.exports = router;
