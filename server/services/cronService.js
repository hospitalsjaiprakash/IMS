const cron = require('node-cron');
const { query } = require('../config/database');
const { sendEmail, templates } = require('../utils/emailService');
const { getRuntimeSystemConfig } = require('../utils/systemConfigCache');
const { createNotification } = require('../utils/notifications');
const { recordEvent } = require('../utils/incidentEvents');
const { getIncidentUrl } = require('../utils/qrCodeService');
const {
  getIstDateString,
  toIsoDateOnly,
  addDaysToIsoDate,
  diffIsoDays,
  formatIsoDateDisplay,
  formatTimeDisplay,
  getActiveImcConvenorRecipients,
  getActiveImcCommitteeRecipients
} = require('../utils/imcRecipients');

const isEscalationsEnabled = () =>
  String(process.env.ESCALATIONS_ENABLED || 'true').toLowerCase() !== 'false';

async function processHodEscalations() {
  if (!isEscalationsEnabled()) {
    return;
  }
  console.log('[CRON] Starting Category/Department Escalation check...');
  try {
    // 1. Fetch thresholds from runtime system config
    const cfg = await getRuntimeSystemConfig(true);

    const reminder1 = cfg.hod_reminder_1_days || 5;
    const reminder2 = cfg.hod_reminder_2_days || 7;
    const escalation1 = cfg.hod_escalation_1_days || 14;
    const escalation2 = cfg.hod_escalation_2_days || 21;
    const escalation3 = cfg.hod_escalation_3_days || 28;
    const imcFeedbackDays = cfg.imc_feedback_days || 7;
    const mgmtFeedbackDays = cfg.mgmt_feedback_days || 7;
    const autoReminderDays = cfg.auto_reminder_days || 2;

    const thresholds = [
      { day: escalation3, level: 'esc3' },
      { day: escalation2, level: 'esc2' },
      { day: escalation1, level: 'esc1' },
      { day: reminder2, level: 'rem2' },
      { day: reminder1, level: 'rem1' }
    ].sort((a, b) => b.day - a.day); // Check highest threshold first

    // 2. Fetch pending incidents via active category reviewer mappings
    const incidentsRes = await query(`
      SELECT DISTINCT
        i.id as incident_id,
        i.reference_id,
        i.incident_type,
        i.severity,
        i.last_reminder_day,
        i.reminder_last_sent,
        FLOOR(EXTRACT(EPOCH FROM (NOW() - i.created_at)) / 86400)::int as days_elapsed,
        CASE WHEN i.reminder_last_sent IS NULL THEN NULL
             ELSE FLOOR(EXTRACT(EPOCH FROM (NOW() - i.reminder_last_sent)) / 86400)::int
        END as days_since_last_reminder,
        ic.name as scope_name,
        u.id as reviewer_id,
        u.email as reviewer_email,
        u.full_name as reviewer_name
      FROM incidents i
      JOIN incident_category_links icl ON i.id = icl.incident_id
      JOIN incident_categories ic ON ic.id = icl.category_id AND ic.is_active = TRUE
      JOIN category_feedback_assignees cfa ON cfa.category_id = ic.id AND cfa.is_active = TRUE
      JOIN users u ON u.id = cfa.user_id AND u.is_active = TRUE
      WHERE i.status IN ('with_hod', 'with_hod_and_imc')
        AND NOT EXISTS (
          SELECT 1 FROM feedbacks f
          WHERE f.incident_id = i.id
            AND f.role = 'hod'
            AND (f.category_id = ic.id OR f.author_id = u.id)
        )
    `);

    const updatedIncidents = new Map();
    const recurringReminderIncidentIds = new Set();

    // 3. Process each pending reviewer assignment
    for (const row of incidentsRes.rows) {
      const {
        incident_id, reference_id, incident_type, severity,
        last_reminder_day, reminder_last_sent, days_elapsed,
        days_since_last_reminder, reviewer_id, reviewer_email,
        reviewer_name, scope_name
      } = row;

      let matchedThreshold = null;
      for (const t of thresholds) {
        if (days_elapsed >= t.day && (last_reminder_day || 0) < t.day) {
          matchedThreshold = t;
          break;
        }
      }

      if (matchedThreshold) {
        let subject = '';
        let message = '';
        let notifyImc = false;
        let notifyMgmt = false;

        switch (matchedThreshold.level) {
          case 'rem1':
            subject = `Reminder: Pending Feedback for Incident ${reference_id}`;
            message = `Dear ${reviewer_name},\n\nYou have ${Math.max(1, reminder2 - days_elapsed)} day(s) left to provide feedback on incident ${reference_id} (${scope_name}). Please submit your feedback.`;
            break;
          case 'rem2':
            subject = `ACTION REQUIRED: Last Day for Feedback on ${reference_id}`;
            message = `Dear ${reviewer_name},\n\nToday is the LAST DAY to provide feedback on incident ${reference_id} (${scope_name}).`;
            break;
          case 'esc1':
            subject = `Overdue Feedback: Incident ${reference_id}`;
            message = `Dear ${reviewer_name},\n\nYour feedback for incident ${reference_id} (${scope_name}) is overdue (${days_elapsed} days elapsed).`;
            break;
          case 'esc2':
            subject = `ESCALATION: Incident ${reference_id} feedback pending for ${days_elapsed} days`;
            message = `Dear ${reviewer_name},\n\nIncident ${reference_id} (${scope_name}) has been pending your feedback for ${days_elapsed} days.\n\nThis incident has been escalated to the IMC.`;
            notifyImc = true;
            break;
          case 'esc3':
            subject = `URGENT ESCALATION: Incident ${reference_id} feedback pending for ${days_elapsed} days`;
            message = `Dear ${reviewer_name},\n\nIncident ${reference_id} (${scope_name}) has been pending your feedback for ${days_elapsed} days.\n\nThis incident has been escalated to Management and the IMC.`;
            notifyImc = true;
            notifyMgmt = true;
            break;
        }

        await query(
          `INSERT INTO notifications (user_id, incident_id, title, message, type) VALUES ($1, $2, $3, $4, 'reminder')`,
          [reviewer_id, incident_id, subject, message]
        );
        if (reviewer_email) {
          const emailData = matchedThreshold.level === 'rem1'
            ? templates.hodSlaReminder({ reference_id, incident_type, severity }, { full_name: reviewer_name }, days_elapsed, reminder2)
            : templates.genericAlert(subject, message, reviewer_name);
          sendEmail(reviewer_email, emailData).catch(err => console.error('Email failed:', err));
        }

        if (!updatedIncidents.has(incident_id)) {
          updatedIncidents.set(incident_id, {
            day: matchedThreshold.day,
            subject,
            reference_id,
            scope_name,
            notifyImc,
            notifyMgmt
          });
        }
      } else if (
        days_elapsed >= reminder1 &&
        (reminder_last_sent === null || days_since_last_reminder >= autoReminderDays)
      ) {
        const subject = `Automated Reminder: Pending Feedback for Incident ${reference_id}`;
        const message = `Dear ${reviewer_name},\n\nIncident ${reference_id} (${scope_name}) is still awaiting your feedback (${days_elapsed} days elapsed). Please review and submit your feedback.`;
        await query(
          `INSERT INTO notifications (user_id, incident_id, title, message, type) VALUES ($1, $2, $3, $4, 'reminder')`,
          [reviewer_id, incident_id, subject, message]
        );
        if (reviewer_email) {
          sendEmail(reviewer_email, templates.genericAlert(subject, message, reviewer_name)).catch(err => console.error('Email failed:', err));
        }
        recurringReminderIncidentIds.add(incident_id);
      }
    }

    for (const [incident_id, meta] of updatedIncidents.entries()) {
      const escMsg = `Assigned reviewer for ${meta.scope_name} has not provided feedback on ${meta.reference_id} for ${meta.day}+ days.`;
      if (meta.notifyImc) {
        const { recipients: convenors, isFallbackToAdmin } = await getActiveImcConvenorRecipients(query);
        const prefix = isFallbackToAdmin ? '[Fallback: No Active IMC Convenor] ' : '';
        for (const u of convenors) {
          await query(`INSERT INTO notifications (user_id, incident_id, title, message, type) VALUES ($1, $2, $3, $4, 'escalation')`,
            [u.id, incident_id, `${prefix}${meta.subject}`, escMsg]);
          if (u.email) {
            sendEmail(u.email, templates.genericAlert(`${prefix}${meta.subject}`, escMsg, u.full_name)).catch(console.error);
          }
        }
      }

      if (meta.notifyMgmt) {
        const mgmtRes = await query(`SELECT id, email, full_name FROM users WHERE (role = 'head_management' OR is_management_member = TRUE) AND is_active = TRUE`);
        for (const u of mgmtRes.rows) {
          await query(`INSERT INTO notifications (user_id, incident_id, title, message, type) VALUES ($1, $2, $3, $4, 'escalation')`,
            [u.id, incident_id, meta.subject, escMsg]);
          if (u.email) {
            sendEmail(u.email, templates.genericAlert(meta.subject, escMsg, u.full_name)).catch(console.error);
          }
        }
      }

      await query(`UPDATE incidents SET last_reminder_day = $1, reminder_last_sent = NOW() WHERE id = $2`, [meta.day, incident_id]);
      recurringReminderIncidentIds.delete(incident_id);
    }

    for (const incident_id of recurringReminderIncidentIds) {
      await query(`UPDATE incidents SET reminder_last_sent = NOW() WHERE id = $1`, [incident_id]);
    }

    // 4. Enforce IMC Feedback Time Limit (imc_feedback_days) with auto_reminder_days frequency
    const overdueImcRes = await query(`
      SELECT
        i.id as incident_id,
        i.reference_id,
        i.incident_type,
        i.severity,
        FLOOR(EXTRACT(EPOCH FROM (NOW() - COALESCE(
          (SELECT MAX(f.created_at) FROM feedbacks f WHERE f.incident_id = i.id AND f.role IN ('hod', 'investigator')),
          i.created_at
        ))) / 86400)::int as stage_days_elapsed,
        CASE WHEN i.reminder_last_sent IS NULL THEN NULL
             ELSE FLOOR(EXTRACT(EPOCH FROM (NOW() - i.reminder_last_sent)) / 86400)::int
        END as days_since_last_reminder
      FROM incidents i
      WHERE i.status IN ('with_imc', 'with_imc_review')
    `);

    const overdueImcIncidents = overdueImcRes.rows.filter(
      (r) => r.stage_days_elapsed >= imcFeedbackDays &&
        (r.days_since_last_reminder === null || r.days_since_last_reminder >= autoReminderDays)
    );

    if (overdueImcIncidents.length > 0) {
      const { recipients: convenors, isFallbackToAdmin } = await getActiveImcConvenorRecipients(query);
      const prefix = isFallbackToAdmin ? '[Fallback: No Active IMC Convenor] ' : '';
      for (const inc of overdueImcIncidents) {
        const subject = `${prefix}Overdue IMC Review: Incident ${inc.reference_id}`;
        const msg = `Incident ${inc.reference_id} has been awaiting IMC assessment for ${inc.stage_days_elapsed} days (limit: ${imcFeedbackDays} days). Please complete the IMC review.`;
        for (const u of convenors) {
          await query(
            `INSERT INTO notifications (user_id, incident_id, title, message, type) VALUES ($1, $2, $3, $4, 'reminder')`,
            [u.id, inc.incident_id, subject, msg]
          );
          if (u.email) {
            sendEmail(u.email, templates.genericAlert(subject, msg, u.full_name)).catch(() => {});
          }
        }
        await query(`UPDATE incidents SET reminder_last_sent = NOW() WHERE id = $1`, [inc.incident_id]);
      }
    }

    // 5. Enforce Management Feedback Time Limit (mgmt_feedback_days) with auto_reminder_days frequency
    const overdueMgmtRes = await query(`
      SELECT
        i.id as incident_id,
        i.reference_id,
        i.incident_type,
        i.severity,
        FLOOR(EXTRACT(EPOCH FROM (NOW() - COALESCE(
          (SELECT MAX(f.created_at) FROM feedbacks f WHERE f.incident_id = i.id AND f.role = 'imc'),
          i.updated_at,
          i.created_at
        ))) / 86400)::int as stage_days_elapsed,
        CASE WHEN i.reminder_last_sent IS NULL THEN NULL
             ELSE FLOOR(EXTRACT(EPOCH FROM (NOW() - i.reminder_last_sent)) / 86400)::int
        END as days_since_last_reminder
      FROM incidents i
      WHERE i.status IN ('with_head_management', 'pending_management_letter_approval')
    `);

    const overdueMgmtIncidents = overdueMgmtRes.rows.filter(
      (r) => r.stage_days_elapsed >= mgmtFeedbackDays &&
        (r.days_since_last_reminder === null || r.days_since_last_reminder >= autoReminderDays)
    );

    if (overdueMgmtIncidents.length > 0) {
      const mgmtUsersRes = await query(
        `SELECT id, email, full_name FROM users WHERE (role = 'head_management' OR is_management_member = TRUE) AND is_active = TRUE`
      );
      for (const inc of overdueMgmtIncidents) {
        const subject = `Overdue Management Action: Incident ${inc.reference_id}`;
        const msg = `Incident ${inc.reference_id} has been awaiting Executive Management action for ${inc.stage_days_elapsed} days (limit: ${mgmtFeedbackDays} days). Please review and record a decision.`;
        for (const u of mgmtUsersRes.rows) {
          await query(
            `INSERT INTO notifications (user_id, incident_id, title, message, type) VALUES ($1, $2, $3, $4, 'reminder')`,
            [u.id, inc.incident_id, subject, msg]
          );
          if (u.email) {
            sendEmail(u.email, templates.genericAlert(subject, msg, u.full_name)).catch(() => {});
          }
        }
        await query(`UPDATE incidents SET reminder_last_sent = NOW() WHERE id = $1`, [inc.incident_id]);
      }
    }
  } catch (error) {
    console.error('[CRON] Error processing escalations:', error);
  }
}

