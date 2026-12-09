const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middleware/auth');
const { uploadIncidentAttachments, setUploadStage } = require('../middleware/upload');
const incidentMeetingsController = require('../controllers/incidentMeetingsController');

// Privileged read access: IMC Committee, Executive Management, System Admin
router.get('/', authenticate, authorize('imc', 'head_management', 'system_admin'), incidentMeetingsController.listMeetings);
router.get('/upcoming', authenticate, authorize('imc', 'head_management', 'system_admin'), incidentMeetingsController.getUpcomingImcMeetings);

// Strictly IMC Lead / Convenor write access (enforced inside controller with isStrictImcConvenor)
router.post('/', authenticate, authorize('imc'), incidentMeetingsController.scheduleMeeting);
router.put('/:meetingId', authenticate, authorize('imc'), incidentMeetingsController.updateOrRescheduleMeeting);
router.post('/:meetingId/complete', authenticate, authorize('imc'), setUploadStage('imc_meeting_minutes'), uploadIncidentAttachments, incidentMeetingsController.completeMeeting);
router.put('/:meetingId/minutes', authenticate, authorize('imc'), setUploadStage('imc_meeting_minutes'), uploadIncidentAttachments, incidentMeetingsController.updateMeetingMinutes);
router.delete('/:meetingId/minutes/:attachmentId', authenticate, authorize('imc'), incidentMeetingsController.deleteMeetingMinutesAttachment);
router.post('/:meetingId/cancel', authenticate, authorize('imc'), incidentMeetingsController.cancelMeeting);

module.exports = router;
