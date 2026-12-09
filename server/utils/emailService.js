const nodemailer = require('nodemailer');
const { query } = require('../config/database');
const transporter = require('../config/mail');


// ─── Base HTML Template ───────────────────────────────────────────────────────
const baseTemplate = (content, title = 'JPHRC Governance Portal') => `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
</head>
<body style="margin:0; padding:0; background:#f1f5f9; font-family: 'Segoe UI', Arial, sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9; padding: 30px 0;">
    <tr>
      <td align="center">
        <table width="620" cellpadding="0" cellspacing="0" style="background:#ffffff; border-radius:12px; overflow:hidden; box-shadow: 0 4px 24px rgba(0,0,0,0.08);">
          <!-- HEADER -->
          <tr>
            <td style="background: linear-gradient(135deg, #064e3b 0%, #065f46 100%); padding: 28px 36px;">
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td>
                    <p style="margin:0; color:#6ee7b7; font-size:11px; font-weight:600; letter-spacing:2px; text-transform:uppercase;">Jaiprakash Hospital & Research Centre</p>
                    <h1 style="margin:4px 0 0; color:#ffffff; font-size:20px; font-weight:700;">JPHRC Governance Portal</h1>
                    <p style="margin:3px 0 0; color:#a7f3d0; font-size:11px; font-weight:500;">Incident · Suo Moto · Grievance Management</p>
                  </td>
                  <td align="right">
                    <div style="background:rgba(255,255,255,0.15); border-radius:8px; padding:8px 12px; display:inline-block;">
                      <span style="color:#a7f3d0; font-size:11px; font-weight:700;">PORTAL ALERT</span>
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <!-- BODY -->
          <tr>
            <td style="padding: 32px 36px;">
              ${content}
            </td>
          </tr>
          <!-- FOOTER -->
          <tr>
            <td style="background:#f8fafc; border-top:1px solid #e2e8f0; padding: 20px 36px;">
              <p style="margin:0; color:#94a3b8; font-size:12px; line-height:1.6;">
                This is an automated notification from <strong>JPHRC Governance Portal</strong>.<br />
                Do not reply to this email. For assistance, contact <a href="mailto:admin@jaiprakashhospital.com" style="color:#059669; text-decoration:none;">admin@jaiprakashhospital.com</a>
              </p>
              <p style="margin:8px 0 0; color:#cbd5e1; font-size:11px;">
                © ${new Date().getFullYear()} Jaiprakash Hospital & Research Centre. All rights reserved.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`;

// ─── Reusable components ──────────────────────────────────────────────────────
const statusBadge = (status) => {
  const colors = {
    submitted: '#3b82f6', with_hod: '#f59e0b', with_imc: '#8b5cf6',
    with_head_management: '#0ea5e9', resolved: '#10b981',
    redirect_requested: '#f97316', withdrawn: '#6b7280',
    pending_training: '#d97706',
  };
  const bg = colors[status] || '#64748b';
  return `<span style="display:inline-block; background:${bg}; color:#fff; font-size:11px; font-weight:700; padding:3px 10px; border-radius:20px; text-transform:uppercase; letter-spacing:0.5px;">${status.replace(/_/g, ' ')}</span>`;
};

const incidentCard = (referenceId, type, severity, status) => {
  const hasSeverity = Boolean(severity && ['Minor', 'Major', 'Grave'].includes(severity));
  return `
<div style="background:#f8fafc; border:1px solid #e2e8f0; border-left:4px solid #059669; border-radius:8px; padding:16px 20px; margin:20px 0;">
  <table width="100%" cellpadding="0" cellspacing="0">
    <tr>
      <td>
        <p style="margin:0; color:#94a3b8; font-size:11px; font-weight:600; text-transform:uppercase; letter-spacing:1px;">Incident Reference</p>
        <p style="margin:4px 0 0; color:#064e3b; font-size:18px; font-weight:800; font-family: monospace;">${referenceId}</p>
      </td>
      <td align="right" valign="top">
        ${statusBadge(status)}
      </td>
    </tr>
    <tr>
      <td colspan="2" style="padding-top:12px; border-top:1px solid #e2e8f0; margin-top:12px;">
        <table width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td style="width:${hasSeverity ? '50%' : '100%'}; padding-top:12px;">
              <p style="margin:0; color:#94a3b8; font-size:11px;">Type</p>
              <p style="margin:3px 0 0; color:#1e293b; font-size:13px; font-weight:600;">${type}</p>
            </td>
            ${hasSeverity ? `<td style="width:50%; padding-top:12px;">
              <p style="margin:0; color:#94a3b8; font-size:11px;">Severity</p>
              <p style="margin:3px 0 0; color:#1e293b; font-size:13px; font-weight:600;">${severity}</p>
            </td>` : ''}
          </tr>
        </table>
      </td>
    </tr>
  </table>
</div>
`;
};

const actionButton = (text, url = '#') => `
<a href="${url}" style="display:inline-block; background:linear-gradient(135deg,#059669,#047857); color:#ffffff; text-decoration:none; font-size:14px; font-weight:700; padding:12px 28px; border-radius:8px; margin-top:20px;">${text} →</a>
`;

// ─── Email Templates ──────────────────────────────────────────────────────────