/**
 * Automatically escalate incidents pending resolution for more than 21 days
 */
async function checkAndAutoEscalate21Days() {
  if (!isEscalationsEnabled()) {
    return;
  }
  try {
    const overdueRes = await query(`
      SELECT
        i.id,
        i.reference_id,
        i.incident_type,
        i.severity,
        i.status,
        FLOOR(EXTRACT(EPOCH FROM (NOW() - i.created_at)) / 86400)::int as days_elapsed
      FROM incidents i
      WHERE i.status NOT IN ('resolved', 'closed', 'withdrawn')
        AND i.priority_escalated_at IS NULL
        AND (NOW() - i.created_at) >= INTERVAL '21 days'
    `);

    for (const inc of overdueRes.rows) {
      await query(`
        UPDATE incidents
        SET priority_escalated_by = 'Automated System (21+ Days Overdue)',
            priority_escalated_at = NOW(),
            updated_at = NOW()
        WHERE id = $1
      `, [inc.id]);

      const reviewersRes = await query(`
        SELECT DISTINCT u.id, u.email, u.full_name
        FROM incident_category_links icl
        JOIN incident_categories ic ON ic.id = icl.category_id AND ic.is_active = TRUE
        JOIN category_feedback_assignees cfa ON cfa.category_id = icl.category_id AND cfa.is_active = TRUE
        JOIN users u ON u.id = cfa.user_id AND u.is_active = TRUE
        WHERE icl.incident_id = $1
      `, [inc.id]);

      const { recipients: convenors, isFallbackToAdmin } = await getActiveImcConvenorRecipients(query);
      const convenorPrefix = isFallbackToAdmin ? '[Fallback: No Active IMC Convenor] ' : '';
      const mgmtRes = await query(`SELECT id, email, full_name FROM users WHERE (role = 'head_management' OR is_management_member = TRUE) AND is_active = TRUE`);

      const title = `🔴 Automated Escalation: Incident ${inc.reference_id}`;
      const msg = `Incident ${inc.reference_id} has been pending resolution for ${inc.days_elapsed || 21} days and has been automatically escalated.`;

      for (const r of reviewersRes.rows) {
        await query(`INSERT INTO notifications (user_id, incident_id, title, message, type) VALUES ($1, $2, $3, $4, 'escalation')`, [r.id, inc.id, title, msg]);
        if (r.email) sendEmail(r.email, templates.genericAlert(title, msg, r.full_name)).catch(() => {});
      }

      for (const u of convenors) {
        await query(`INSERT INTO notifications (user_id, incident_id, title, message, type) VALUES ($1, $2, $3, $4, 'escalation')`, [u.id, inc.id, `${convenorPrefix}${title}`, msg]);
        if (u.email) sendEmail(u.email, templates.genericAlert(`${convenorPrefix}${title}`, msg, u.full_name)).catch(() => {});
      }

      for (const m of mgmtRes.rows) {
        await query(`INSERT INTO notifications (user_id, incident_id, title, message, type) VALUES ($1, $2, $3, $4, 'escalation')`, [m.id, inc.id, title, msg]);
        if (m.email) sendEmail(m.email, templates.genericAlert(title, msg, m.full_name)).catch(() => {});
      }

      console.log(`[Auto-Escalation] Incident ${inc.reference_id} automatically escalated after ${inc.days_elapsed} days.`);
    }
  } catch (error) {
    console.error('[CRON] Error in checkAndAutoEscalate21Days:', error);
  }
}

