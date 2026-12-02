const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const adminController = require('../controllers/adminController');
const letterTemplatesController = require('../controllers/letterTemplatesController');
const { setUploadStage, uploadSingle } = require('../middleware/upload');
const { otpLimiter } = require('../middleware/rateLimiter');

// Broadcast notifications
router.post(
  '/broadcast-notification',
  authenticate,
  authorize('system_admin'),
  setUploadStage('broadcast'),
  uploadSingle('attachment'),
  adminController.broadcastNotification
);
router.get('/broadcast-attachments/download', authenticate, adminController.downloadBroadcastAttachment);

// Attachment management
router.get('/attachments', authenticate, authorize('system_admin'), adminController.getAllAttachments);

// Analytics & Dashboard
router.get('/dashboard', authenticate, authorize('system_admin', 'head_management'), adminController.getSystemAnalytics);
router.get('/analytics', authenticate, authorize('system_admin', 'head_management'), adminController.getSystemAnalytics);

// System Config
router.get('/config', authenticate, authorize('system_admin'), adminController.getSystemConfig);
router.put('/config', authenticate, authorize('system_admin'), adminController.updateSystemConfig);

// Role Credentials & OTP
router.post('/role-credentials/otp', authenticate, authorize('system_admin'), otpLimiter, adminController.requestPasswordChangeOtp);
router.put('/role-credentials', authenticate, authorize('system_admin'), adminController.updateRoleCredentials);

// IMC Members Management
router.get('/imc-members', authenticate, authorize('system_admin'), adminController.getImcMembers);
router.post('/assign-imc', authenticate, authorize('system_admin'), adminController.assignImcRole);
router.post('/assign-role', authenticate, authorize('system_admin'), adminController.assignUserRole);
router.delete('/imc-members/:id', authenticate, authorize('system_admin'), adminController.removeImcRole);
router.post('/stop-imc', authenticate, authorize('system_admin'), adminController.stopImcAccess);

// Audit & Analytics
router.get('/audit-logs/actions', authenticate, authorize('system_admin'), adminController.getAuditActions);
router.get('/audit-logs/export', authenticate, authorize('system_admin'), adminController.exportAuditLogs);
router.get('/audit-logs', authenticate, authorize('system_admin'), adminController.getAuditLogs);
router.get('/role-audit', authenticate, authorize('system_admin'), adminController.getRoleAudit);

// Users Management
router.get('/users', authenticate, authorize('system_admin'), adminController.getAllUsers);
router.get('/users/:id/profile', authenticate, authorize('system_admin'), adminController.getUserProfile);
router.post('/users/:id/toggle-status', authenticate, authorize('system_admin'), adminController.toggleUserActiveStatus);

// Management Members
router.get('/management-members', authenticate, authorize('system_admin'), adminController.getManagementMembers);
router.delete('/management-members/:id', authenticate, authorize('system_admin'), adminController.removeManagementRole);

// Department Mapping, Category Feedback Mapping & Categories CRUD
router.get('/category-mappings', authenticate, authorize('system_admin'), adminController.getCategoryMappings);
router.post('/category-mappings', authenticate, authorize('system_admin'), adminController.mapCategoryFeedbackStaff);
router.delete('/category-mappings/:id', authenticate, authorize('system_admin'), adminController.removeCategoryFeedbackStaff);
router.post('/categories', authenticate, authorize('system_admin'), adminController.createCategory);
router.put('/categories/:id', authenticate, authorize('system_admin'), adminController.updateCategory);
router.delete('/categories/:id', authenticate, authorize('system_admin'), adminController.deleteOrArchiveCategory);
router.post('/categories/:id/restore', authenticate, authorize('system_admin'), adminController.restoreCategory);
router.post('/departments', authenticate, authorize('system_admin'), adminController.createDepartment);
router.delete('/departments/:id', authenticate, authorize('system_admin'), adminController.deleteDepartment);
router.post('/map-department-leader', authenticate, authorize('system_admin'), adminController.mapDepartmentLeader);
router.post('/remove-department-leader', authenticate, authorize('system_admin'), adminController.removeDepartmentLeader);
router.get('/department-reviewers', authenticate, authorize('system_admin'), adminController.getDepartmentReviewers);
router.post('/department-reviewers', authenticate, authorize('system_admin'), adminController.assignDepartmentReviewer);
router.delete('/department-reviewers/:id', authenticate, authorize('system_admin'), adminController.removeDepartmentReviewer);

// Department Groups (Smart My Team Grouping)
router.get('/department-groups', authenticate, authorize('system_admin'), adminController.getDepartmentGroups);
router.post('/department-groups', authenticate, authorize('system_admin'), adminController.createDepartmentGroup);
router.put('/department-groups/:id', authenticate, authorize('system_admin'), adminController.updateDepartmentGroup);
router.delete('/department-groups/:id', authenticate, authorize('system_admin'), adminController.deleteDepartmentGroup);

// Dynamic Letter Templates Management
router.get('/letter-templates', authenticate, authorize('system_admin'), letterTemplatesController.listAdminLetterTemplates);
router.post('/letter-templates', authenticate, authorize('system_admin'), letterTemplatesController.createLetterTemplate);
router.put('/letter-templates/:id', authenticate, authorize('system_admin'), letterTemplatesController.updateLetterTemplate);
router.post('/letter-templates/:id/deactivate', authenticate, authorize('system_admin'), letterTemplatesController.deactivateLetterTemplate);
router.post('/letter-templates/:id/restore', authenticate, authorize('system_admin'), letterTemplatesController.restoreLetterTemplate);
router.delete('/letter-templates/:id', authenticate, authorize('system_admin'), letterTemplatesController.deleteLetterTemplate);

// HRMS Webhook Logs
router.get('/webhooks/logs', authenticate, authorize('system_admin'), adminController.getWebhookLogs);

// System Health & Master Data
router.get('/system-admins', authenticate, authorize('system_admin'), adminController.getSystemAdmins);
router.delete('/system-admins/:id', authenticate, authorize('system_admin'), adminController.removeSystemAdminRole);
router.get('/system-health', authenticate, authorize('system_admin'), adminController.getSystemHealth);
router.get('/master-data', authenticate, authorize('system_admin'), adminController.getMasterData);
router.get('/communication-logs', authenticate, authorize('system_admin'), adminController.getCommunicationLogs);

module.exports = router;
