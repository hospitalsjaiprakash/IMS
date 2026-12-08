const { query, getClient } = require('../config/database');
const { auditLog } = require('../middleware/auth');
const { createNotification } = require('../utils/notifications');
const { sendEmail, templates } = require('../utils/emailService');
const { recordEvent, linkAttachmentsToEvent } = require('../utils/incidentEvents');
const { isPrivilegedRole } = require('../utils/accessControl');
const { getIncidentUrl } = require('../utils/qrCodeService');
const {
  getIstDateString,
  toIsoDateOnly,
  isFutureIstDateTime,
  formatIsoDateDisplay,
  formatTimeDisplay,
  isStrictImcConvenor,
  getActiveImcCommitteeRecipients
} = require('../utils/imcRecipients');

// Pre-department-feedback and terminal statuses where scheduling IMC meetings is blocked (F1.2 B)
const PRE_DEPT_FEEDBACK_STATUSES = new Set([
  'submitted',
  'with_hod',
  'with_hod_and_imc',
  'redirect_requested'
]);

const TERMINAL_INCIDENT_STATUSES = new Set([
  'resolved',
  'closed',
  'withdrawn',
  'locked'
]);

function normalizeTimeHHMM(raw) {
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const m = trimmed.match(/^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/);
  if (!m) return null;
  return `${m[1]}:${m[2]}`;
}

function formatTimeRange(startTime, endTime) {
  const s = formatTimeDisplay(startTime);
  const e = endTime ? formatTimeDisplay(endTime) : '';
  return e ? `${s} – ${e}` : s;
}

/**
 * Notify all active IMC Committee members (Email + In-App) about cancelled meetings.
 */
async function notifyCancelledMeetings(incident, cancelledMeetings, reason, cancelledByName) {
  if (!cancelledMeetings || cancelledMeetings.length === 0) return;
  const imcMembers = await getActiveImcCommitteeRecipients(query);
  for (const mtg of cancelledMeetings) {
    const dateDisplay = formatIsoDateDisplay(mtg.meeting_date);
    const timeDisplay = formatTimeRange(mtg.start_time, mtg.end_time);
    for (const member of imcMembers) {
      await createNotification(
        member.id,
        incident.id,
        `IMC Meeting #${mtg.meeting_number} Cancelled — ${incident.reference_id}`,
        `In-person IMC Committee Meeting #${mtg.meeting_number} (${dateDisplay}, ${timeDisplay} IST at ${mtg.venue}) for incident ${incident.reference_id} has been cancelled. Reason: "${reason}".`,
        'imc_meeting'
      ).catch(() => {});
      if (member.email) {
        sendEmail(
          member.email,
          templates.imcMeetingCancelled(incident, member, {
            meetingNumber: mtg.meeting_number,
            dateDisplay,
            timeDisplay,
            venue: mtg.venue,
            reason,
            cancelledByName
          })
        ).catch(() => {});
      }
    }
  }
}

/**
 * Automatically cancel any open (`scheduled` / `rescheduled`) IMC meetings when an
 * incident is Closed or Withdrawn. Runs inside caller's transaction client and returns
 * the list of cancelled meetings for post-commit notifications.
 */
async function autoCancelOpenMeetingsForIncident(clientOrPool, incidentId, actor, reason) {
  const runner = clientOrPool && clientOrPool.query ? clientOrPool : { query };
  const cleanReason = String(reason || 'Incident closed/withdrawn').trim();

  const openRes = await runner.query(
    `UPDATE imc_meetings
     SET status = 'cancelled',
         cancel_reason = $1,
         cancelled_by = $2,
         cancelled_at = NOW(),
         updated_at = NOW()
     WHERE incident_id = $3
       AND status IN ('scheduled', 'rescheduled')
     RETURNING *`,
    [cleanReason, actor?.id || null, incidentId]
  );

  for (const mtg of openRes.rows) {
    await recordEvent(runner, {
      incidentId,
      eventType: 'IMC_MEETING_CANCELLED',
      actor: actor || { full_name: 'System', role: 'system' },
      title: `IMC Committee Meeting #${mtg.meeting_number} Auto-Cancelled`,
      summary: `Meeting #${mtg.meeting_number} (${formatIsoDateDisplay(mtg.meeting_date)} at ${formatTimeDisplay(mtg.start_time)} IST) was automatically cancelled. Reason: "${cleanReason}"`,
      payload: {
        meetingId: mtg.id,
        meetingNumber: mtg.meeting_number,
        meetingDate: toIsoDateOnly(mtg.meeting_date),
        startTime: String(mtg.start_time || '').slice(0, 5),
        venue: mtg.venue,
        reason: cleanReason,
        autoCancelled: true
      }
    });
  }

  return openRes.rows;
}