/**
 * Scheduled HRMS delta reconciliation cron (default: every 4 hours on Production;
 * disabled when HRMS_CRON_ENABLED=false such as on Staging to conserve shared quota)
 */
async function scheduleHrmsDeltaSync() {
  if (String(process.env.HRMS_CRON_ENABLED || 'true').toLowerCase() === 'false') {
    return;
  }
  try {
    const { syncDeltaChanges, getConfig } = require('./officePortalService');
    const config = await getConfig();
    if (config.clientId && config.clientSecret) {
      console.log('[CRON] Executing scheduled HRMS delta change feed sync...');
      const result = await syncDeltaChanges();
      console.log(`[CRON] HRMS delta sync completed: fetched ${result.totalFetched}, inserted ${result.totalInserted}, updated ${result.totalUpdated}, deactivated ${result.totalDeactivated}`);
    }
  } catch (err) {
    console.error('[CRON] Error during scheduled HRMS delta sync:', err.message);
  }
}

/**
 * Nightly webhook PII retention job:
 * - Redacts raw employee PII from PROCESSED hrms_webhook_events.payload older than 30 days
 * - Prunes PROCESSED hrms_webhook_events rows older than 180 days
 */
async function runWebhookPiiRetention() {
  try {
    const { cleanupWebhookPiiRetention } = require('./officePortalService');
    const result = await cleanupWebhookPiiRetention();
    if (result.redactedCount > 0 || result.prunedCount > 0) {
      console.log(`[CRON] Webhook PII retention complete: redacted ${result.redactedCount} payload(s), pruned ${result.prunedCount} old row(s).`);
    }
    return result;
  } catch (err) {
    console.error('[CRON] Error during webhook PII retention cleanup:', err.message);
    return { redactedCount: 0, prunedCount: 0 };
  }
}

