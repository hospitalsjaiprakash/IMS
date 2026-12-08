const { query: defaultQuery } = require('../config/database');

const IST_TIMEZONE = 'Asia/Kolkata';

/**
 * Format a Date (default: now) as YYYY-MM-DD in Indian Standard Time (Asia/Kolkata).
 */
function getIstDateString(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * Return current HH:MM (24h) in Indian Standard Time (Asia/Kolkata).
 */
function getIstTimeString(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: IST_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value || '00';
  return `${get('hour')}:${get('minute')}`;
}

/**
 * Normalize a Date object or YYYY-MM-DD / ISO string to YYYY-MM-DD.
 */
function toIsoDateOnly(val) {
  if (!val) return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const d = new Date(trimmed);
    if (!Number.isNaN(d.getTime())) return getIstDateString(d);
    return null;
  }
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return getIstDateString(val);
  }
  return null;
}

/**
 * Add an integer number of calendar days to a YYYY-MM-DD date string safely (UTC calendar math).
 */
function addDaysToIsoDate(isoDate, days) {
  const base = toIsoDateOnly(isoDate) || getIstDateString();
  const [y, m, d] = base.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + parseInt(days, 10)));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Return whole calendar day difference (isoDateB - isoDateA).
 */
function diffIsoDays(isoDateA, isoDateB) {
  const a = toIsoDateOnly(isoDateA);
  const b = toIsoDateOnly(isoDateB);
  if (!a || !b) return 0;
  const [ya, ma, da] = a.split('-').map(Number);
  const [yb, mb, db] = b.split('-').map(Number);
  const msA = Date.UTC(ya, ma - 1, da);
  const msB = Date.UTC(yb, mb - 1, db);
  return Math.round((msB - msA) / 86400000);
}

/**
 * Validate whether a meeting date (YYYY-MM-DD) and start time (HH:MM or HH:MM:SS)
 * are strictly in the future relative to current IST clock.
 */
function isFutureIstDateTime(meetingDateStr, startTimeStr) {
  const dateIso = toIsoDateOnly(meetingDateStr);
  if (!dateIso || !startTimeStr) return false;
  const todayIso = getIstDateString();
  if (dateIso > todayIso) return true;
  if (dateIso < todayIso) return false;
  const cleanTime = String(startTimeStr).trim().slice(0, 5);
  const nowTime = getIstTimeString();
  return cleanTime > nowTime;
}

/**
 * Format YYYY-MM-DD into DD-MM-YYYY for human-friendly notices/emails.
 */
function formatIsoDateDisplay(isoDate) {
  const clean = toIsoDateOnly(isoDate);
  if (!clean) return String(isoDate || '');
  const [y, m, d] = clean.split('-');
  return `${d}-${m}-${y}`;
}

/**
 * Format HH:MM(:SS) into 12-hour hh:mm AM/PM for notices/emails.
 */