const templates = {

  // ── 1. Incident Submitted (to reporter) ──────────────────────────────────
  incidentSubmitted: (incident, reporter) => ({
    subject: `[JPHRC IMS] Incident Submitted – ${incident.reference_id}`,
    html: baseTemplate(`
      <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Hello ${reporter.full_name},</p>
      <h2 style="margin:0 0 20px; color:#0f172a; font-size:22px;">Your incident has been submitted</h2>
      <p style="color:#475569; font-size:14px; line-height:1.7;">Your incident report has been successfully submitted to the JPHRC Incident Management System. The assigned category reviewer(s) will review it within the stipulated SLA period.</p>
      ${incidentCard(incident.reference_id, incident.incident_type, incident.severity, 'submitted')}
      <p style="color:#475569; font-size:14px; line-height:1.7;">You will receive email notifications as the incident progresses through the review process. Please retain your reference ID for tracking purposes.</p>
      <div style="background:#ecfdf5; border:1px solid #a7f3d0; border-radius:8px; padding:14px 18px; margin:20px 0;">
        <p style="margin:0; color:#065f46; font-size:13px; font-weight:600;">📋 What happens next?</p>
        <p style="margin:6px 0 0; color:#047857; font-size:13px;">The concerned department staff assigned to this category will review and provide feedback within 7 days.</p>
      </div>
    `)
  }),

  // ── 2. New Incident for Assigned Reviewer ─────────────────────────────────
  newIncidentHod: (incident, reviewer) => ({
    subject: `[JPHRC IMS] Action Required: New Incident ${incident.reference_id} – Category Review`,
    html: baseTemplate(`
      <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${reviewer.full_name},</p>
      <h2 style="margin:0 0 20px; color:#0f172a; font-size:22px;">New incident requires your review</h2>
      <p style="color:#475569; font-size:14px; line-height:1.7;">A new incident has been reported under your assigned incident category and is awaiting your review and feedback.</p>
      ${incidentCard(incident.reference_id, incident.incident_type, incident.severity, 'with_hod')}
      <div style="background:#fffbeb; border:1px solid #fcd34d; border-radius:8px; padding:14px 18px; margin:20px 0;">
        <p style="margin:0; color:#92400e; font-size:13px; font-weight:600;">⏱ SLA Reminder</p>
        <p style="margin:6px 0 0; color:#b45309; font-size:13px;">You have <strong>7 days</strong> to provide your feedback. Reminders will be sent after Day 5.</p>
      </div>
      <p style="color:#475569; font-size:14px; line-height:1.7;">Please log in to the IMS portal to review the incident details and provide your feedback.</p>
    `)
  }),

  // ── 3. Reviewer SLA Reminder ──────────────────────────────────────────────
  hodSlaReminder: (incident, reviewer, daysElapsed, slaDays = 7) => {
    const remaining = Math.max(0, slaDays - daysElapsed);
    return {
      subject: `[JPHRC IMS] ⚠️ SLA Reminder: Incident ${incident.reference_id} Awaits Your Feedback`,
      html: baseTemplate(`
        <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${reviewer.full_name},</p>
        <h2 style="margin:0 0 20px; color:#b45309; font-size:22px;">⚠️ Feedback Pending – Day ${daysElapsed} of ${slaDays}</h2>
        <p style="color:#475569; font-size:14px; line-height:1.7;">This is an automated reminder that the following incident is still awaiting your feedback. Please action it at the earliest to avoid an SLA breach.</p>
        ${incidentCard(incident.reference_id, incident.incident_type, incident.severity, 'with_hod')}
        <div style="background:#fef2f2; border:1px solid #fca5a5; border-radius:8px; padding:14px 18px; margin:20px 0;">
          <p style="margin:0; color:#991b1b; font-size:13px; font-weight:600;">🚨 SLA Alert</p>
          <p style="margin:6px 0 0; color:#dc2626; font-size:13px;">${remaining > 0 ? `Day ${daysElapsed}/${slaDays} – Only <strong>${remaining} day(s) remaining</strong> before this incident breaches SLA.` : `Day ${daysElapsed}/${slaDays} – This incident has exceeded the SLA feedback window.`}</p>
        </div>
        <p style="color:#475569; font-size:14px; line-height:1.7;">Failure to respond within the SLA window will trigger an escalation to the IMC and Management.</p>
      `)
    };
  },

  // ── 4. Incident Forwarded to IMC ─────────────────────────────────────────
  incidentToImc: (incident, imcMember) => ({
    subject: `[JPHRC IMS] Incident ${incident.reference_id} – Now in IMC Queue`,
    html: baseTemplate(`
      <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${imcMember.full_name},</p>
      <h2 style="margin:0 0 20px; color:#0f172a; font-size:22px;">Incident added to IMC Review Queue</h2>
      <p style="color:#475569; font-size:14px; line-height:1.7;">An incident has completed the initial department feedback stage and has been forwarded to the IMC for quality review and further action.</p>
      ${incidentCard(incident.reference_id, incident.incident_type, incident.severity, 'with_imc')}
    `)
  }),

  // ── 5. Redirect Requested (to IMC) ───────────────────────────────────────
  redirectRequested: (incident, imcMember, fromSource, reason) => ({
    subject: `[JPHRC IMS] Redirect Request: Incident ${incident.reference_id}`,
    html: baseTemplate(`
      <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${imcMember.full_name},</p>
      <h2 style="margin:0 0 20px; color:#0f172a; font-size:22px;">Assigned Reviewer requested a category redirect</h2>
      <p style="color:#475569; font-size:14px; line-height:1.7;">The assigned reviewer for <strong>${fromSource}</strong> has submitted a redirection request for the following incident, indicating it may belong under a different incident category.</p>
      ${incidentCard(incident.reference_id, incident.incident_type, incident.severity, 'redirect_requested')}
      <div style="background:#fff7ed; border:1px solid #fed7aa; border-radius:8px; padding:14px 18px; margin:20px 0;">
        <p style="margin:0; color:#9a3412; font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:0.5px;">Redirection Reason</p>
        <p style="margin:8px 0 0; color:#7c2d12; font-size:13px; font-style:italic;">"${reason}"</p>
      </div>
      <p style="color:#475569; font-size:14px;">Please log in to the IMS portal to review and action this redirect request.</p>
    `)
  }),

  // ── 6. Redirect Approved/Rejected (to requesting reviewer) ───────────────
  redirectDecision: (incident, reviewer, approved, newTargets, imcReason) => ({
    subject: `[JPHRC IMS] Redirect ${approved ? 'Approved' : 'Rejected'}: Incident ${incident.reference_id}`,
    html: baseTemplate(`
      <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${reviewer.full_name},</p>
      <h2 style="margin:0 0 20px; color:#0f172a; font-size:22px;">Redirect Request ${approved ? 'Approved ✓' : 'Rejected ✗'}</h2>
      ${incidentCard(incident.reference_id, incident.incident_type, incident.severity, 'with_hod')}
      <div style="background:${approved ? '#ecfdf5' : '#fef2f2'}; border:1px solid ${approved ? '#a7f3d0' : '#fca5a5'}; border-radius:8px; padding:14px 18px; margin:20px 0;">
        <p style="margin:0; color:${approved ? '#065f46' : '#991b1b'}; font-size:13px;">
          ${approved
        ? `✅ IMC has approved the redirect. The incident has been forwarded to <strong>${newTargets}</strong>.`
        : `❌ IMC has rejected the redirect request. The incident has been returned to your queue for feedback.`
      }
        </p>
        ${imcReason ? `<p style="margin:8px 0 0; color:#475569; font-size:12px; font-style:italic;">"${imcReason}"</p>` : ''}
      </div>
    `)
  }),

  // ── 7. Incident Forwarded to Management ──────────────────────────────────
  incidentToManagement: (incident, mgmtUser) => ({
    subject: `[JPHRC IMS] Decision Required: Incident ${incident.reference_id}`,
    html: baseTemplate(`
      <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${mgmtUser.full_name},</p>
      <h2 style="margin:0 0 20px; color:#0f172a; font-size:22px;">Incident requires Management Decision</h2>
      <p style="color:#475569; font-size:14px; line-height:1.7;">The following incident has completed IMC review and has been forwarded to Management for a final decision.</p>
      ${incidentCard(incident.reference_id, incident.incident_type, incident.severity, 'with_head_management')}
    `)
  }),

  // ── 8. Incident Resolved (to reporter) ───────────────────────────────────
  incidentResolved: (incident, reporter) => ({
    subject: `[JPHRC IMS] Incident Resolved – ${incident.reference_id}`,
    html: baseTemplate(`
      <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${reporter.full_name},</p>
      <h2 style="margin:0 0 20px; color:#065f46; font-size:22px;">✅ Your Incident Has Been Resolved</h2>
      <p style="color:#475569; font-size:14px; line-height:1.7;">Your incident report has been reviewed by the Hospital Management and a final decision has been issued. The incident is now closed.</p>
      ${incidentCard(incident.reference_id, incident.incident_type, incident.severity, 'resolved')}
      <p style="color:#475569; font-size:14px; line-height:1.7;">You can view the final report, corrective actions, and the full resolution details in the IMS portal.</p>
    `)
  }),

  // ── 9. Training Required (to responsible person) ──────────────────────────
  trainingRequired: (incident, employee) => ({
    subject: `[JPHRC IMS] Mandatory Training Required – ${incident.reference_id}`,
    html: baseTemplate(`
      <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${employee.full_name},</p>
      <h2 style="margin:0 0 20px; color:#b45309; font-size:22px;">⚠️ Mandatory Training Has Been Assigned</h2>
      <p style="color:#475569; font-size:14px; line-height:1.7;">Hospital Management has determined that mandatory corrective training is required in connection with the following incident.</p>
      ${incidentCard(incident.reference_id, incident.incident_type, incident.severity, 'pending_training')}
      <div style="background:#fffbeb; border:1px solid #fcd34d; border-radius:8px; padding:14px 18px; margin:20px 0;">
        <p style="margin:0; color:#92400e; font-size:13px; font-weight:600;">Required Action</p>
        <p style="margin:6px 0 0; color:#b45309; font-size:13px;">Please complete the assigned training modules at the earliest. Upon completion, the assigned department reviewer or the IMC will verify and close the incident.</p>
      </div>
    `)
  }),

  // ── 10. Training Verified (to reporter) ───────────────────────────────────
  trainingVerified: (incident, reporter) => ({
    subject: `[JPHRC IMS] Training Verified & Incident Closed – ${incident.reference_id}`,
    html: baseTemplate(`
      <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${reporter.full_name},</p>
      <h2 style="margin:0 0 20px; color:#065f46; font-size:22px;">✅ Training Verified & Incident Closed</h2>
      <p style="color:#475569; font-size:14px; line-height:1.7;">The mandatory training associated with your incident has been completed and verified by the IMC. The incident is now officially closed.</p>
      ${incidentCard(incident.reference_id, incident.incident_type, incident.severity, 'resolved')}
    `)
  }),


  // ── 12. Priority Escalated ────────────────────────────────────────────────
  priorityEscalated: (incident, notifyUser, escalatedBy) => ({
    subject: `[JPHRC IMS] 🔴 Priority Escalated – Incident ${incident.reference_id}`,
    html: baseTemplate(`
      <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${notifyUser.full_name},</p>
      <h2 style="margin:0 0 20px; color:#991b1b; font-size:22px;">🔴 Incident Priority Has Been Escalated</h2>
      <p style="color:#475569; font-size:14px; line-height:1.7;">The priority of the following incident has been escalated by <strong>${escalatedBy}</strong>. Please review this incident with urgency.</p>
      ${incidentCard(incident.reference_id, incident.incident_type, incident.severity, incident.status)}
    `)
  }),

  // ── 13. Reviewer Feedback Reminder (Manual or Automated from IMC/Management)
  hodFeedbackReminder: (incident, reviewer, remindedBy) => ({
    subject: `[JPHRC IMS] 🔔 Reminder: Incident ${incident.reference_id} Awaits Your Feedback`,
    html: baseTemplate(`
      <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${reviewer.full_name},</p>
      <h2 style="margin:0 0 20px; color:#b45309; font-size:22px;">🔔 Feedback Requested by ${remindedBy}</h2>
      <p style="color:#475569; font-size:14px; line-height:1.7;">This is a reminder from <strong>${remindedBy}</strong> regarding Incident <strong>${incident.reference_id}</strong>. Your assigned category review and feedback have not yet been submitted for this incident.</p>
      ${incidentCard(incident.reference_id, incident.incident_type, incident.severity, incident.status)}
      <div style="background:#fffbeb; border:1px solid #fcd34d; border-radius:8px; padding:14px 18px; margin:20px 0;">
        <p style="margin:0; color:#92400e; font-size:13px; font-weight:600;">Action Required</p>
        <p style="margin:6px 0 0; color:#b45309; font-size:13px;">Please log in to the IMS portal and submit your feedback at the earliest to facilitate timely incident resolution.</p>
      </div>
    `)
  }),

  // ── 14. Generic Automated Alert ──────────────────────────────────────────
  genericAlert: (subject, message, recipientName = 'Team Member') => ({
    subject,
    text: message,
    html: baseTemplate(`
      <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${recipientName},</p>
      <p style="color:#475569; font-size:14px; line-height:1.7; white-space:pre-line;">${message}</p>
    `)
  }),

  // ── 15. New Incident Intake Alert (IMC Lead / Convenor Only) ──────────────
  newIncidentConvenor: (incident, convenor, { hasMappedReviewers = true, categoriesLabel = '', isFallback = false } = {}) => {
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const note = hasMappedReviewers
      ? `Mapped category reviewer(s) have been notified for initial feedback.`
      : `No category reviewer is currently mapped for this category — the incident has been routed directly to the IMC queue.`;
    return {
      subject: `[JPHRC IMS] ${isFallback ? '[Fallback: No Active IMC Convenor] ' : ''}New Incident Logged – ${incident.reference_id}`,
      html: baseTemplate(`
        <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${esc(convenor.full_name || 'IMC Convenor')},</p>
        <h2 style="margin:0 0 18px; color:#0f172a; font-size:21px;">New Incident Logged in JPHRC IMS</h2>
        ${isFallback ? `<div style="background:#fef2f2; border:1px solid #fecaca; border-radius:8px; padding:12px 16px; margin-bottom:16px; color:#991b1b; font-size:13px;"><strong>System Admin Fallback Notice:</strong> No active IMC Lead / Convenor is currently assigned. Please assign an IMC Convenor in Users &amp; Mappings.</div>` : ''}
        <p style="color:#475569; font-size:14px; line-height:1.7;">A new incident has been submitted${categoriesLabel ? ` under <strong>${esc(categoriesLabel)}</strong>` : ''}. ${note}</p>
        ${incidentCard(esc(incident.reference_id), esc(incident.incident_type), incident.severity, incident.status)}
        <p style="color:#475569; font-size:13px; line-height:1.6;">Regular IMC Committee members have not been notified automatically and will only be notified if you schedule an IMC meeting or assign an investigation panel.</p>
      `)
    };
  },

  // ── 16. General IMC Offline Committee Meeting Scheduled ───────────────────
  imcMeetingScheduled: (member, meeting, scheduledByName, portalUrl) => {
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const timeRange = meeting.endTimeDisplay ? `${meeting.startTimeDisplay} – ${meeting.endTimeDisplay}` : meeting.startTimeDisplay;
    return {
      subject: `[JPHRC IMS] IMC Committee Meeting Scheduled (${meeting.meetingRef}) – ${meeting.title}`,
      html: baseTemplate(`
        <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${esc(member.full_name || 'IMC Member')},</p>
        <h2 style="margin:0 0 18px; color:#1e3a8a; font-size:21px;">In-Person IMC Committee Meeting Scheduled</h2>
        <p style="color:#475569; font-size:14px; line-height:1.7;">The IMC Lead / Convenor (<strong>${esc(scheduledByName)}</strong>) has scheduled an offline IMC Committee Meeting.</p>
        <div style="background:#f8fafc; border:1px solid #cbd5e1; border-left:4px solid #4f46e5; border-radius:8px; padding:16px 20px; margin:18px 0; font-size:13.5px; color:#1e293b; line-height:1.7;">
          <div><strong>Meeting Ref:</strong> <span style="font-family:monospace;">${esc(meeting.meetingRef)}</span></div>
          <div><strong>Title:</strong> ${esc(meeting.title)}</div>
          <div><strong>Date:</strong> ${esc(meeting.dateDisplay)}</div>
          <div><strong>Time:</strong> ${esc(timeRange)} IST</div>
          <div><strong>Venue:</strong> ${esc(meeting.venue)}</div>
          <div><strong>Agenda:</strong> ${esc(meeting.agenda)}</div>
        </div>
        ${portalUrl ? actionButton('View IMC Meetings in IMS', portalUrl) : ''}
      `)
    };
  },

  // ── 17. General IMC Offline Committee Meeting Rescheduled / Updated ───────
  imcMeetingRescheduled: (member, { meetingRef, scheduleChanged = true, oldDetails, newDetails, reason, updatedByName, portalUrl }) => {
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const heading = scheduleChanged ? 'IMC Committee Meeting Rescheduled' : 'IMC Committee Meeting Details Updated';
    const subjectVerb = scheduleChanged ? 'Rescheduled' : 'Details Updated';
    const intro = scheduleChanged
      ? `The IMC Lead / Convenor (<strong>${esc(updatedByName)}</strong>) has rescheduled IMC Committee Meeting <strong>${esc(meetingRef)}</strong>.`
      : `The IMC Lead / Convenor (<strong>${esc(updatedByName)}</strong>) has updated the title/agenda for IMC Committee Meeting <strong>${esc(meetingRef)}</strong> (date, time, and venue remain unchanged).`;
    return {
      subject: `[JPHRC IMS] IMC Committee Meeting ${subjectVerb} (${meetingRef}) – ${newDetails.title}`,
      html: baseTemplate(`
        <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${esc(member.full_name || 'IMC Member')},</p>
        <h2 style="margin:0 0 18px; color:${scheduleChanged ? '#b45309' : '#1e3a8a'}; font-size:21px;">${heading}</h2>
        <p style="color:#475569; font-size:14px; line-height:1.7;">${intro}</p>
        <table width="100%" cellpadding="8" cellspacing="0" style="border-collapse:collapse; margin:16px 0; font-size:13px; border:1px solid #e2e8f0;">
          <tr style="background:#f1f5f9;">
            <th align="left" style="border-bottom:1px solid #e2e8f0;">Field</th>
            <th align="left" style="border-bottom:1px solid #e2e8f0; color:#64748b;">Previous</th>
            <th align="left" style="border-bottom:1px solid #e2e8f0; color:#065f46;">Updated</th>
          </tr>
          <tr><td style="border-bottom:1px solid #f1f5f9;"><strong>Title</strong></td><td style="border-bottom:1px solid #f1f5f9; color:#64748b;">${esc(oldDetails.title)}</td><td style="border-bottom:1px solid #f1f5f9; font-weight:600; color:#0f172a;">${esc(newDetails.title)}</td></tr>
          <tr><td style="border-bottom:1px solid #f1f5f9;"><strong>Date</strong></td><td style="border-bottom:1px solid #f1f5f9; color:#64748b;">${esc(oldDetails.dateDisplay)}</td><td style="border-bottom:1px solid #f1f5f9; font-weight:600; color:#0f172a;">${esc(newDetails.dateDisplay)}</td></tr>
          <tr><td style="border-bottom:1px solid #f1f5f9;"><strong>Time (IST)</strong></td><td style="border-bottom:1px solid #f1f5f9; color:#64748b;">${esc(oldDetails.timeDisplay)}</td><td style="border-bottom:1px solid #f1f5f9; font-weight:600; color:#0f172a;">${esc(newDetails.timeDisplay)}</td></tr>
          <tr><td style="border-bottom:1px solid #f1f5f9;"><strong>Venue</strong></td><td style="border-bottom:1px solid #f1f5f9; color:#64748b;">${esc(oldDetails.venue)}</td><td style="border-bottom:1px solid #f1f5f9; font-weight:600; color:#0f172a;">${esc(newDetails.venue)}</td></tr>
          <tr><td><strong>Agenda</strong></td><td style="color:#64748b;">${esc(oldDetails.agenda)}</td><td style="font-weight:600; color:#0f172a;">${esc(newDetails.agenda)}</td></tr>
        </table>
        ${reason ? `<p style="color:#475569; font-size:13px;"><strong>Note / Reason:</strong> ${esc(reason)}</p>` : ''}
        ${portalUrl ? actionButton('View Updated Meeting in IMS', portalUrl) : ''}
      `)
    };
  },

  // ── 18. General IMC Offline Committee Meeting Cancelled ───────────────────
  imcMeetingCancelled: (member, { meetingRef, title, dateDisplay, timeDisplay, venue, reason, cancelledByName }) => {
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return {
      subject: `[JPHRC IMS] IMC Committee Meeting Cancelled (${meetingRef}) – ${title}`,
      html: baseTemplate(`
        <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${esc(member.full_name || 'IMC Member')},</p>
        <h2 style="margin:0 0 18px; color:#991b1b; font-size:21px;">IMC Committee Meeting Cancelled</h2>
        <p style="color:#475569; font-size:14px; line-height:1.7;">In-person IMC Committee Meeting <strong>${esc(meetingRef)}</strong> ("<strong>${esc(title)}</strong>", ${esc(dateDisplay)} at ${esc(timeDisplay)} IST, Venue: ${esc(venue)}) has been cancelled by <strong>${esc(cancelledByName)}</strong>.</p>
        <div style="background:#fef2f2; border:1px solid #fecaca; border-radius:8px; padding:14px 18px; margin:18px 0; color:#991b1b; font-size:13.5px;">
          <strong>Cancellation Reason:</strong> ${esc(reason)}
        </div>
      `)
    };
  },

  // ── 19. General IMC Meeting 1-Day-Before Reminder (08:00 AM) ──────────────
  imcMeetingReminder: (member, meeting, portalUrl) => {
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const timeRange = meeting.endTimeDisplay ? `${meeting.startTimeDisplay} – ${meeting.endTimeDisplay}` : meeting.startTimeDisplay;
    return {
      subject: `[JPHRC IMS] Reminder: IMC Committee Meeting Tomorrow (${meeting.meetingRef}) – ${meeting.title}`,
      html: baseTemplate(`
        <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${esc(member.full_name || 'IMC Member')},</p>
        <h2 style="margin:0 0 18px; color:#1e3a8a; font-size:21px;">Reminder: IMC Meeting Scheduled Tomorrow</h2>
        <p style="color:#475569; font-size:14px; line-height:1.7;">This is a 1-day-before reminder for offline IMC Committee Meeting <strong>${esc(meeting.meetingRef)}</strong>.</p>
        <div style="background:#eff6ff; border:1px solid #bfdbfe; border-left:4px solid #2563eb; border-radius:8px; padding:16px 20px; margin:18px 0; font-size:13.5px; color:#1e293b; line-height:1.7;">
          <div><strong>Meeting Ref:</strong> <span style="font-family:monospace;">${esc(meeting.meetingRef)}</span></div>
          <div><strong>Title:</strong> ${esc(meeting.title)}</div>
          <div><strong>Date:</strong> ${esc(meeting.dateDisplay)}</div>
          <div><strong>Time:</strong> ${esc(timeRange)} IST</div>
          <div><strong>Venue:</strong> ${esc(meeting.venue)}</div>
          <div><strong>Agenda:</strong> ${esc(meeting.agenda)}</div>
        </div>
        ${portalUrl ? actionButton('View IMC Meetings in IMS', portalUrl) : ''}
      `)
    };
  },

  // ── 20. Follow-Up Deadline Updated (Trainer or Letter Follow-Up) ──────────
  followupDeadlineUpdated: ({ recipientName, referenceId, itemLabel, oldDueDateDisplay, newDueDateDisplay, newAllowedDays, reason, updatedByName, portalUrl }) => {
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return {
      subject: `[JPHRC IMS] Updated Due Date for ${itemLabel} – ${referenceId}`,
      html: baseTemplate(`
        <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${esc(recipientName || 'Staff Member')},</p>
        <h2 style="margin:0 0 18px; color:#1e3a8a; font-size:21px;">Action Deadline Updated</h2>
        <p style="color:#475569; font-size:14px; line-height:1.7;">The IMC Lead / Convenor (<strong>${esc(updatedByName)}</strong>) has updated the allowed time limit for your pending <strong>${esc(itemLabel)}</strong> under Incident <strong>${esc(referenceId)}</strong>.</p>
        <div style="background:#f8fafc; border:1px solid #cbd5e1; border-left:4px solid #2563eb; border-radius:8px; padding:14px 18px; margin:18px 0; font-size:13.5px; color:#1e293b; line-height:1.7;">
          ${oldDueDateDisplay ? `<div><strong>Previous Due Date:</strong> ${esc(oldDueDateDisplay)}</div>` : ''}
          <div><strong>New Due Date:</strong> ${esc(newDueDateDisplay)} (${esc(newAllowedDays)} day(s))</div>
          <div><strong>Reason:</strong> ${esc(reason)}</div>
        </div>
        <p style="color:#475569; font-size:13px;">Please complete the required action and submit your evidence in the IMS portal on or before the updated due date.</p>
        ${portalUrl ? actionButton('Open Incident in IMS', portalUrl) : ''}
      `)
    };
  },

  // ── 21. Follow-Up Overdue Reminder 1 (Employee / Trainer) ─────────────────
  followupReminder1: ({ recipientName, referenceId, itemLabel, dueDateDisplay, overdueDays, portalUrl }) => {
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return {
      subject: `[JPHRC IMS] Overdue Reminder: Pending ${itemLabel} Evidence – ${referenceId}`,
      html: baseTemplate(`
        <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${esc(recipientName || 'Staff Member')},</p>
        <h2 style="margin:0 0 18px; color:#b45309; font-size:21px;">Overdue Action Reminder</h2>
        <p style="color:#475569; font-size:14px; line-height:1.7;">The submission deadline for your assigned <strong>${esc(itemLabel)}</strong> under Incident <strong>${esc(referenceId)}</strong> passed on <strong>${esc(dueDateDisplay)}</strong> (${esc(overdueDays)} day(s) overdue) and no outcome/evidence has been submitted yet.</p>
        <div style="background:#fffbeb; border:1px solid #fcd34d; border-radius:8px; padding:14px 18px; margin:18px 0; color:#92400e; font-size:13px; line-height:1.6;">
          <strong>Immediate Action Required:</strong> Please sign in to the IMS portal (or activate your IMS account via <em>Create Account</em> using your official HR email if you haven't registered yet) and upload your completion evidence right away. Continued non-submission will be escalated to the Management Office.
        </div>
        ${portalUrl ? actionButton('Submit Evidence in IMS', portalUrl) : ''}
      `)
    };
  },

  // ── 22. Follow-Up Reminder 2 Escalation (Employee / Trainer) ──────────────
  followupReminder2Employee: ({ recipientName, referenceId, itemLabel, dueDateDisplay, overdueDays, portalUrl }) => {
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return {
      subject: `[JPHRC IMS] FINAL ESCALATION NOTICE: Overdue ${itemLabel} – ${referenceId}`,
      html: baseTemplate(`
        <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${esc(recipientName || 'Staff Member')},</p>
        <h2 style="margin:0 0 18px; color:#991b1b; font-size:21px;">Final Reminder — Escalated to Management Office</h2>
        <p style="color:#475569; font-size:14px; line-height:1.7;">Despite our earlier overdue reminder, your required <strong>${esc(itemLabel)}</strong> evidence for Incident <strong>${esc(referenceId)}</strong> (Due: <strong>${esc(dueDateDisplay)}</strong>, now <strong>${esc(overdueDays)} day(s) overdue</strong>) has still not been submitted.</p>
        <div style="background:#fef2f2; border:1px solid #fecaca; border-radius:8px; padding:14px 18px; margin:18px 0; color:#991b1b; font-size:13px; line-height:1.6;">
          <strong>Notice:</strong> This matter has now been formally escalated to the <strong>Management Office</strong> and the IMC Convenor. Please log in to IMS immediately and submit your required evidence.
        </div>
        ${portalUrl ? actionButton('Submit Evidence Now', portalUrl) : ''}
      `)
    };
  },

  // ── 23. Follow-Up Reminder 2 Escalation (Management Office Email) ─────────
  followupReminder2ManagementOffice: ({ referenceId, itemLabel, assigneeName, assigneeEmpId, assigneeDepartment, dueDateDisplay, overdueDays, allowedDays, portalUrl }) => {
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return {
      subject: `[JPHRC IMS] Escalation to Management Office: Overdue ${itemLabel} – ${referenceId}`,
      html: baseTemplate(`
        <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear Management Office,</p>
        <h2 style="margin:0 0 18px; color:#991b1b; font-size:21px;">Overdue Follow-Up Action Escalation</h2>
        <p style="color:#475569; font-size:14px; line-height:1.7;">This is an automated escalation notice from JPHRC IMS. A mandatory <strong>${esc(itemLabel)}</strong> follow-up remains unsubmitted even after the initial overdue reminder.</p>
        <div style="background:#fef2f2; border:1px solid #fecaca; border-left:4px solid #dc2626; border-radius:8px; padding:16px 20px; margin:18px 0; font-size:13.5px; color:#1e293b; line-height:1.7;">
          <div><strong>Incident Reference:</strong> ${esc(referenceId)}</div>
          <div><strong>Action Type:</strong> ${esc(itemLabel)}</div>
          <div><strong>Assigned Staff:</strong> ${esc(assigneeName)}${assigneeEmpId ? ` (${esc(assigneeEmpId)})` : ''}${assigneeDepartment ? ` — ${esc(assigneeDepartment)}` : ''}</div>
          <div><strong>Allowed Limit:</strong> ${esc(allowedDays || '—')} day(s)</div>
          <div><strong>Due Date:</strong> ${esc(dueDateDisplay)} (${esc(overdueDays)} day(s) overdue)</div>
        </div>
        ${portalUrl ? actionButton('View Incident in IMS', portalUrl) : ''}
      `)
    };
  },

  // ── 24. Letter Follow-Up Evidence Submitted (to IMC Convenor) ─────────────
  letterFollowupSubmitted: (incident, convenor, employeeName, portalUrl) => {
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return {
      subject: `[JPHRC IMS] Follow-Up Evidence Submitted – ${incident.reference_id}`,
      html: baseTemplate(`
        <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${esc(convenor.full_name || 'IMC Convenor')},</p>
        <h2 style="margin:0 0 18px; color:#065f46; font-size:21px;">Follow-Up Evidence Submitted for Review</h2>
        <p style="color:#475569; font-size:14px; line-height:1.7;"><strong>${esc(employeeName)}</strong> has submitted follow-up outcome notes and supporting evidence for a formal directive under Incident <strong>${esc(incident.reference_id)}</strong>. Please review and either verify or request rework.</p>
        ${portalUrl ? actionButton('Review Follow-Up Evidence', portalUrl) : ''}
      `)
    };
  },

  // ── 25. Follow-Up Rework Requested (to Employee / Trainer) ────────────────
  followupReworkRequested: ({ recipientName, referenceId, itemLabel, reworkNotes, newDueDateDisplay, portalUrl }) => {
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return {
      subject: `[JPHRC IMS] Action Required: Rework Requested on ${itemLabel} – ${referenceId}`,
      html: baseTemplate(`
        <p style="margin:0 0 6px; color:#64748b; font-size:13px;">Dear ${esc(recipientName || 'Staff Member')},</p>
        <h2 style="margin:0 0 18px; color:#b45309; font-size:21px;">Rework / Additional Evidence Requested</h2>
        <p style="color:#475569; font-size:14px; line-height:1.7;">The IMC Lead / Convenor reviewed your submitted <strong>${esc(itemLabel)}</strong> evidence for Incident <strong>${esc(referenceId)}</strong> and requested rework / additional documentation.</p>
        <div style="background:#fffbeb; border:1px solid #fcd34d; border-radius:8px; padding:14px 18px; margin:18px 0; color:#92400e; font-size:13.5px; line-height:1.6;">
          <div><strong>IMC Remarks:</strong> ${esc(reworkNotes)}</div>
          ${newDueDateDisplay ? `<div style="margin-top:6px;"><strong>Revised Submission Due Date:</strong> ${esc(newDueDateDisplay)}</div>` : ''}
        </div>
        ${portalUrl ? actionButton('Resubmit Evidence in IMS', portalUrl) : ''}
      `)
    };
  },

};

