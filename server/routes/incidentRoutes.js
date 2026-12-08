const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const incidentsController = require('../controllers/incidentsController');
const incidentWorkflowController = require('../controllers/incidentWorkflowController');
const incidentActionsController = require('../controllers/incidentActionsController');
const incidentLettersController = require('../controllers/incidentLettersController');
const incidentTrainersController = require('../controllers/incidentTrainersController');
const incidentMeetingsController = require('../controllers/incidentMeetingsController');
const { setUploadStage, uploadIncidentAttachments } = require('../middleware/upload');

// Base list, create, stats, export
router.get('/', authenticate, incidentsController.getIncidents);
router.post('/', authenticate, setUploadStage('submission'), uploadIncidentAttachments, incidentsController.createIncident);
router.get('/stats', authenticate, incidentsController.getDashboardStats);
router.get('/export', authenticate, incidentsController.exportIncidents);
router.get('/meetings/upcoming', authenticate, authorize('imc', 'head_management', 'system_admin'), incidentMeetingsController.getUpcomingImcMeetings);
router.get('/:id', authenticate, incidentsController.getIncident);

// Employee & Category Reviewer actions (strictly isolated to active Staff/Employee view)
router.put('/:id', authenticate, authorize('employee'), incidentActionsController.updateIncident);
router.post('/:id/withdraw', authenticate, authorize('employee'), incidentsController.withdrawIncident);
router.post('/:id/hod-feedback', authenticate, authorize('employee'), setUploadStage('hod_feedback'), uploadIncidentAttachments, incidentWorkflowController.submitHodFeedback);
router.post('/:id/request-redirect', authenticate, authorize('employee'), incidentActionsController.requestRedirect);

// Feedback edit
router.put('/:id/feedback', authenticate, authorize('hod', 'employee', 'imc', 'head_management', 'system_admin'), incidentActionsController.editFeedback);

// IMC & Admin actions
router.post('/:id/claim', authenticate, authorize('imc', 'system_admin'), incidentWorkflowController.claimIncident);
router.post('/:id/imc-feedback', authenticate, authorize('imc', 'system_admin'), setUploadStage('imc_feedback'), uploadIncidentAttachments, incidentWorkflowController.submitImcFeedback);
router.post('/:id/involve-departments', authenticate, authorize('imc', 'system_admin'), incidentWorkflowController.involveDepartments);
router.post('/:id/approve-redirect', authenticate, authorize('imc', 'system_admin'), incidentActionsController.approveRedirect);
router.post('/:id/reject-redirect', authenticate, authorize('imc', 'system_admin'), incidentActionsController.rejectRedirect);
router.post('/:id/verify-training', authenticate, authorize('imc', 'system_admin', 'hod'), incidentActionsController.verifyTraining);
router.post('/:id/verify-employee-training', authenticate, authorize('imc', 'system_admin', 'hod'), incidentActionsController.verifyEmployeeTraining);
router.post('/:id/report', authenticate, authorize('imc', 'system_admin'), setUploadStage('imc_report'), uploadIncidentAttachments, incidentWorkflowController.generateImcReport);
router.post('/:id/close', authenticate, authorize('imc', 'system_admin'), incidentWorkflowController.closeIncident);

// Investigator workflow
router.post('/:id/assign-investigator', authenticate, authorize('imc', 'system_admin'), incidentWorkflowController.assignInvestigator);
router.post('/:id/investigator-report', authenticate, authorize('imc', 'system_admin', 'employee', 'hod'), setUploadStage('investigator_report'), uploadIncidentAttachments, incidentWorkflowController.submitInvestigatorReport);
router.post('/:id/reject-investigator-report', authenticate, authorize('imc', 'system_admin'), incidentWorkflowController.rejectInvestigatorReport);