/**
 * Feature 1 (F1.5 A): 1-day-before 08:00 AM reminder for upcoming offline IMC Committee meetings.
 */
async function processImcMeetingReminders() {
  try {
    const todayIst = getIstDateString();
    const tomorrowIst = addDaysToIsoDate(todayIst, 1);

    const meetingsRes = await query(
      `SELECT m.*, i.reference_id
       FROM imc_meetings m
       JOIN incidents i ON i.id = m.incident_id
       WHERE m.status IN ('scheduled', 'rescheduled')
         AND m.meeting_date = $1::date
         AND m.reminder_1d_sent_at IS NULL
         AND i.status NOT IN ('resolved', 'closed', 'withdrawn', 'locked')`,
      [tomorrowIst]
    );

    if (meetingsRes.rows.length === 0) return { remindedCount: 0 };

    const imcMembers = await getActiveImcCommitteeRecipients(query);
    let remindedCount = 0;

    for (const mtg of meetingsRes.rows) {
      // Atomic stamp prevents duplicate sends in multi-worker setups
      const claimRes = await query(
        `UPDATE imc_meetings
         SET reminder_1d_sent_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND reminder_1d_sent_at IS NULL
         RETURNING id`,
        [mtg.id]
      );
      if (!claimRes.rows.length) continue;

      const dateDisplay = formatIsoDateDisplay(mtg.meeting_date);
      const startTimeDisplay = formatTimeDisplay(mtg.start_time);
      const endTimeDisplay = mtg.end_time ? formatTimeDisplay(mtg.end_time) : '';
      const timeRange = endTimeDisplay ? `${startTimeDisplay} – ${endTimeDisplay}` : startTimeDisplay;
      const portalUrl = getIncidentUrl(mtg.incident_id);

      for (const member of imcMembers) {
        await createNotification(
          member.id,
          mtg.incident_id,
          `Reminder: IMC Meeting #${mtg.meeting_number} Tomorrow — ${mtg.reference_id}`,
          `Offline IMC Committee Meeting #${mtg.meeting_number} for incident ${mtg.reference_id} is tomorrow (${dateDisplay}, ${timeRange} IST) at ${mtg.venue}. Agenda: ${mtg.agenda}`,
          'imc_meeting'
        ).catch(() => {});

        if (member.email) {
          sendEmail(
            member.email,
            templates.imcMeetingReminder(
              { id: mtg.incident_id, reference_id: mtg.reference_id },
              member,
              {
                meetingNumber: mtg.meeting_number,
                dateDisplay,
                startTimeDisplay,
                endTimeDisplay,
                venue: mtg.venue,
                agenda: mtg.agenda
              },
              portalUrl
            )
          ).catch(() => {});
        }
      }

      await recordEvent(query, {
        incidentId: mtg.incident_id,
        eventType: 'IMC_MEETING_REMINDER_SENT',
        actor: { full_name: 'System', role: 'system' },
        roundNo: mtg.meeting_number,
        title: `1-Day Meeting Reminder Sent (Meeting #${mtg.meeting_number})`,
        summary: `Automated 08:00 AM reminder sent to ${imcMembers.length} active IMC Committee member(s) for tomorrow's meeting (${dateDisplay} at ${mtg.venue}).`,
        payload: {
          meetingId: mtg.id,
          meetingNumber: mtg.meeting_number,
          meetingDate: toIsoDateOnly(mtg.meeting_date),
          notifiedCount: imcMembers.length
        },
        isSystemEvent: true
      }).catch(() => {});

      remindedCount += 1;
    }

    return { remindedCount };
  } catch (error) {
    console.error('[CRON] Error in processImcMeetingReminders:', error);
    return { remindedCount: 0 };
  }
}

