const { query, getClient } = require('../config/database');
const { auditLog } = require('../middleware/auth');
const { deleteFromR2, isR2Configured } = require('../config/s3');
const { createNotification } = require('../utils/notifications');
const { sendEmail, templates } = require('../utils/emailService');
const { isPrivilegedRole } = require('../utils/accessControl');
const { getImcMeetingsUrl } = require('../utils/qrCodeService');
const {
  getIstDateString,
  toIsoDateOnly,
  isFutureIstDateTime,
  formatIsoDateDisplay,
  formatTimeDisplay,
  isStrictImcConvenor,
  getActiveImcCommitteeRecipients
} = require('../utils/imcRecipients');

const MAX_MINUTES_FILES_PER_MEETING = 5;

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

function timeToMinutes(hhmm) {
  if (!hhmm) return 0;
  const [h, m] = String(hhmm).slice(0, 5).split(':').map((n) => parseInt(n, 10) || 0);
  return h * 60 + m;
}

function isMeetingAwaitingCompletion(mtg) {
  if (!mtg || !['scheduled', 'rescheduled'].includes(mtg.status)) return false;
  const dateIso = toIsoDateOnly(mtg.meeting_date);
  const startHHMM = String(mtg.start_time || '').slice(0, 5);
  if (!dateIso || !startHHMM) return false;
  return !isFutureIstDateTime(dateIso, startHHMM);
}

/**
 * Find other active (scheduled/rescheduled) meetings on the same date whose time range overlaps.
 * Treats an unspecified end_time as a 60-minute window for gentle overlap detection.
 */
async function findOverlappingMeetings(runner, meetingDateIso, startTime, endTime, excludeMeetingId = null) {
  const params = [meetingDateIso];
  let excludeClause = '';
  if (excludeMeetingId) {
    params.push(excludeMeetingId);
    excludeClause = `AND id <> $2`;
  }
  const existingRes = await runner.query(
    `SELECT id, meeting_ref, title, meeting_date, start_time, end_time, venue
     FROM imc_meetings
     WHERE status IN ('scheduled', 'rescheduled')
       AND meeting_date = $1::date
       ${excludeClause}
     ORDER BY start_time ASC`,
    params
  );

  const newStart = timeToMinutes(startTime);
  const newEnd = endTime ? timeToMinutes(endTime) : newStart + 60;

  return existingRes.rows.filter((row) => {
    const existStart = timeToMinutes(row.start_time);
    const existEnd = row.end_time ? timeToMinutes(row.end_time) : existStart + 60;
    return newStart < existEnd && existStart < newEnd;
  });
}

/**
 * Fetch a single meeting hydrated with user names and minutes attachments.
 */
async function fetchHydratedMeeting(runner, meetingId) {
  const res = await runner.query(
    `SELECT m.*,
            u_sched.full_name AS scheduled_by_name,
            u_upd.full_name AS updated_by_name,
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
                  AND a.stage = 'imc_meeting_minutes'
              ),
              '[]'::json
            ) AS attachments
     FROM imc_meetings m
     LEFT JOIN users u_sched ON u_sched.id = m.scheduled_by
     LEFT JOIN users u_upd ON u_upd.id = m.updated_by
     LEFT JOIN users u_comp ON u_comp.id = m.completed_by
     LEFT JOIN users u_canc ON u_canc.id = m.cancelled_by
     WHERE m.id = $1`,
    [meetingId]
  );
  if (!res.rows.length) return null;
  const row = res.rows[0];
  return {
    ...row,
    is_awaiting_completion: isMeetingAwaitingCompletion(row)
  };
}

/**
 * Cleanup newly uploaded files from R2 if a transaction fails after multer ran.
 */
async function cleanupUploadedFilesBestEffort(files) {
  const shouldCleanR2 =
    isR2Configured() &&
    (process.env.NODE_ENV !== 'test' || process.env.TEST_ALLOW_R2_UPLOAD === 'true');
  if (!shouldCleanR2 || !Array.isArray(files) || files.length === 0) return;
  for (const f of files) {
    const key = f?.filename || f?.key;
    if (key) {
      await deleteFromR2(key).catch(() => {});
    }
  }
}