// =============================================
// GET INCIDENT MEETINGS (Privileged Roles Only)
// =============================================
exports.getIncidentMeetings = async (req, res) => {
  try {
    if (!isPrivilegedRole(req.user)) {
      return res.status(403).json({ error: 'Access denied: IMC committee meetings are only visible to IMC Committee, Management, and System Admin.' });
    }
    const { id } = req.params;

    const result = await query(
      `SELECT m.*,
              u_sched.full_name AS scheduled_by_name,
              u_comp.full_name AS completed_by_name,
              u_canc.full_name AS cancelled_by_name,
              COALESCE(
                (
                  SELECT json_agg(
                    json_build_object(
                      'id', a.id,
                      'original_filename', a.original_filename,
                      'stored_filename', a.stored_filename,
                      'file_size', a.file_size,
                      'mime_type', a.mime_type,
                      'created_at', a.created_at
                    ) ORDER BY a.created_at ASC
                  )
                  FROM attachments a
                  WHERE a.meeting_id = m.id
                ),
                '[]'::json
              ) AS attachments
       FROM imc_meetings m
       LEFT JOIN users u_sched ON u_sched.id = m.scheduled_by
       LEFT JOIN users u_comp ON u_comp.id = m.completed_by
       LEFT JOIN users u_canc ON u_canc.id = m.cancelled_by
       WHERE m.incident_id = $1
       ORDER BY m.meeting_number ASC, m.created_at ASC`,
      [id]
    );

    res.json(result.rows);
  } catch (error) {
    console.error('[GET /incidents/:id/meetings] error:', error);
    res.status(500).json({ error: 'Failed to load IMC committee meetings.' });
  }
};

// =============================================
// GET UPCOMING IMC MEETINGS ACROSS ALL OPEN INCIDENTS (IMC Dashboard)
// =============================================
exports.getUpcomingImcMeetings = async (req, res) => {
  try {
    if (!isPrivilegedRole(req.user)) {
      return res.status(403).json({ error: 'Access denied: Upcoming IMC meetings are restricted to privileged roles.' });
    }

    const todayIst = getIstDateString();
    const result = await query(
      `SELECT m.*,
              i.reference_id,
              i.incident_category,
              i.incident_type,
              i.status AS incident_status,
              u_sched.full_name AS scheduled_by_name
       FROM imc_meetings m
       JOIN incidents i ON i.id = m.incident_id
       LEFT JOIN users u_sched ON u_sched.id = m.scheduled_by
       WHERE m.status IN ('scheduled', 'rescheduled')
         AND m.meeting_date >= $1::date
         AND i.status NOT IN ('resolved', 'closed', 'withdrawn', 'locked')
       ORDER BY m.meeting_date ASC, m.start_time ASC
       LIMIT 25`,
      [todayIst]
    );

    res.json(result.rows);
  } catch (error) {
    console.error('[GET /incidents/meetings/upcoming] error:', error);
    res.status(500).json({ error: 'Failed to load upcoming IMC meetings.' });
  }
};