// ─── Email Validation Helper ───────────────────────────────────────────────────
const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

const isValidEmail = (email) => {
  if (!email || typeof email !== 'string') return false;
  const trimmed = email.trim();
  return trimmed.length <= 254 && EMAIL_REGEX.test(trimmed);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ─── Send Email Helper with Exponential Backoff Retries ────────────────────────
const sendEmail = async (to, templateData, options = {}) => {
  if (!to || !templateData) return false;

  const cleanRecipient = String(to).trim();

  // 1. Strict RFC Syntax Validation
  if (!isValidEmail(cleanRecipient)) {
    console.warn(`[Email Validation Failed] Invalid email address rejected: "${to}" for subject: "${templateData.subject}"`);
    try {
      const userRes = await query('SELECT id FROM users WHERE email = $1 LIMIT 1', [cleanRecipient]);
      await query(
        `INSERT INTO communication_logs (user_id, recipient_contact, type, subject, status, error_message)
         VALUES ($1, $2, 'EMAIL', $3, 'FAILED', $4)`,
        [userRes.rows[0]?.id || null, cleanRecipient, templateData.subject || 'No Subject', 'Invalid email format rejected by RFC validator']
      );
    } catch (_) {}
    return false;
  }

  // 2. Authentication processes (signup, welcome email, password reset, OTP, credentials) are always permitted.
  const isAuth = Boolean(
    options.isAuth ||
    templateData.isAuth ||
    templateData.subject?.toLowerCase().includes('welcome') ||
    templateData.subject?.toLowerCase().includes('otp') ||
    templateData.subject?.toLowerCase().includes('password')
  );

  // 3. System Configuration Check
  if (!isAuth) {
    try {
      const cfgRes = await query("SELECT value FROM system_config WHERE key = 'email_notifications_enabled'");
      const enabled = cfgRes.rows.length === 0 || cfgRes.rows[0].value === 'true';
      if (!enabled) {
        console.log(`[Email Skipped] General email notifications are disabled in system settings. Skipped sending "${templateData.subject}" to ${cleanRecipient}`);
        try {
          const userRes = await query('SELECT id FROM users WHERE email = $1 LIMIT 1', [cleanRecipient]);
          await query(
            `INSERT INTO communication_logs (user_id, recipient_contact, type, subject, status, error_message)
             VALUES ($1, $2, 'EMAIL', $3, 'FAILED', $4)`,
            [userRes.rows[0]?.id || null, cleanRecipient, templateData.subject, 'Email notifications disabled in System Settings']
          );
        } catch (_) {}
        return true;
      }
    } catch (cfgErr) {
      console.warn('[Email Config Check Warning]', cfgErr.message);
    }
  }

  // 4. Staging / Mock Email Trap (Safeguard)
  // Suppresses outgoing emails to protect real staff in staging/dev, but permits authorized testing to hospitalsjaiprakash@gmail.com
  const isAuthorizedTestRecipient = cleanRecipient.toLowerCase() === 'hospitalsjaiprakash@gmail.com' || cleanRecipient.toLowerCase() === process.env.TEST_EMAIL_WHITELIST?.toLowerCase();
  if ((process.env.EMAIL_SAFE_MODE === 'mock' || process.env.EMAIL_LOG_ONLY === 'true') && !isAuthorizedTestRecipient && !options.forceRealSend) {
    console.log(`[STAGING EMAIL TRAP] Suppressed outgoing email to: ${cleanRecipient}, Subject: "${templateData.subject}"`);
    try {
      const userRes = await query('SELECT id FROM users WHERE email = $1 LIMIT 1', [cleanRecipient]);
      await query(
        `INSERT INTO communication_logs (user_id, recipient_contact, type, subject, status)
         VALUES ($1, $2, 'EMAIL', $3, 'SENT')`,
        [userRes.rows[0]?.id || null, cleanRecipient, `[STAGING TRAP] ${templateData.subject}`]
      );
    } catch (_) {}
    return true;
  }

  // 5. Development preview when SMTP credentials are placeholders
  if (
    !process.env.SMTP_USER ||
    !process.env.SMTP_PASS ||
    process.env.SMTP_USER === 'your-gmail@gmail.com' ||
    process.env.SMTP_PASS === 'xxxx-xxxx-xxxx-xxxx'
  ) {
    console.log(`\n=================== [DEV EMAIL PREVIEW] ===================`);
    console.log(`To: ${cleanRecipient}`);
    console.log(`Subject: ${templateData.subject}`);
    console.log(`Note: SMTP not configured with real credentials in .env. Email simulated.`);
    console.log(`===========================================================\n`);

    try {
      const userRes = await query('SELECT id FROM users WHERE email = $1 LIMIT 1', [cleanRecipient]);
      await query(
        `INSERT INTO communication_logs (user_id, recipient_contact, type, subject, status)
         VALUES ($1, $2, 'EMAIL', $3, 'SENT')`,
        [userRes.rows[0]?.id || null, cleanRecipient, templateData.subject]
      );
    } catch (dbErr) {
      console.warn('[Email Log Error]', dbErr.message);
    }

    return true;
  }

  // 6. Build Mail Options with Full Header and Attachment Support
  const mailOptions = {
    from: process.env.FROM_EMAIL || `"JPHRC IMS" <${process.env.SMTP_USER}>`,
    replyTo: process.env.REPLY_TO_EMAIL || process.env.FROM_EMAIL || `"JPHRC IMS" <${process.env.SMTP_USER}>`,
    to: cleanRecipient,
    subject: templateData.subject,
    html: templateData.html,
    text: templateData.text || undefined,
    attachments: templateData.attachments || options.attachments || undefined,
    headers: {
      'X-Entity-Ref-ID': templateData.referenceId || Date.now().toString(),
      'X-Mailer': 'JPHRC-IMS-Mailer/1.0',
    },
  };

  // 7. Resilient Dispatch with Exponential Backoff Retry (Up to 3 Attempts)
  const MAX_RETRIES = 3;
  const RETRY_DELAYS_MS = [0, 2000, 5000]; // immediate, 2s, 5s

  let lastError = null;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      if (attempt > 1) {
        const delay = RETRY_DELAYS_MS[attempt - 1] || 3000;
        console.log(`[SMTP Retry] Retrying email to: ${cleanRecipient} (Attempt ${attempt}/${MAX_RETRIES} after ${delay}ms delay)...`);
        await sleep(delay);
      }

      const info = await transporter.sendMail(mailOptions);
      console.log(`[Email SENT] To: ${cleanRecipient} | Subject: "${templateData.subject}" | ID: ${info.messageId}`);

      try {
        const userRes = await query('SELECT id FROM users WHERE email = $1 LIMIT 1', [cleanRecipient]);
        await query(
          `INSERT INTO communication_logs (user_id, recipient_contact, type, subject, status)
           VALUES ($1, $2, 'EMAIL', $3, 'SENT')`,
          [userRes.rows[0]?.id || null, cleanRecipient, templateData.subject]
        );
      } catch (dbErr) {
        console.warn('[Email Log Error]', dbErr.message);
      }

      return true;
    } catch (err) {
      lastError = err;
      console.warn(`[SMTP Attempt ${attempt}/${MAX_RETRIES} Failed] To: ${cleanRecipient} | Error: ${err.message}`);

      // If error indicates bad recipient or permanent reject (5xx), do not retry
      if (err.responseCode && err.responseCode >= 500 && err.responseCode < 600) {
        console.warn(`[SMTP Permanent 5xx Rejection] Non-retryable error for ${cleanRecipient}: ${err.message}`);
        break;
      }
    }
  }

  // 8. If all retries fail, log failure in communication_logs
  console.error(`[Email FINAL FAILURE] To: ${cleanRecipient} | Final Error: ${lastError?.message}`);
  try {
    const userRes = await query('SELECT id FROM users WHERE email = $1 LIMIT 1', [cleanRecipient]);
    await query(
      `INSERT INTO communication_logs (user_id, recipient_contact, type, subject, status, error_message)
       VALUES ($1, $2, 'EMAIL', $3, 'FAILED', $4)`,
      [userRes.rows[0]?.id || null, cleanRecipient, templateData.subject, lastError?.message || 'SMTP delivery failure']
    );
  } catch (dbErr) {
    console.warn('[Email Log Error]', dbErr.message);
  }

  return false;
};

// ─── Bulk send helper ─────────────────────────────────────────────────────────
const sendBulkEmail = async (recipients, templateFn, options = {}) => {
  if (!Array.isArray(recipients) || recipients.length === 0) return;
  const results = await Promise.allSettled(
    recipients.map(r => sendEmail(r.email, templateFn(r), options))
  );
  const failed = results.filter(r => r.status === 'rejected' || r.value === false).length;
  if (failed > 0) {
    console.warn(`[Email Bulk] ${failed}/${recipients.length} emails failed delivery.`);
  }
};

module.exports = { sendEmail, sendBulkEmail, templates, isValidEmail };