// =============================================
// GET ALL GENERAL IMC MEETINGS (Privileged Roles Only)
// Supports ?status=upcoming|completed|cancelled|all and ?search=...
// =============================================
exports.listMeetings = async (req, res) => {
  try {
    if (!isPrivilegedRole(req.user)) {
      return res.status(403).json({
        error: 'Access denied: IMC committee meetings are only visible to IMC Committee, Management, and System Admin.'
      });
    }

    const statusFilter = String(req.query.status || 'all').trim().toLowerCase();
    const search = String(req.query.search || '').trim().toLowerCase();

    const result = await query(
      `SELECT m.*,
              u_sched.full_name AS scheduled_by_name,
              u_upd.full_name AS updated_by_name,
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
                    AND a.stage = 'imc_meeting_minutes'
                ),
                '[]'::json
              ) AS attachments
       FROM imc_meetings m
       LEFT JOIN users u_sched ON u_sched.id = m.scheduled_by
       LEFT JOIN users u_upd ON u_upd.id = m.updated_by
       LEFT JOIN users u_comp ON u_comp.id = m.completed_by
       LEFT JOIN users u_canc ON u_canc.id = m.cancelled_by
       ORDER BY m.meeting_date DESC, m.start_time DESC, m.created_at DESC`
    );

    const allMeetings = result.rows.map((row) => ({
      ...row,
      is_awaiting_completion: isMeetingAwaitingCompletion(row)
    }));

    const counts = {
      all: allMeetings.length,
      upcoming: 0,
      awaitingCompletion: 0,
      active: 0,
      completed: 0,
      cancelled: 0
    };

    for (const m of allMeetings) {
      if (['scheduled', 'rescheduled'].includes(m.status)) {
        counts.active += 1;
        if (m.is_awaiting_completion) counts.awaitingCompletion += 1;
        else counts.upcoming += 1;
      } else if (m.status === 'completed') {
        counts.completed += 1;
      } else if (m.status === 'cancelled') {
        counts.cancelled += 1;
      }
    }

    let filtered = allMeetings;
    if (statusFilter === 'upcoming' || statusFilter === 'active') {
      filtered = filtered.filter((m) => ['scheduled', 'rescheduled'].includes(m.status));
      // Sort active meetings: Awaiting Completion first, then soonest upcoming
      filtered.sort((a, b) => {
        if (a.is_awaiting_completion !== b.is_awaiting_completion) {
          return a.is_awaiting_completion ? -1 : 1;
        }
        const dateCmp = String(toIsoDateOnly(a.meeting_date) || '').localeCompare(String(toIsoDateOnly(b.meeting_date) || ''));
        if (dateCmp !== 0) return dateCmp;
        return String(a.start_time || '').localeCompare(String(b.start_time || ''));
      });
    } else if (statusFilter === 'completed') {
      filtered = filtered.filter((m) => m.status === 'completed');
    } else if (statusFilter === 'cancelled') {
      filtered = filtered.filter((m) => m.status === 'cancelled');
    }

    if (search) {
      filtered = filtered.filter((m) => {
        const hay = `${m.meeting_ref || ''} ${m.title || ''} ${m.venue || ''} ${m.agenda || ''} ${m.meeting_notes || ''}`.toLowerCase();
        return hay.includes(search);
      });
    }

    res.json({
      meetings: filtered,
      counts
    });
  } catch (error) {
    console.error('[GET /imc-meetings] error:', error);
    res.status(500).json({ error: 'Failed to load IMC committee meetings.' });
  }
};

// =============================================
// GET UPCOMING GENERAL IMC MEETINGS (IMC Dashboard Widget)
// =============================================
exports.getUpcomingImcMeetings = async (req, res) => {
  try {
    if (!isPrivilegedRole(req.user)) {
      return res.status(403).json({
        error: 'Access denied: Upcoming IMC meetings are restricted to privileged roles.'
      });
    }

    const todayIst = getIstDateString();
    const result = await query(
      `SELECT m.*,
              u_sched.full_name AS scheduled_by_name
       FROM imc_meetings m
       LEFT JOIN users u_sched ON u_sched.id = m.scheduled_by
       WHERE m.status IN ('scheduled', 'rescheduled')
         AND m.meeting_date >= $1::date
       ORDER BY m.meeting_date ASC, m.start_time ASC
       LIMIT 25`,
      [todayIst]
    );

    const rows = result.rows.map((row) => ({
      ...row,
      is_awaiting_completion: isMeetingAwaitingCompletion(row)
    }));

    res.json(rows);
  } catch (error) {
    console.error('[GET /imc-meetings/upcoming] error:', error);
    res.status(500).json({ error: 'Failed to load upcoming IMC meetings.' });
  }
};