// =============================================
// SCHEDULE OFFLINE IMC MEETING (Strictly IMC Lead / Convenor Only)
// =============================================
exports.scheduleMeeting = async (req, res) => {
  const client = await getClient();
  try {
    if (!isStrictImcConvenor(req.user)) {
      return res.status(403).json({ error: 'Only the IMC Lead / Convenor can schedule an offline IMC committee meeting.' });
    }

    const { id } = req.params;
    const meetingDateIso = toIsoDateOnly(req.body.meetingDate || req.body.meeting_date);
    const startTime = normalizeTimeHHMM(req.body.startTime || req.body.start_time);
    const rawEndTime = req.body.endTime || req.body.end_time;
    const endTime = rawEndTime && String(rawEndTime).trim() ? normalizeTimeHHMM(rawEndTime) : null;
    const venue = String(req.body.venue || '').trim();
    const agenda = String(req.body.agenda || '').trim();

    if (!meetingDateIso || !startTime || !venue || !agenda) {
      return res.status(400).json({ error: 'Meeting date, start time, venue, and agenda are all required.' });
    }
    if (rawEndTime && String(rawEndTime).trim() && !endTime) {
      return res.status(400).json({ error: 'Invalid end time format. Please use HH:MM (24-hour).' });
    }
    if (endTime && endTime <= startTime) {
      return res.status(400).json({ error: 'Meeting end time must be after the start time.' });
    }
    if (!isFutureIstDateTime(meetingDateIso, startTime)) {
      return res.status(400).json({ error: 'Meeting date and time must be in the future (IST).' });
    }

    await client.query('BEGIN');

    const incRes = await client.query('SELECT * FROM incidents WHERE id = $1 FOR UPDATE', [id]);
    if (!incRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Incident not found.' });
    }
    const incident = incRes.rows[0];

    if (TERMINAL_INCIDENT_STATUSES.has(incident.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Cannot schedule an IMC meeting on a closed, resolved, or withdrawn incident.' });
    }
    if (PRE_DEPT_FEEDBACK_STATUSES.has(incident.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: 'IMC committee meetings can only be scheduled after Department / Category feedback is complete.'
      });
    }

    const numRes = await client.query(
      'SELECT COALESCE(MAX(meeting_number), 0) + 1 AS next_num FROM imc_meetings WHERE incident_id = $1',
      [id]
    );
    const meetingNumber = parseInt(numRes.rows[0]?.next_num || '1', 10);

    const insertRes = await client.query(
      `INSERT INTO imc_meetings (
         incident_id, meeting_number, meeting_date, start_time, end_time,
         venue, agenda, status, scheduled_by, created_at, updated_at
       )
       VALUES ($1, $2, $3::date, $4::time, $5::time, $6, $7, 'scheduled', $8, NOW(), NOW())
       RETURNING *`,
      [id, meetingNumber, meetingDateIso, startTime, endTime, venue, agenda, req.user.id]
    );
    const meeting = insertRes.rows[0];

    const dateDisplay = formatIsoDateDisplay(meetingDateIso);
    const timeDisplay = formatTimeRange(startTime, endTime);

    await recordEvent(client, {
      incidentId: id,
      eventType: 'IMC_MEETING_SCHEDULED',
      actor: req.user,
      roundNo: meetingNumber,
      title: `IMC Committee Meeting #${meetingNumber} Scheduled`,
      summary: `Offline in-person meeting scheduled for ${dateDisplay} (${timeDisplay} IST) at ${venue}. Agenda: ${agenda}`,
      payload: {
        meetingId: meeting.id,
        meetingNumber,
        meetingDate: meetingDateIso,
        startTime,
        endTime,
        venue,
        agenda
      }
    });

    await client.query('COMMIT');

    // Notify ALL active IMC Committee members (live roster, including Convenor confirmation copy)
    const imcMembers = await getActiveImcCommitteeRecipients(query);
    const portalUrl = getIncidentUrl(id);
    for (const member of imcMembers) {
      await createNotification(
        member.id,
        id,
        `IMC Meeting #${meetingNumber} Scheduled — ${incident.reference_id}`,
        `In-person IMC Committee Meeting #${meetingNumber} for incident ${incident.reference_id} is scheduled on ${dateDisplay} (${timeDisplay} IST) at ${venue}. Agenda: ${agenda}`,
        'imc_meeting'
      ).catch(() => {});
      if (member.email) {
        sendEmail(
          member.email,
          templates.imcMeetingScheduled(
            incident,
            member,
            {
              meetingNumber,
              dateDisplay,
              startTimeDisplay: formatTimeDisplay(startTime),
              endTimeDisplay: endTime ? formatTimeDisplay(endTime) : '',
              venue,
              agenda
            },
            req.user.full_name || 'IMC Convenor',
            portalUrl
          )
        ).catch(() => {});
      }
    }

    await auditLog(req.user.id, 'IMC_MEETING_SCHEDULED', id, {
      meetingId: meeting.id,
      meetingNumber,
      meetingDate: meetingDateIso,
      startTime,
      endTime,
      venue
    }, req.ip);

    if (req.io) {
      req.io.emit('incident_updated', { id });
    }

    res.status(201).json({
      success: true,
      message: `IMC Committee Meeting #${meetingNumber} scheduled and all ${imcMembers.length} active IMC member(s) notified.`,
      meeting
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[POST /incidents/:id/meetings] error:', error);
    res.status(500).json({ error: error.message || 'Failed to schedule IMC meeting.' });
  } finally {
    client.release();
  }
};

// =============================================
// RESCHEDULE OFFLINE IMC MEETING (Strictly IMC Lead / Convenor Only)
// =============================================
exports.rescheduleMeeting = async (req, res) => {
  const client = await getClient();
  try {
    if (!isStrictImcConvenor(req.user)) {
      return res.status(403).json({ error: 'Only the IMC Lead / Convenor can reschedule an IMC committee meeting.' });
    }

    const { id, meetingId } = req.params;
    const meetingDateIso = toIsoDateOnly(req.body.meetingDate || req.body.meeting_date);
    const startTime = normalizeTimeHHMM(req.body.startTime || req.body.start_time);
    const rawEndTime = req.body.endTime || req.body.end_time;
    const endTime = rawEndTime && String(rawEndTime).trim() ? normalizeTimeHHMM(rawEndTime) : null;
    const venue = String(req.body.venue || '').trim();
    const agenda = String(req.body.agenda || '').trim();
    const reason = String(req.body.reason || '').trim() || null;

    if (!meetingDateIso || !startTime || !venue || !agenda) {
      return res.status(400).json({ error: 'Updated meeting date, start time, venue, and agenda are required.' });
    }
    if (rawEndTime && String(rawEndTime).trim() && !endTime) {
      return res.status(400).json({ error: 'Invalid end time format. Please use HH:MM (24-hour).' });
    }
    if (endTime && endTime <= startTime) {
      return res.status(400).json({ error: 'Meeting end time must be after the start time.' });
    }
    if (!isFutureIstDateTime(meetingDateIso, startTime)) {
      return res.status(400).json({ error: 'Rescheduled meeting date and time must be in the future (IST).' });
    }

    await client.query('BEGIN');

    const incRes = await client.query('SELECT * FROM incidents WHERE id = $1', [id]);
    if (!incRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Incident not found.' });
    }
    const incident = incRes.rows[0];
    if (TERMINAL_INCIDENT_STATUSES.has(incident.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Cannot reschedule meetings on a closed or withdrawn incident.' });
    }

    const existingRes = await client.query(
      'SELECT * FROM imc_meetings WHERE id = $1 AND incident_id = $2 FOR UPDATE',
      [meetingId, id]
    );
    if (!existingRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'IMC meeting not found.' });
    }
    const existing = existingRes.rows[0];
    if (!['scheduled', 'rescheduled'].includes(existing.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Cannot reschedule a meeting that is already ${existing.status}.` });
    }

    const oldDateIso = toIsoDateOnly(existing.meeting_date);
    const oldStart = String(existing.start_time || '').slice(0, 5);
    const oldEnd = existing.end_time ? String(existing.end_time).slice(0, 5) : null;

    const oldDetails = {
      meetingDate: oldDateIso,
      dateDisplay: formatIsoDateDisplay(oldDateIso),
      timeDisplay: formatTimeRange(oldStart, oldEnd),
      venue: existing.venue,
      agenda: existing.agenda
    };
    const newDetails = {
      meetingDate: meetingDateIso,
      dateDisplay: formatIsoDateDisplay(meetingDateIso),
      timeDisplay: formatTimeRange(startTime, endTime),
      venue,
      agenda
    };

    // Reset reminder_1d_sent_at so the 1-day-before reminder fires cleanly for the new date
    const updateRes = await client.query(
      `UPDATE imc_meetings
       SET meeting_date = $1::date,
           start_time = $2::time,
           end_time = $3::time,
           venue = $4,
           agenda = $5,
           status = 'rescheduled',
           reschedule_reason = $6,
           reminder_1d_sent_at = NULL,
           updated_at = NOW()
       WHERE id = $7
       RETURNING *`,
      [meetingDateIso, startTime, endTime, venue, agenda, reason, meetingId]
    );
    const updated = updateRes.rows[0];

    await recordEvent(client, {
      incidentId: id,
      eventType: 'IMC_MEETING_RESCHEDULED',
      actor: req.user,
      roundNo: existing.meeting_number,
      title: `IMC Committee Meeting #${existing.meeting_number} Rescheduled`,
      summary: `Moved from ${oldDetails.dateDisplay} (${oldDetails.timeDisplay} IST, ${oldDetails.venue}) → ${newDetails.dateDisplay} (${newDetails.timeDisplay} IST, ${newDetails.venue}).${reason ? ` Reason: "${reason}"` : ''}`,
      payload: {
        meetingId: updated.id,
        meetingNumber: existing.meeting_number,
        previous: oldDetails,
        updated: newDetails,
        reason
      }
    });

    await client.query('COMMIT');

    const imcMembers = await getActiveImcCommitteeRecipients(query);
    const portalUrl = getIncidentUrl(id);
    for (const member of imcMembers) {
      await createNotification(
        member.id,
        id,
        `IMC Meeting #${existing.meeting_number} Rescheduled — ${incident.reference_id}`,
        `IMC Meeting #${existing.meeting_number} for ${incident.reference_id} has been updated from ${oldDetails.dateDisplay} (${oldDetails.timeDisplay}, ${oldDetails.venue}) to ${newDetails.dateDisplay} (${newDetails.timeDisplay} IST, ${newDetails.venue}).${reason ? ` Reason: ${reason}` : ''}`,
        'imc_meeting'
      ).catch(() => {});
      if (member.email) {
        sendEmail(
          member.email,
          templates.imcMeetingRescheduled(incident, member, {
            meetingNumber: existing.meeting_number,
            oldDetails,
            newDetails,
            reason,
            updatedByName: req.user.full_name || 'IMC Convenor',
            portalUrl
          })
        ).catch(() => {});
      }
    }

    await auditLog(req.user.id, 'IMC_MEETING_RESCHEDULED', id, {
      meetingId: updated.id,
      meetingNumber: existing.meeting_number,
      oldDate: oldDateIso,
      newDate: meetingDateIso,
      reason
    }, req.ip);

    if (req.io) {
      req.io.emit('incident_updated', { id });
    }

    res.json({
      success: true,
      message: `IMC Committee Meeting #${existing.meeting_number} rescheduled and all active IMC members notified.`,
      meeting: updated
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[PUT /incidents/:id/meetings/:meetingId/reschedule] error:', error);
    res.status(500).json({ error: error.message || 'Failed to reschedule IMC meeting.' });
  } finally {
    client.release();
  }
};

// =============================================
// COMPLETE OFFLINE IMC MEETING WITH OPTIONAL MINUTES & FILES (Strictly Convenor Only)
// =============================================
exports.completeMeeting = async (req, res) => {
  const client = await getClient();
  try {
    if (!isStrictImcConvenor(req.user)) {
      return res.status(403).json({ error: 'Only the IMC Lead / Convenor can mark an IMC committee meeting as completed.' });
    }

    const { id, meetingId } = req.params;
    const meetingNotes = String(req.body.meetingNotes || req.body.meeting_notes || '').trim() || null;

    await client.query('BEGIN');

    const existingRes = await client.query(
      'SELECT * FROM imc_meetings WHERE id = $1 AND incident_id = $2 FOR UPDATE',
      [meetingId, id]
    );
    if (!existingRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'IMC meeting not found.' });
    }
    const existing = existingRes.rows[0];
    if (!['scheduled', 'rescheduled'].includes(existing.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Cannot complete a meeting that is already ${existing.status}.` });
    }

    const updateRes = await client.query(
      `UPDATE imc_meetings
       SET status = 'completed',
           meeting_notes = $1,
           completed_by = $2,
           completed_at = NOW(),
           updated_at = NOW()
       WHERE id = $3
       RETURNING *`,
      [meetingNotes, req.user.id, meetingId]
    );
    const updated = updateRes.rows[0];

    const uploadedFiles = Array.isArray(req.files) ? req.files.slice(0, 5) : [];
    const insertedAttIds = [];
    for (const file of uploadedFiles) {
      const attRes = await client.query(
        `INSERT INTO attachments (incident_id, uploader_id, stage, original_filename, stored_filename, file_size, mime_type, meeting_id)
         VALUES ($1, $2, 'imc_meeting_minutes', $3, $4, $5, $6, $7)
         RETURNING id`,
        [id, req.user.id, file.originalname, file.filename || file.key, file.size, file.mimetype, meetingId]
      );
      if (attRes.rows[0]?.id) insertedAttIds.push(attRes.rows[0].id);
    }

    const completedEvt = await recordEvent(client, {
      incidentId: id,
      eventType: 'IMC_MEETING_COMPLETED',
      actor: req.user,
      roundNo: existing.meeting_number,
      title: `IMC Committee Meeting #${existing.meeting_number} Completed`,
      summary: meetingNotes
        ? `Meeting #${existing.meeting_number} marked completed. Notes: ${meetingNotes}`
        : `Meeting #${existing.meeting_number} (${formatIsoDateDisplay(existing.meeting_date)} at ${existing.venue}) marked completed.`,
      payload: {
        meetingId: updated.id,
        meetingNumber: existing.meeting_number,
        meetingDate: toIsoDateOnly(existing.meeting_date),
        venue: existing.venue,
        meetingNotes,
        attachmentsCount: insertedAttIds.length
      }
    });

    if (insertedAttIds.length > 0) {
      await linkAttachmentsToEvent(client, completedEvt.id, insertedAttIds);
    }

    await client.query('COMMIT');

    await auditLog(req.user.id, 'IMC_MEETING_COMPLETED', id, {
      meetingId: updated.id,
      meetingNumber: existing.meeting_number,
      hasNotes: Boolean(meetingNotes),
      attachmentsCount: insertedAttIds.length
    }, req.ip);

    if (req.io) {
      req.io.emit('incident_updated', { id });
    }

    res.json({
      success: true,
      message: `IMC Committee Meeting #${existing.meeting_number} marked as completed.`,
      meeting: updated
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[POST /incidents/:id/meetings/:meetingId/complete] error:', error);
    res.status(500).json({ error: error.message || 'Failed to mark IMC meeting as completed.' });
  } finally {
    client.release();
  }
};

// =============================================
// CANCEL OFFLINE IMC MEETING (Strictly IMC Lead / Convenor Only)
// =============================================
exports.cancelMeeting = async (req, res) => {
  const client = await getClient();
  try {
    if (!isStrictImcConvenor(req.user)) {
      return res.status(403).json({ error: 'Only the IMC Lead / Convenor can cancel an IMC committee meeting.' });
    }

    const { id, meetingId } = req.params;
    const reason = String(req.body.reason || '').trim();
    if (!reason) {
      return res.status(400).json({ error: 'A cancellation reason is required.' });
    }

    await client.query('BEGIN');

    const incRes = await client.query('SELECT * FROM incidents WHERE id = $1', [id]);
    if (!incRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Incident not found.' });
    }
    const incident = incRes.rows[0];

    const existingRes = await client.query(
      'SELECT * FROM imc_meetings WHERE id = $1 AND incident_id = $2 FOR UPDATE',
      [meetingId, id]
    );
    if (!existingRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'IMC meeting not found.' });
    }
    const existing = existingRes.rows[0];
    if (!['scheduled', 'rescheduled'].includes(existing.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Cannot cancel a meeting that is already ${existing.status}.` });
    }

    const updateRes = await client.query(
      `UPDATE imc_meetings
       SET status = 'cancelled',
           cancel_reason = $1,
           cancelled_by = $2,
           cancelled_at = NOW(),
           updated_at = NOW()
       WHERE id = $3
       RETURNING *`,
      [reason, req.user.id, meetingId]
    );
    const updated = updateRes.rows[0];

    await recordEvent(client, {
      incidentId: id,
      eventType: 'IMC_MEETING_CANCELLED',
      actor: req.user,
      roundNo: existing.meeting_number,
      title: `IMC Committee Meeting #${existing.meeting_number} Cancelled`,
      summary: `Meeting #${existing.meeting_number} (${formatIsoDateDisplay(existing.meeting_date)} at ${existing.venue}) was cancelled. Reason: "${reason}"`,
      payload: {
        meetingId: updated.id,
        meetingNumber: existing.meeting_number,
        meetingDate: toIsoDateOnly(existing.meeting_date),
        venue: existing.venue,
        reason
      }
    });

    await client.query('COMMIT');

    await notifyCancelledMeetings(incident, [updated], reason, req.user.full_name || 'IMC Convenor');

    await auditLog(req.user.id, 'IMC_MEETING_CANCELLED', id, {
      meetingId: updated.id,
      meetingNumber: existing.meeting_number,
      reason
    }, req.ip);

    if (req.io) {
      req.io.emit('incident_updated', { id });
    }

    res.json({
      success: true,
      message: `IMC Committee Meeting #${existing.meeting_number} cancelled and all active IMC members notified.`,
      meeting: updated
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[POST /incidents/:id/meetings/:meetingId/cancel] error:', error);
    res.status(500).json({ error: error.message || 'Failed to cancel IMC meeting.' });
  } finally {
    client.release();
  }
};

exports.autoCancelOpenMeetingsForIncident = autoCancelOpenMeetingsForIncident;
exports.notifyCancelledMeetings = notifyCancelledMeetings;