/**
 * Feature 3 (F3.5 A & F3.6 B): Automated 08:00 AM overdue reminders & Management Office escalation
 * for BOTH Trainer Assignments and Follow-Up Formal Letters.
 * - Reminder 1: morning after due date -> Employee / Trainer (Email + In-App)
 * - Reminder 2: after `followup_escalation_grace_days` (default 3) -> Employee / Trainer (Email + In-App)
 *               + Management Office (Email ONLY to configured `management_office_emails`, no fallback if blank)
 *               + IMC Lead / Convenor (In-App alert)
 * - Stops cleanly after Reminder 2.
 */
async function processFollowupReminders() {
  try {
    const cfg = await getRuntimeSystemConfig(true);
    const graceDays = cfg.followup_escalation_grace_days || 3;
    const mgmtOfficeEmails = Array.isArray(cfg.management_office_email_list)
      ? cfg.management_office_email_list
      : [];
    const todayIst = getIstDateString();

    let reminder1Count = 0;
    let reminder2Count = 0;

    // ── A. Overdue Trainer Assignments ────────────────────────────────────────
    const overdueTrainersRes = await query(
      `SELECT t.*,
              i.reference_id,
              u.full_name AS trainer_name,
              u.employee_id AS trainer_emp_id,
              u.department AS trainer_department,
              u.email AS trainer_email,
              u.is_active AS trainer_active
       FROM incident_trainers t
       JOIN incidents i ON i.id = t.incident_id
       LEFT JOIN users u ON u.id = t.trainer_id
       WHERE t.status IN ('assigned', 'rework_requested')
         AND t.target_date IS NOT NULL
         AND t.target_date < $1::date
         AND i.status NOT IN ('resolved', 'closed', 'withdrawn', 'locked')
         AND (t.reminder_1_sent_at IS NULL OR t.reminder_2_sent_at IS NULL)`,
      [todayIst]
    );

    for (const tr of overdueTrainersRes.rows) {
      const dueDateIso = toIsoDateOnly(tr.target_date);
      const dueDateDisplay = formatIsoDateDisplay(dueDateIso);
      const overdueDays = Math.max(1, diffIsoDays(dueDateIso, todayIst));
      const portalUrl = getIncidentUrl(tr.incident_id);
      const itemLabel = 'Mandatory Training';

      if (!tr.reminder_1_sent_at) {
        const claim = await query(
          `UPDATE incident_trainers
           SET reminder_1_sent_at = NOW(), updated_at = NOW()
           WHERE id = $1 AND reminder_1_sent_at IS NULL
           RETURNING id`,
          [tr.id]
        );
        if (!claim.rows.length) continue;

        if (tr.trainer_id && tr.trainer_active !== false) {
          await createNotification(
            tr.trainer_id,
            tr.incident_id,
            `Overdue Reminder: Training Report Pending — ${tr.reference_id}`,
            `Your training completion report and attendance evidence for incident ${tr.reference_id} was due on ${dueDateDisplay} (${overdueDays} day(s) overdue). Please submit immediately.`,
            'reminder'
          ).catch(() => {});
        }
        if (tr.trainer_email) {
          sendEmail(
            tr.trainer_email,
            templates.followupReminder1({
              recipientName: tr.trainer_name || 'Designated Trainer',
              referenceId: tr.reference_id,
              itemLabel,
              dueDateDisplay,
              overdueDays,
              portalUrl
            })
          ).catch(() => {});
        }

        await recordEvent(query, {
          incidentId: tr.incident_id,
          eventType: 'FOLLOWUP_REMINDER_1_SENT',
          actor: { full_name: 'System', role: 'system' },
          title: 'Overdue Training Reminder 1 Sent',
          summary: `Automated overdue Reminder 1 sent to Trainer ${tr.trainer_name || 'Staff'} (Due: ${dueDateDisplay}, ${overdueDays} day(s) overdue).`,
          payload: { targetType: 'trainer', assignmentId: tr.id, dueDate: dueDateIso, overdueDays },
          isSystemEvent: true
        }).catch(() => {});

        reminder1Count += 1;
      } else if (!tr.reminder_2_sent_at) {
        const r1DateIso = toIsoDateOnly(tr.reminder_1_sent_at);
        const daysSinceR1 = diffIsoDays(r1DateIso, todayIst);
        if (daysSinceR1 < graceDays) continue;

        const claim = await query(
          `UPDATE incident_trainers
           SET reminder_2_sent_at = NOW(), updated_at = NOW()
           WHERE id = $1 AND reminder_2_sent_at IS NULL
           RETURNING id`,
          [tr.id]
        );
        if (!claim.rows.length) continue;

        if (tr.trainer_id && tr.trainer_active !== false) {
          await createNotification(
            tr.trainer_id,
            tr.incident_id,
            `FINAL ESCALATION: Overdue Training Report — ${tr.reference_id}`,
            `Your training evidence for incident ${tr.reference_id} (Due: ${dueDateDisplay}) remains unsubmitted and has been escalated to the Management Office.`,
            'escalation'
          ).catch(() => {});
        }
        if (tr.trainer_email) {
          sendEmail(
            tr.trainer_email,
            templates.followupReminder2Employee({
              recipientName: tr.trainer_name || 'Designated Trainer',
              referenceId: tr.reference_id,
              itemLabel,
              dueDateDisplay,
              overdueDays,
              portalUrl
            })
          ).catch(() => {});
        }

        // F3.6 B: Email ONLY to configured Management Office email(s), no In-App alert to Management users & no fallback if blank
        if (mgmtOfficeEmails.length > 0) {
          for (const mgmtEmail of mgmtOfficeEmails) {
            sendEmail(
              mgmtEmail,
              templates.followupReminder2ManagementOffice({
                referenceId: tr.reference_id,
                itemLabel,
                assigneeName: tr.trainer_name || 'Designated Trainer',
                assigneeEmpId: tr.trainer_emp_id || '',
                assigneeDepartment: tr.trainer_department || '',
                dueDateDisplay,
                overdueDays,
                allowedDays: tr.allowed_days,
                portalUrl
              })
            ).catch(() => {});
          }
        } else {
          console.warn(`[CRON] Management Office escalation email skipped for trainer assignment ${tr.id} (${tr.reference_id}): management_office_emails is not configured in System Settings.`);
        }

        // F3.5 A: In-App alert to active IMC Lead / Convenor
        const { recipients: convenors, isFallbackToAdmin } = await getActiveImcConvenorRecipients(query);
        const prefix = isFallbackToAdmin ? '[Fallback: No Active IMC Convenor] ' : '';
        for (const conv of convenors) {
          await createNotification(
            conv.id,
            tr.incident_id,
            `${prefix}Overdue Training Escalated to Management Office — ${tr.reference_id}`,
            `Reminder 2 escalation triggered for Trainer ${tr.trainer_name || 'Staff'} on incident ${tr.reference_id} (Due: ${dueDateDisplay}, ${overdueDays} day(s) overdue).`,
            'escalation'
          ).catch(() => {});
        }

        await recordEvent(query, {
          incidentId: tr.incident_id,
          eventType: 'FOLLOWUP_REMINDER_2_ESCALATED',
          actor: { full_name: 'System', role: 'system' },
          title: 'Overdue Training Escalated to Management Office (Reminder 2)',
          summary: `Final overdue Reminder 2 sent to Trainer ${tr.trainer_name || 'Staff'}${mgmtOfficeEmails.length > 0 ? ' and Management Office email' : ' (Management Office email not configured)'}.`,
          payload: {
            targetType: 'trainer',
            assignmentId: tr.id,
            dueDate: dueDateIso,
            overdueDays,
            managementOfficeNotified: mgmtOfficeEmails.length > 0
          },
          isSystemEvent: true
        }).catch(() => {});

        reminder2Count += 1;
      }
    }

    // ── B. Overdue Follow-Up Formal Letters ───────────────────────────────────
    const overdueLettersRes = await query(
      `SELECT l.*,
              i.reference_id,
              u.id AS matched_user_id,
              u.email AS matched_user_email,
              u.full_name AS matched_user_name,
              u.is_active AS matched_user_active
       FROM incident_letters l
       JOIN incidents i ON i.id = l.incident_id
       LEFT JOIN LATERAL (
         SELECT id, email, full_name, is_active
         FROM users
         WHERE (id::text = l.employee_id::text
                OR LOWER(employee_id) = LOWER(COALESCE(NULLIF(TRIM(l.recipient_emp_no), ''), l.employee_id)))
           AND is_active = TRUE
         LIMIT 1
       ) u ON TRUE
       WHERE l.requires_followup = TRUE
         AND l.status IN ('approved', 'dispatched')
         AND l.template_type NOT IN ('trainer_appointment', 'trainer_appointment_letter')
         AND COALESCE(l.followup_status, 'pending') IN ('pending', 'rework_requested')
         AND l.followup_due_date IS NOT NULL
         AND l.followup_due_date < $1::date
         AND i.status NOT IN ('resolved', 'closed', 'withdrawn', 'locked')
         AND (l.followup_reminder_1_sent_at IS NULL OR l.followup_reminder_2_sent_at IS NULL)`,
      [todayIst]
    );

    for (const ltr of overdueLettersRes.rows) {
      const dueDateIso = toIsoDateOnly(ltr.followup_due_date);
      const dueDateDisplay = formatIsoDateDisplay(dueDateIso);
      const overdueDays = Math.max(1, diffIsoDays(dueDateIso, todayIst));
      const portalUrl = getIncidentUrl(ltr.incident_id);
      const itemLabel = 'Formal Directive Follow-Up';
      const targetEmail = ltr.recipient_email || ltr.matched_user_email || null;
      const recipientName = ltr.recipient_name || ltr.matched_user_name || 'Staff Member';

      if (!ltr.followup_reminder_1_sent_at) {
        const claim = await query(
          `UPDATE incident_letters
           SET followup_reminder_1_sent_at = NOW(), updated_at = NOW()
           WHERE id = $1 AND followup_reminder_1_sent_at IS NULL
           RETURNING id`,
          [ltr.id]
        );
        if (!claim.rows.length) continue;

        if (ltr.matched_user_id) {
          await createNotification(
            ltr.matched_user_id,
            ltr.incident_id,
            `Overdue Reminder: Follow-Up Evidence Pending — ${ltr.reference_id}`,
            `Your required follow-up outcome and evidence for incident ${ltr.reference_id} was due on ${dueDateDisplay} (${overdueDays} day(s) overdue). Please submit in IMS immediately.`,
            'reminder'
          ).catch(() => {});
        }
        if (targetEmail) {
          sendEmail(
            targetEmail,
            templates.followupReminder1({
              recipientName,
              referenceId: ltr.reference_id,
              itemLabel,
              dueDateDisplay,
              overdueDays,
              portalUrl
            })
          ).catch(() => {});
        }

        await recordEvent(query, {
          incidentId: ltr.incident_id,
          eventType: 'FOLLOWUP_REMINDER_1_SENT',
          actor: { full_name: 'System', role: 'system' },
          title: 'Overdue Follow-Up Reminder 1 Sent',
          summary: `Automated overdue Reminder 1 sent to ${recipientName} (Due: ${dueDateDisplay}, ${overdueDays} day(s) overdue).`,
          payload: { targetType: 'letter_followup', letterId: ltr.id, dueDate: dueDateIso, overdueDays },
          isSystemEvent: true
        }).catch(() => {});

        reminder1Count += 1;
      } else if (!ltr.followup_reminder_2_sent_at) {
        const r1DateIso = toIsoDateOnly(ltr.followup_reminder_1_sent_at);
        const daysSinceR1 = diffIsoDays(r1DateIso, todayIst);
        if (daysSinceR1 < graceDays) continue;

        const claim = await query(
          `UPDATE incident_letters
           SET followup_reminder_2_sent_at = NOW(), updated_at = NOW()
           WHERE id = $1 AND followup_reminder_2_sent_at IS NULL
           RETURNING id`,
          [ltr.id]
        );
        if (!claim.rows.length) continue;

        if (ltr.matched_user_id) {
          await createNotification(
            ltr.matched_user_id,
            ltr.incident_id,
            `FINAL ESCALATION: Overdue Follow-Up Evidence — ${ltr.reference_id}`,
            `Your required follow-up evidence for incident ${ltr.reference_id} (Due: ${dueDateDisplay}) remains unsubmitted and has been escalated to the Management Office.`,
            'escalation'
          ).catch(() => {});
        }
        if (targetEmail) {
          sendEmail(
            targetEmail,
            templates.followupReminder2Employee({
              recipientName,
              referenceId: ltr.reference_id,
              itemLabel,
              dueDateDisplay,
              overdueDays,
              portalUrl
            })
          ).catch(() => {});
        }

        // F3.6 B: Email ONLY to configured Management Office email(s), no In-App alert to Management users & no fallback if blank
        if (mgmtOfficeEmails.length > 0) {
          for (const mgmtEmail of mgmtOfficeEmails) {
            sendEmail(
              mgmtEmail,
              templates.followupReminder2ManagementOffice({
                referenceId: ltr.reference_id,
                itemLabel,
                assigneeName: recipientName,
                assigneeEmpId: ltr.recipient_emp_no || '',
                assigneeDepartment: ltr.recipient_department || '',
                dueDateDisplay,
                overdueDays,
                allowedDays: ltr.followup_allowed_days,
                portalUrl
              })
            ).catch(() => {});
          }
        } else {
          console.warn(`[CRON] Management Office escalation email skipped for letter ${ltr.id} (${ltr.reference_id}): management_office_emails is not configured in System Settings.`);
        }

        // F3.5 A: In-App alert to active IMC Lead / Convenor
        const { recipients: convenors, isFallbackToAdmin } = await getActiveImcConvenorRecipients(query);
        const prefix = isFallbackToAdmin ? '[Fallback: No Active IMC Convenor] ' : '';
        for (const conv of convenors) {
          await createNotification(
            conv.id,
            ltr.incident_id,
            `${prefix}Overdue Follow-Up Escalated to Management Office — ${ltr.reference_id}`,
            `Reminder 2 escalation triggered for ${recipientName} on incident ${ltr.reference_id} (Due: ${dueDateDisplay}, ${overdueDays} day(s) overdue).`,
            'escalation'
          ).catch(() => {});
        }

        await recordEvent(query, {
          incidentId: ltr.incident_id,
          eventType: 'FOLLOWUP_REMINDER_2_ESCALATED',
          actor: { full_name: 'System', role: 'system' },
          title: 'Overdue Follow-Up Escalated to Management Office (Reminder 2)',
          summary: `Final overdue Reminder 2 sent to ${recipientName}${mgmtOfficeEmails.length > 0 ? ' and Management Office email' : ' (Management Office email not configured)'}.`,
          payload: {
            targetType: 'letter_followup',
            letterId: ltr.id,
            dueDate: dueDateIso,
            overdueDays,
            managementOfficeNotified: mgmtOfficeEmails.length > 0
          },
          isSystemEvent: true
        }).catch(() => {});

        reminder2Count += 1;
      }
    }

    return { reminder1Count, reminder2Count };
  } catch (error) {
    console.error('[CRON] Error in processFollowupReminders:', error);
    return { reminder1Count: 0, reminder2Count: 0 };
  }
}