// =============================================
// SCHEDULE GENERAL IMC MEETING (Strictly IMC Lead / Convenor Only)
// =============================================
exports.scheduleMeeting = async (req, res) => {
  const client = await getClient();
  try {
    if (!isStrictImcConvenor(req.user)) {
      return res.status(403).json({
        error: 'Only the IMC Lead / Convenor can schedule an offline IMC committee meeting.'
      });
    }

    const title = String(req.body.title || '').trim();
    const meetingDateIso = toIsoDateOnly(req.body.meetingDate || req.body.meeting_date);
    const startTime = normalizeTimeHHMM(req.body.startTime || req.body.start_time);
    const rawEndTime = req.body.endTime || req.body.end_time;
    const endTime = rawEndTime && String(rawEndTime).trim() ? normalizeTimeHHMM(rawEndTime) : null;
    const venue = String(req.body.venue || '').trim();
    const agenda = String(req.body.agenda || '').trim();

    if (!title || !meetingDateIso || !startTime || !venue || !agenda) {
      return res.status(400).json({
        error: 'Meeting title, date, start time, venue, and agenda are all required.'
      });
    }
    if (title.length > 200) {
      return res.status(400).json({ error: 'Meeting title must be 200 characters or fewer.' });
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

    const meetingYear = parseInt(meetingDateIso.slice(0, 4), 10);

    await client.query('BEGIN');

    // Serialize yearly reference numbering to prevent collisions under concurrent requests
    await client.query('SELECT pg_advisory_xact_lock($1)', [946000 + meetingYear]);

    const overlappingMeetings = await findOverlappingMeetings(client, meetingDateIso, startTime, endTime);

    const seqRes = await client.query(
      'SELECT COALESCE(MAX(seq_number), 0) + 1 AS next_seq FROM imc_meetings WHERE meeting_year = $1',
      [meetingYear]
    );
    const seqNumber = parseInt(seqRes.rows[0]?.next_seq || '1', 10);
    const meetingRef = `IMC/MTG/${meetingYear}/${String(seqNumber).padStart(3, '0')}`;

    const insertRes = await client.query(
      `INSERT INTO imc_meetings (
         meeting_ref, meeting_year, seq_number, title,
         meeting_date, start_time, end_time, venue, agenda,
         status, scheduled_by, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5::date, $6::time, $7::time, $8, $9, 'scheduled', $10, NOW(), NOW())
       RETURNING id`,
      [meetingRef, meetingYear, seqNumber, title, meetingDateIso, startTime, endTime, venue, agenda, req.user.id]
    );
    const meetingId = insertRes.rows[0].id;
    const meeting = await fetchHydratedMeeting(client, meetingId);

    await client.query('COMMIT');

    const dateDisplay = formatIsoDateDisplay(meetingDateIso);
    const timeDisplay = formatTimeRange(startTime, endTime);
    const portalUrl = getImcMeetingsUrl();

    // Notify ALL active IMC Committee members (live roster, including Convenor confirmation copy)
    const imcMembers = await getActiveImcCommitteeRecipients(query);
    for (const member of imcMembers) {
      await createNotification(
        member.id,
        null,
        `IMC Meeting Scheduled (${meetingRef}) — ${title}`,
        `In-person IMC Committee Meeting ${meetingRef} ("${title}") has been scheduled for ${dateDisplay} (${timeDisplay} IST) at ${venue}. Agenda: ${agenda}`,
        'imc_meeting'
      ).catch(() => {});

      if (member.email) {
        sendEmail(
          member.email,
          templates.imcMeetingScheduled(
            member,
            {
              meetingRef,
              title,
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

    await auditLog(req.user.id, 'IMC_MEETING_SCHEDULED', null, {
      meetingId: meeting.id,
      meetingRef,
      title,
      meetingDate: meetingDateIso,
      startTime,
      endTime,
      venue,
      notifiedCount: imcMembers.length,
      overlapCount: overlappingMeetings.length
    }, req.ip);

    if (req.io) {
      req.io.emit('imc_meetings_updated', { meetingId: meeting.id });
    }

    res.status(201).json({
      success: true,
      message: `IMC Committee Meeting ${meetingRef} scheduled and ${imcMembers.length} active IMC member(s) notified.`,
      meeting,
      overlappingMeetings
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[POST /imc-meetings] error:', error);
    res.status(500).json({ error: error.message || 'Failed to schedule IMC meeting.' });
  } finally {
    client.release();
  }
};

// =============================================
// RESCHEDULE OR EDIT GENERAL IMC MEETING (Strictly IMC Lead / Convenor Only)
// - Changing Date/Time/Venue -> status = 'rescheduled', resets 1-day reminder, notifies Old vs New
// - Changing only Title/Agenda -> keeps status as-is, notifies updated details
// =============================================
exports.updateOrRescheduleMeeting = async (req, res) => {
  const client = await getClient();
  try {
    if (!isStrictImcConvenor(req.user)) {
      return res.status(403).json({
        error: 'Only the IMC Lead / Convenor can edit or reschedule an IMC committee meeting.'
      });
    }

    const { meetingId } = req.params;
    const title = String(req.body.title || '').trim();
    const meetingDateIso = toIsoDateOnly(req.body.meetingDate || req.body.meeting_date);
    const startTime = normalizeTimeHHMM(req.body.startTime || req.body.start_time);
    const rawEndTime = req.body.endTime || req.body.end_time;
    const endTime = rawEndTime && String(rawEndTime).trim() ? normalizeTimeHHMM(rawEndTime) : null;
    const venue = String(req.body.venue || '').trim();
    const agenda = String(req.body.agenda || '').trim();
    const reason = String(req.body.reason || '').trim() || null;

    if (!title || !meetingDateIso || !startTime || !venue || !agenda) {
      return res.status(400).json({
        error: 'Meeting title, date, start time, venue, and agenda are all required.'
      });
    }
    if (title.length > 200) {
      return res.status(400).json({ error: 'Meeting title must be 200 characters or fewer.' });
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

    const existingRes = await client.query(
      'SELECT * FROM imc_meetings WHERE id = $1 FOR UPDATE',
      [meetingId]
    );
    if (!existingRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'IMC meeting not found.' });
    }
    const existing = existingRes.rows[0];
    if (!['scheduled', 'rescheduled'].includes(existing.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Cannot modify a meeting that is already ${existing.status}.` });
    }

    const oldDateIso = toIsoDateOnly(existing.meeting_date);
    const oldStart = String(existing.start_time || '').slice(0, 5);
    const oldEnd = existing.end_time ? String(existing.end_time).slice(0, 5) : null;

    const scheduleChanged =
      oldDateIso !== meetingDateIso ||
      oldStart !== startTime ||
      oldEnd !== endTime ||
      String(existing.venue || '').trim() !== venue;

    const detailsChanged =
      String(existing.title || '').trim() !== title ||
      String(existing.agenda || '').trim() !== agenda;

    if (!scheduleChanged && !detailsChanged) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'No changes were made to this meeting.' });
    }

    const overlappingMeetings = await findOverlappingMeetings(client, meetingDateIso, startTime, endTime, meetingId);

    const nextStatus = scheduleChanged ? 'rescheduled' : existing.status;
    const nextReminderSentAt = scheduleChanged ? null : existing.reminder_1d_sent_at;
    const nextRescheduleReason = reason !== null ? reason : existing.reschedule_reason;

    await client.query(
      `UPDATE imc_meetings
       SET title = $1,
           meeting_date = $2::date,
           start_time = $3::time,
           end_time = $4::time,
           venue = $5,
           agenda = $6,
           status = $7,
           reschedule_reason = $8,
           reminder_1d_sent_at = $9,
           updated_by = $10,
           updated_at = NOW()
       WHERE id = $11`,
      [
        title,
        meetingDateIso,
        startTime,
        endTime,
        venue,
        agenda,
        nextStatus,
        nextRescheduleReason,
        nextReminderSentAt,
        req.user.id,
        meetingId
      ]
    );

    const updated = await fetchHydratedMeeting(client, meetingId);
    await client.query('COMMIT');

    const oldDateDisplay = formatIsoDateDisplay(oldDateIso);
    const newDateDisplay = formatIsoDateDisplay(meetingDateIso);
    const oldTimeDisplay = formatTimeRange(existing.start_time, existing.end_time);
    const newTimeDisplay = formatTimeRange(startTime, endTime);
    const portalUrl = getImcMeetingsUrl();

    const notifTitle = scheduleChanged
      ? `IMC Meeting Rescheduled (${existing.meeting_ref}) — ${title}`
      : `IMC Meeting Details Updated (${existing.meeting_ref}) — ${title}`;

    const notifBody = scheduleChanged
      ? `IMC Committee Meeting ${existing.meeting_ref} ("${title}") moved from ${oldDateDisplay} (${oldTimeDisplay} IST, ${existing.venue}) to ${newDateDisplay} (${newTimeDisplay} IST, ${venue}).${reason ? ` Reason: "${reason}".` : ''}`
      : `IMC Committee Meeting ${existing.meeting_ref} ("${title}") on ${newDateDisplay} (${newTimeDisplay} IST at ${venue}) has updated details/agenda.${reason ? ` Note: "${reason}".` : ''}`;

    const imcMembers = await getActiveImcCommitteeRecipients(query);
    for (const member of imcMembers) {
      await createNotification(
        member.id,
        null,
        notifTitle,
        notifBody,
        'imc_meeting'
      ).catch(() => {});

      if (member.email) {
        sendEmail(
          member.email,
          templates.imcMeetingRescheduled(member, {
            meetingRef: existing.meeting_ref,
            scheduleChanged,
            oldDetails: {
              title: existing.title,
              dateDisplay: oldDateDisplay,
              timeDisplay: oldTimeDisplay,
              venue: existing.venue,
              agenda: existing.agenda
            },
            newDetails: {
              title,
              dateDisplay: newDateDisplay,
              timeDisplay: newTimeDisplay,
              venue,
              agenda
            },
            reason,
            updatedByName: req.user.full_name || 'IMC Convenor',
            portalUrl
          })
        ).catch(() => {});
      }
    }

    await auditLog(
      req.user.id,
      scheduleChanged ? 'IMC_MEETING_RESCHEDULED' : 'IMC_MEETING_UPDATED',
      null,
      {
        meetingId: updated.id,
        meetingRef: existing.meeting_ref,
        scheduleChanged,
        oldDate: oldDateIso,
        newDate: meetingDateIso,
        oldVenue: existing.venue,
        newVenue: venue,
        reason
      },
      req.ip
    );

    if (req.io) {
      req.io.emit('imc_meetings_updated', { meetingId: updated.id });
    }

    res.json({
      success: true,
      scheduleChanged,
      message: scheduleChanged
        ? `IMC Committee Meeting ${existing.meeting_ref} rescheduled and ${imcMembers.length} active IMC member(s) notified.`
        : `IMC Committee Meeting ${existing.meeting_ref} details updated and ${imcMembers.length} active IMC member(s) notified.`,
      meeting: updated,
      overlappingMeetings
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[PUT /imc-meetings/:meetingId] error:', error);
    res.status(500).json({ error: error.message || 'Failed to update IMC meeting.' });
  } finally {
    client.release();
  }
};

// =============================================
// COMPLETE GENERAL IMC MEETING WITH OPTIONAL MINUTES & FILES (Strictly Convenor Only)
// No notifications sent on completion (per user rule)
// =============================================
exports.completeMeeting = async (req, res) => {
  const client = await getClient();
  const uploadedFiles = Array.isArray(req.files) ? req.files : [];
  try {
    if (!isStrictImcConvenor(req.user)) {
      await cleanupUploadedFilesBestEffort(uploadedFiles);
      return res.status(403).json({
        error: 'Only the IMC Lead / Convenor can mark an IMC committee meeting as completed.'
      });
    }

    if (uploadedFiles.length > MAX_MINUTES_FILES_PER_MEETING) {
      await cleanupUploadedFilesBestEffort(uploadedFiles);
      return res.status(400).json({
        error: `You can upload at most ${MAX_MINUTES_FILES_PER_MEETING} minutes files per meeting.`
      });
    }

    const { meetingId } = req.params;
    const meetingNotes = String(req.body.meetingNotes || req.body.meeting_notes || '').trim() || null;

    await client.query('BEGIN');

    const existingRes = await client.query(
      'SELECT * FROM imc_meetings WHERE id = $1 FOR UPDATE',
      [meetingId]
    );
    if (!existingRes.rows.length) {
      await client.query('ROLLBACK');
      await cleanupUploadedFilesBestEffort(uploadedFiles);
      return res.status(404).json({ error: 'IMC meeting not found.' });
    }
    const existing = existingRes.rows[0];
    if (!['scheduled', 'rescheduled'].includes(existing.status)) {
      await client.query('ROLLBACK');
      await cleanupUploadedFilesBestEffort(uploadedFiles);
      return res.status(400).json({ error: `Cannot complete a meeting that is already ${existing.status}.` });
    }

    await client.query(
      `UPDATE imc_meetings
       SET status = 'completed',
           meeting_notes = $1,
           completed_by = $2,
           completed_at = NOW(),
           updated_by = $2,
           updated_at = NOW()
       WHERE id = $3`,
      [meetingNotes, req.user.id, meetingId]
    );

    for (const file of uploadedFiles) {
      await client.query(
        `INSERT INTO attachments (incident_id, uploader_id, stage, original_filename, stored_filename, file_size, mime_type, meeting_id)
         VALUES (NULL, $1, 'imc_meeting_minutes', $2, $3, $4, $5, $6)`,
        [req.user.id, file.originalname, file.filename || file.key, file.size, file.mimetype, meetingId]
      );
    }

    const updated = await fetchHydratedMeeting(client, meetingId);
    await client.query('COMMIT');

    await auditLog(req.user.id, 'IMC_MEETING_COMPLETED', null, {
      meetingId: updated.id,
      meetingRef: existing.meeting_ref,
      hasNotes: Boolean(meetingNotes),
      attachmentsCount: uploadedFiles.length
    }, req.ip);

    if (req.io) {
      req.io.emit('imc_meetings_updated', { meetingId: updated.id });
    }

    res.json({
      success: true,
      message: `IMC Committee Meeting ${existing.meeting_ref} marked as completed.`,
      meeting: updated
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    await cleanupUploadedFilesBestEffort(uploadedFiles);
    console.error('[POST /imc-meetings/:meetingId/complete] error:', error);
    res.status(500).json({ error: error.message || 'Failed to mark IMC meeting as completed.' });
  } finally {
    client.release();
  }
};

// =============================================
// POST-COMPLETION MINUTES UPDATE & FILE UPLOAD (Strictly Convenor Only)
// Allows editing notes and uploading more files (up to 5 total per meeting). No notifications sent.
// =============================================
exports.updateMeetingMinutes = async (req, res) => {
  const client = await getClient();
  const uploadedFiles = Array.isArray(req.files) ? req.files : [];
  try {
    if (!isStrictImcConvenor(req.user)) {
      await cleanupUploadedFilesBestEffort(uploadedFiles);
      return res.status(403).json({
        error: 'Only the IMC Lead / Convenor can update meeting minutes or upload minute files.'
      });
    }

    const { meetingId } = req.params;
    const hasNotesField =
      Object.prototype.hasOwnProperty.call(req.body, 'meetingNotes') ||
      Object.prototype.hasOwnProperty.call(req.body, 'meeting_notes');
    const meetingNotes = hasNotesField
      ? (String(req.body.meetingNotes ?? req.body.meeting_notes ?? '').trim() || null)
      : undefined;

    await client.query('BEGIN');

    const existingRes = await client.query(
      'SELECT * FROM imc_meetings WHERE id = $1 FOR UPDATE',
      [meetingId]
    );
    if (!existingRes.rows.length) {
      await client.query('ROLLBACK');
      await cleanupUploadedFilesBestEffort(uploadedFiles);
      return res.status(404).json({ error: 'IMC meeting not found.' });
    }
    const existing = existingRes.rows[0];
    if (existing.status !== 'completed') {
      await client.query('ROLLBACK');
      await cleanupUploadedFilesBestEffort(uploadedFiles);
      return res.status(400).json({ error: 'Minutes can only be edited on a completed meeting.' });
    }

    const existingAttRes = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM attachments WHERE meeting_id = $1 AND stage = 'imc_meeting_minutes'`,
      [meetingId]
    );
    const existingCount = existingAttRes.rows[0]?.cnt || 0;
    if (existingCount + uploadedFiles.length > MAX_MINUTES_FILES_PER_MEETING) {
      await client.query('ROLLBACK');
      await cleanupUploadedFilesBestEffort(uploadedFiles);
      const remaining = Math.max(0, MAX_MINUTES_FILES_PER_MEETING - existingCount);
      return res.status(400).json({
        error: `A meeting can have at most ${MAX_MINUTES_FILES_PER_MEETING} minutes files (${existingCount} already uploaded; you can add up to ${remaining} more).`
      });
    }

    const nextNotes = meetingNotes !== undefined ? meetingNotes : existing.meeting_notes;
    await client.query(
      `UPDATE imc_meetings
       SET meeting_notes = $1,
           updated_by = $2,
           updated_at = NOW()
       WHERE id = $3`,
      [nextNotes, req.user.id, meetingId]
    );

    for (const file of uploadedFiles) {
      await client.query(
        `INSERT INTO attachments (incident_id, uploader_id, stage, original_filename, stored_filename, file_size, mime_type, meeting_id)
         VALUES (NULL, $1, 'imc_meeting_minutes', $2, $3, $4, $5, $6)`,
        [req.user.id, file.originalname, file.filename || file.key, file.size, file.mimetype, meetingId]
      );
    }

    const updated = await fetchHydratedMeeting(client, meetingId);
    await client.query('COMMIT');

    await auditLog(req.user.id, 'IMC_MEETING_MINUTES_UPDATED', null, {
      meetingId: updated.id,
      meetingRef: existing.meeting_ref,
      notesUpdated: hasNotesField,
      filesAdded: uploadedFiles.length
    }, req.ip);

    if (req.io) {
      req.io.emit('imc_meetings_updated', { meetingId: updated.id });
    }

    res.json({
      success: true,
      message: `Meeting minutes saved for ${existing.meeting_ref}.`,
      meeting: updated
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    await cleanupUploadedFilesBestEffort(uploadedFiles);
    console.error('[PUT /imc-meetings/:meetingId/minutes] error:', error);
    res.status(500).json({ error: error.message || 'Failed to update meeting minutes.' });
  } finally {
    client.release();
  }
};

// =============================================
// REMOVE A MINUTES ATTACHMENT (Strictly Convenor Only, Audit Logged)
// =============================================
exports.deleteMeetingMinutesAttachment = async (req, res) => {
  const client = await getClient();
  try {
    if (!isStrictImcConvenor(req.user)) {
      return res.status(403).json({
        error: 'Only the IMC Lead / Convenor can remove meeting minutes files.'
      });
    }

    const { meetingId, attachmentId } = req.params;

    await client.query('BEGIN');

    const mtgRes = await client.query('SELECT * FROM imc_meetings WHERE id = $1 FOR UPDATE', [meetingId]);
    if (!mtgRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'IMC meeting not found.' });
    }
    const meetingRow = mtgRes.rows[0];

    const attRes = await client.query(
      `SELECT * FROM attachments WHERE id = $1 AND meeting_id = $2 AND stage = 'imc_meeting_minutes' FOR UPDATE`,
      [attachmentId, meetingId]
    );
    if (!attRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Minutes file not found for this meeting.' });
    }
    const att = attRes.rows[0];

    await client.query('DELETE FROM attachments WHERE id = $1', [attachmentId]);
    await client.query(
      'UPDATE imc_meetings SET updated_by = $1, updated_at = NOW() WHERE id = $2',
      [req.user.id, meetingId]
    );

    const updated = await fetchHydratedMeeting(client, meetingId);
    await client.query('COMMIT');

    // Best-effort R2 object deletion outside transaction
    const shouldDeleteR2 =
      isR2Configured() &&
      (process.env.NODE_ENV !== 'test' || process.env.TEST_ALLOW_R2_UPLOAD === 'true');
    if (shouldDeleteR2 && att.stored_filename) {
      await deleteFromR2(att.stored_filename).catch((err) => {
        console.warn('[IMC Meeting Minutes Delete R2 Warning]', err.message);
      });
    }

    await auditLog(req.user.id, 'IMC_MEETING_MINUTES_REMOVED', null, {
      meetingId: meetingRow.id,
      meetingRef: meetingRow.meeting_ref,
      attachmentId: att.id,
      filename: att.original_filename
    }, req.ip);

    if (req.io) {
      req.io.emit('imc_meetings_updated', { meetingId: meetingRow.id });
    }

    res.json({
      success: true,
      message: `Removed "${att.original_filename}" from ${meetingRow.meeting_ref}.`,
      meeting: updated
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[DELETE /imc-meetings/:meetingId/minutes/:attachmentId] error:', error);
    res.status(500).json({ error: error.message || 'Failed to remove minutes file.' });
  } finally {
    client.release();
  }
};

// =============================================
// CANCEL GENERAL IMC MEETING (Strictly IMC Lead / Convenor Only)
// =============================================
exports.cancelMeeting = async (req, res) => {
  const client = await getClient();
  try {
    if (!isStrictImcConvenor(req.user)) {
      return res.status(403).json({
        error: 'Only the IMC Lead / Convenor can cancel an IMC committee meeting.'
      });
    }

    const { meetingId } = req.params;
    const reason = String(req.body.reason || '').trim();
    if (!reason) {
      return res.status(400).json({ error: 'A cancellation reason is required.' });
    }

    await client.query('BEGIN');

    const existingRes = await client.query(
      'SELECT * FROM imc_meetings WHERE id = $1 FOR UPDATE',
      [meetingId]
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

    await client.query(
      `UPDATE imc_meetings
       SET status = 'cancelled',
           cancel_reason = $1,
           cancelled_by = $2,
           cancelled_at = NOW(),
           updated_by = $2,
           updated_at = NOW()
       WHERE id = $3`,
      [reason, req.user.id, meetingId]
    );

    const updated = await fetchHydratedMeeting(client, meetingId);
    await client.query('COMMIT');

    const dateDisplay = formatIsoDateDisplay(existing.meeting_date);
    const timeDisplay = formatTimeRange(existing.start_time, existing.end_time);
    const imcMembers = await getActiveImcCommitteeRecipients(query);

    for (const member of imcMembers) {
      await createNotification(
        member.id,
        null,
        `IMC Meeting Cancelled (${existing.meeting_ref}) — ${existing.title}`,
        `In-person IMC Committee Meeting ${existing.meeting_ref} ("${existing.title}", ${dateDisplay}, ${timeDisplay} IST at ${existing.venue}) has been cancelled. Reason: "${reason}".`,
        'imc_meeting'
      ).catch(() => {});

      if (member.email) {
        sendEmail(
          member.email,
          templates.imcMeetingCancelled(member, {
            meetingRef: existing.meeting_ref,
            title: existing.title,
            dateDisplay,
            timeDisplay,
            venue: existing.venue,
            reason,
            cancelledByName: req.user.full_name || 'IMC Convenor'
          })
        ).catch(() => {});
      }
    }

    await auditLog(req.user.id, 'IMC_MEETING_CANCELLED', null, {
      meetingId: updated.id,
      meetingRef: existing.meeting_ref,
      title: existing.title,
      reason,
      notifiedCount: imcMembers.length
    }, req.ip);

    if (req.io) {
      req.io.emit('imc_meetings_updated', { meetingId: updated.id });
    }

    res.json({
      success: true,
      message: `IMC Committee Meeting ${existing.meeting_ref} cancelled and ${imcMembers.length} active IMC member(s) notified.`,
      meeting: updated
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('[POST /imc-meetings/:meetingId/cancel] error:', error);
    res.status(500).json({ error: error.message || 'Failed to cancel IMC meeting.' });
  } finally {
    client.release();
  }
};