function formatTimeDisplay(timeStr) {
  if (!timeStr) return '';
  const parts = String(timeStr).trim().split(':');
  const h = parseInt(parts[0], 10);
  const m = (parts[1] || '00').slice(0, 2);
  if (Number.isNaN(h)) return String(timeStr);
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12).padStart(2, '0')}:${m} ${period}`;
}

/**
 * Strictly enforce IMC Lead / Convenor ONLY (excludes System Admin, regular IMC Members, Management).
 */
function isStrictImcConvenor(user) {
  return Boolean(user && user.role === 'imc' && user.is_imc_lead === true);
}

/**
 * Fetch active IMC Lead / Convenor recipient(s).
 * Checks permanent `is_imc_lead = TRUE` flag so Convenors do not miss alerts while temporarily in Staff View.
 * If zero active Convenors exist, falls back to active System Administrators with `isFallbackToAdmin: true`.
 */
async function getActiveImcConvenorRecipients(queryFn = defaultQuery, options = {}) {
  const excludeUserId = options.excludeUserId || null;
  const params = [];
  let excludeSql = '';
  if (excludeUserId) {
    params.push(excludeUserId);
    excludeSql = ` AND id != $1`;
  }

  const convenorsRes = await queryFn(
    `SELECT id, email, full_name, employee_id
     FROM users
     WHERE is_imc_lead = TRUE
       AND is_active = TRUE${excludeSql}
     ORDER BY full_name ASC`,
    params
  );

  if (convenorsRes.rows.length > 0) {
    return { recipients: convenorsRes.rows, isFallbackToAdmin: false };
  }

  // Fallback to active System Admins ONLY if there are zero active Convenors in the entire system
  const anyConvenorCheck = excludeUserId
    ? await queryFn(`SELECT 1 FROM users WHERE is_imc_lead = TRUE AND is_active = TRUE LIMIT 1`)
    : { rows: [] };

  if (anyConvenorCheck.rows.length > 0) {
    // Another convenor does exist (it was just the excluded actor), so no fallback needed
    return { recipients: [], isFallbackToAdmin: false };
  }

  const adminsRes = await queryFn(
    `SELECT id, email, full_name, employee_id
     FROM users
     WHERE (role = 'system_admin' OR is_system_admin = TRUE)
       AND is_active = TRUE${excludeSql}
     ORDER BY full_name ASC`,
    params
  );

  return { recipients: adminsRes.rows, isFallbackToAdmin: true };
}

/**
 * Fetch the live list of all active IMC Committee members (including Convenors)
 * for offline committee meeting notifications and reminders.
 */
async function getActiveImcCommitteeRecipients(queryFn = defaultQuery) {
  const res = await queryFn(
    `SELECT id, email, full_name, employee_id, is_imc_lead
     FROM users
     WHERE (role = 'imc' OR is_imc_member = TRUE OR is_imc_lead = TRUE)
       AND is_active = TRUE
     ORDER BY is_imc_lead DESC, full_name ASC`
  );
  return res.rows;
}

/**
 * Determine if a given user matches the primary recipient of a formal letter.
 */
function isPrimaryLetterRecipient(user, letter) {
  if (!user || !letter) return false;
  const userId = String(user.id || '').trim();
  const userEmpCode = String(user.employee_id || '').trim().toLowerCase();
  const letterEmpId = String(letter.employee_id || '').trim();
  const letterEmpNo = String(letter.recipient_emp_no || '').trim().toLowerCase();

  if (userId && letterEmpId && letterEmpId === userId) return true;
  if (userEmpCode && letterEmpId && letterEmpId.toLowerCase() === userEmpCode) return true;
  if (userEmpCode && letterEmpNo && letterEmpNo === userEmpCode) return true;
  return false;
}

/**
 * Recompute the authoritative post-dispatch incident status cleanly across both
 * Formal Letter Follow-Ups and Mandatory Training so multiple letters & Dual Track
 * never conflict or prematurely close / advance to Management.
 */
async function recalculatePostDispatchIncidentStatus(clientOrPool, incidentId) {
  const runner = clientOrPool && clientOrPool.query ? clientOrPool : { query: defaultQuery };

  const incRes = await runner.query(
    `SELECT id, status, needs_training, training_completed FROM incidents WHERE id = $1`,
    [incidentId]
  );
  if (!incRes.rows.length) return null;
  const inc = incRes.rows[0];

  // Never override pre-dispatch or terminal statuses
  if (['closed', 'resolved', 'withdrawn', 'locked'].includes(inc.status)) {
    return inc.status;
  }

  // 1. Inspect non-trainer formal letters that require follow-up
  const lettersRes = await runner.query(
    `SELECT id, status, requires_followup, followup_status
     FROM incident_letters
     WHERE incident_id = $1
       AND template_type NOT IN ('trainer_appointment', 'trainer_appointment_letter')`,
    [incidentId]
  );

  const hasUnapprovedLetters = lettersRes.rows.some((l) =>
    ['draft', 'drafted', 'rejected', 'submitted_to_management'].includes(l.status)
  );
  if (hasUnapprovedLetters) {
    return inc.status;
  }

  const followupLetters = lettersRes.rows.filter(
    (l) => l.requires_followup === true && ['approved', 'dispatched'].includes(l.status)
  );

  const hasPendingFollowup = followupLetters.some((l) =>
    !l.followup_status || ['pending', 'rework_requested'].includes(l.followup_status)
  );
  const hasSubmittedFollowup = followupLetters.some((l) => l.followup_status === 'submitted');
  const allFollowupsVerified =
    followupLetters.length > 0 &&
    followupLetters.every((l) => ['verified_by_imc', 'closed'].includes(l.followup_status));

  // 2. Inspect training state
  let needsTraining = Boolean(inc.needs_training) && !Boolean(inc.training_completed);
  if (!needsTraining) {
    const respTr = await runner.query(
      `SELECT COUNT(*) FROM incident_responsible_employees
       WHERE incident_id = $1 AND needs_training = TRUE AND (training_completed IS NULL OR training_completed = FALSE)`,
      [incidentId]
    );
    needsTraining = parseInt(respTr.rows[0]?.count || '0', 10) > 0;
  }

  const trainersRes = await runner.query(
    `SELECT id, status FROM incident_trainers WHERE incident_id = $1 ORDER BY created_at ASC`,
    [incidentId]
  );
  const latestTrainer = trainersRes.rows[trainersRes.rows.length - 1] || null;
  const trainingVerified = Boolean(
    !needsTraining ||
      (latestTrainer && ['verified', 'verified_by_imc', 'closed'].includes(latestTrainer.status))
  );

  // 3. Determine authoritative next status
  let nextStatus = inc.status;

  if (!needsTraining && followupLetters.length === 0) {
    nextStatus = 'closed';
  } else if (trainingVerified && (followupLetters.length === 0 || allFollowupsVerified)) {
    // Everything required (training and/or letter follow-ups) has been verified by IMC -> ready for Management final sign-off
    nextStatus = 'with_head_management';
  } else if (needsTraining && !trainingVerified) {
    // Training is still active -> prioritize active training status
    if (!latestTrainer) {
      nextStatus = 'pending_trainer_assignment';
    } else if (latestTrainer.status === 'completed') {
      nextStatus = 'pending_imc_training_review';
    } else {
      nextStatus = 'training_in_progress';
    }
  } else if (hasPendingFollowup) {
    // At least one follow-up letter is still waiting on the employee (or rework)
    nextStatus = 'pending_letter_followup';
  } else if (hasSubmittedFollowup) {
    // All remaining follow-up letters have been submitted and await IMC verification
    nextStatus = 'pending_imc_followup_review';
  }

  return nextStatus;
}

module.exports = {
  IST_TIMEZONE,
  getIstDateString,
  getIstTimeString,
  toIsoDateOnly,
  addDaysToIsoDate,
  diffIsoDays,
  isFutureIstDateTime,
  formatIsoDateDisplay,
  formatTimeDisplay,
  isStrictImcConvenor,
  getActiveImcConvenorRecipients,
  getActiveImcCommitteeRecipients,
  isPrimaryLetterRecipient,
  recalculatePostDispatchIncidentStatus
};