// Escalation, reminders & reopen
router.post('/:id/escalate-priority', authenticate, authorize('imc'), incidentActionsController.escalatePriority);
router.post('/:id/remind-hod', authenticate, authorize('imc', 'head_management'), incidentActionsController.remindHod);
router.post('/:id/reopen', authenticate, authorize('head_management', 'imc', 'system_admin'), incidentWorkflowController.reopenIncident);

// Management action (Governance decision)
router.post('/:id/management-action', authenticate, authorize('head_management', 'system_admin'), setUploadStage('md_decision'), uploadIncidentAttachments, incidentWorkflowController.submitManagementAction);

// Formal Letter Workflow
router.get('/:id/letters', authenticate, incidentLettersController.getIncidentLetters);
router.get('/:id/letters/defaults', authenticate, authorize('imc', 'head_management', 'system_admin'), incidentLettersController.getLetterTemplateDefaults);
router.get('/:id/letters/:letterId/pdf', authenticate, incidentLettersController.getLetterPdf);
router.post('/:id/letters/draft', authenticate, authorize('imc', 'system_admin'), incidentLettersController.saveLetterDraft);
router.delete('/:id/letters/:letterId', authenticate, authorize('imc', 'system_admin'), incidentLettersController.deleteLetterDraft);
router.post('/:id/letters/submit-to-management', authenticate, authorize('imc', 'system_admin'), incidentLettersController.submitLettersToManagement);
router.post('/:id/letters/management-decision', authenticate, authorize('head_management', 'system_admin'), incidentLettersController.submitManagementLetterDecision);
router.post('/:id/letters/:letterId/followup/submit', authenticate, setUploadStage('letter_followup_evidence'), uploadIncidentAttachments, incidentLettersController.submitLetterFollowupEvidence);
router.post('/:id/letters/:letterId/followup/verify', authenticate, authorize('imc', 'system_admin'), incidentLettersController.imcVerifyLetterFollowup);
router.put('/:id/letters/:letterId/followup/deadline', authenticate, authorize('imc'), incidentLettersController.modifyLetterFollowupDeadline);
router.post('/:id/letters/followup/management-close', authenticate, authorize('head_management', 'system_admin'), incidentLettersController.managementCloseLetterFollowups);

// Trainer & Training Workflow
router.get('/trainers/my-assignments', authenticate, incidentTrainersController.getMyTrainingAssignments);
router.get('/:id/trainers', authenticate, incidentTrainersController.getIncidentTrainers);
router.post('/:id/trainers/assign', authenticate, authorize('imc', 'system_admin'), incidentTrainersController.assignTrainer);
router.post('/:id/trainers/submit-report', authenticate, setUploadStage('trainer_report'), uploadIncidentAttachments, incidentTrainersController.submitTrainerReport);
router.post('/:id/trainers/imc-verify', authenticate, authorize('imc', 'system_admin'), incidentTrainersController.imcVerifyTraining);
router.put('/:id/trainers/:assignmentId/deadline', authenticate, authorize('imc'), incidentTrainersController.modifyTrainerDeadline);
router.post('/:id/trainers/management-close', authenticate, authorize('head_management', 'system_admin'), incidentTrainersController.managementCloseTraining);

// Offline IMC Committee Meetings Workflow (Privileged view; strictly IMC Convenor for mutations)
router.get('/:id/meetings', authenticate, authorize('imc', 'head_management', 'system_admin'), incidentMeetingsController.getIncidentMeetings);
router.post('/:id/meetings', authenticate, authorize('imc'), incidentMeetingsController.scheduleMeeting);
router.put('/:id/meetings/:meetingId/reschedule', authenticate, authorize('imc'), incidentMeetingsController.rescheduleMeeting);
router.post('/:id/meetings/:meetingId/complete', authenticate, authorize('imc'), setUploadStage('imc_meeting_minutes'), uploadIncidentAttachments, incidentMeetingsController.completeMeeting);
router.post('/:id/meetings/:meetingId/cancel', authenticate, authorize('imc'), incidentMeetingsController.cancelMeeting);

module.exports = router;