// Start daily escalations & reminders cron job (Runs every day at 8:00 AM IST unless ESCALATIONS_ENABLED=false)
if (isEscalationsEnabled()) {
  cron.schedule('0 8 * * *', () => {
    processHodEscalations();
    checkAndAutoEscalate21Days();
    processImcMeetingReminders();
    processFollowupReminders();
  }, { timezone: process.env.APP_TIMEZONE || 'Asia/Kolkata' });
}

// Nightly webhook PII retention job (Runs every day at 3:00 AM IST)
cron.schedule('0 3 * * *', () => {
  runWebhookPiiRetention();
}, { timezone: process.env.APP_TIMEZONE || 'Asia/Kolkata' });

// Change Feed delta sync every 4 hours (costing ~6 API calls/day on Production)
if (String(process.env.HRMS_CRON_ENABLED || 'true').toLowerCase() !== 'false') {
  const hrmsSchedule = process.env.HRMS_SYNC_CRON || '0 */4 * * *';
  cron.schedule(hrmsSchedule, () => {
    scheduleHrmsDeltaSync();
  });
}

module.exports = {
  processHodEscalations,
  checkAndAutoEscalate21Days,
  processImcMeetingReminders,
  processFollowupReminders,
  scheduleHrmsDeltaSync,
  runWebhookPiiRetention
};


