/**
 * Centralized Object-Level Authorization (BOLA / IDOR) Helpers
 *
 * Enforces consistent access control across incidents, attachments,
 * formal disciplinary letters, PDFs, training assignments, and employee search.
 */

const { query } = require('../config/database');
const { getExpandedDepartmentsForUser } = require('./departmentGroups');

/**
 * Returns true if the user's ACTIVE role view is a privileged governance or administration role
 * (System Admin, IMC, or Head Management). Permanent eligibility flags do not bypass Staff View.
 */
function isPrivilegedRole(user) {
  if (!user) return false;
  return ['system_admin', 'head_management', 'imc'].includes(user.role);
}

/**
 * Resolve an incident UUID (accepting either UUID or reference_id safely).
 */
async function resolveIncidentRecord(incidentId) {
  if (!incidentId) return null;
  const res = await query(
    `SELECT id, reporter_id, redirect_requested_by_user_id
     FROM incidents
     WHERE id::text = $1 OR reference_id = $1
     LIMIT 1`,
    [String(incidentId)]
  );
  return res.rows[0] || null;
}

/**
 * Returns unified Reviewer eligibility and active assigned Incident Categories
 * strictly from explicit active assignments in category_feedback_assignees.
 * HR designation or legacy department HOD columns NEVER grant Reviewer access.
 */
async function getReviewerScope(userId) {
  if (!userId) return { isReviewer: false, assignedCategories: [] };
  try {
    const res = await query(
      `SELECT ic.id, ic.name
       FROM category_feedback_assignees cfa
       JOIN incident_categories ic ON ic.id = cfa.category_id
       WHERE cfa.user_id = $1 AND cfa.is_active = TRUE AND ic.is_active = TRUE
       ORDER BY ic.name ASC`,
      [userId]
    );
    return { isReviewer: res.rows.length > 0, assignedCategories: res.rows };
  } catch (err) {
    return { isReviewer: false, assignedCategories: [] };
  }
}

/**
 * Verify whether a user is authorized to access an incident and its related artifacts.
 *
 * Authorized participants:
 *  - Privileged roles: system_admin, head_management, imc (including committee flags)
 *  - Incident reporter
 *  - Redirect requester
 *  - Assigned investigators (investigators.investigator_id)
 *  - Assigned trainers (incident_trainers.trainer_id)
 *  - Responsible employees (incident_responsible_employees.employee_id)
 *  - Assigned category reviewers (category_feedback_assignees.user_id)
 *  - Authors who previously submitted feedback on the incident (retained after reassignment)
 *  - Recipients / CCs of approved/dispatched formal letters for the incident
 */
async function canUserAccessIncident(user, incidentId) {
  if (!user || !incidentId) return false;
  if (isPrivilegedRole(user)) return true;

  const incident = await resolveIncidentRecord(incidentId);
  if (!incident) return false;

  const userId = user.id;
  const empCode = String(user.employee_id || '').trim();

  if (incident.reporter_id === userId || incident.redirect_requested_by_user_id === userId) {
    return true;
  }

  const participantRes = await query(
    `SELECT 1 FROM investigators WHERE incident_id = $1 AND investigator_id = $2
     UNION ALL
     SELECT 1 FROM incident_trainers WHERE incident_id = $1 AND trainer_id = $2
     UNION ALL
     SELECT 1 FROM incident_responsible_employees WHERE incident_id = $1 AND employee_id = $2
     UNION ALL
     SELECT 1 FROM feedbacks WHERE incident_id = $1 AND author_id = $2
     UNION ALL
     SELECT 1
     FROM incident_category_links icl
     JOIN incident_categories ic ON ic.id = icl.category_id
     JOIN category_feedback_assignees cfa ON cfa.category_id = icl.category_id
     WHERE icl.incident_id = $1 AND cfa.user_id = $2 AND cfa.is_active = TRUE AND ic.is_active = TRUE
     UNION ALL
     SELECT 1
     FROM incident_letters l
     WHERE l.incident_id = $1
       AND l.status IN ('approved', 'dispatched')
       AND (
         l.employee_id = $2::text
         OR ($3 <> '' AND LOWER(l.employee_id) = LOWER($3))
         OR ($3 <> '' AND LOWER(COALESCE(l.recipient_emp_no, '')) = LOWER($3))
         OR EXISTS (
           SELECT 1
           FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(COALESCE(l.cc_recipients, '[]'::jsonb)) = 'array'
                  THEN COALESCE(l.cc_recipients, '[]'::jsonb)
                  ELSE '[]'::jsonb END
           ) AS cc
           WHERE jsonb_typeof(cc) = 'object'
             AND (
               cc->>'user_id' = $2::text
               OR cc->>'id' = $2::text
               OR ($3 <> '' AND LOWER(COALESCE(cc->>'employee_id', '')) = LOWER($3))
             )
         )
       )
     LIMIT 1`,
    [incident.id, userId, empCode]
  );

  if (participantRes.rows.length > 0) {
    return true;
  }

  // Active Category Reviewers may also view incidents reported by or involving
  // active team members within their configured HR Department Group (My Team).
  const reviewerDept = String(user.department || '').trim();
  if (reviewerDept) {
    const { isReviewer } = await getReviewerScope(userId);
    if (isReviewer) {
      const { normalizedDepartments } = await getExpandedDepartmentsForUser(reviewerDept);
      if (normalizedDepartments.length > 0) {
        const teamIncRes = await query(
          `SELECT 1
           FROM incidents i
           LEFT JOIN users rep_u ON rep_u.id = i.reporter_id
           LEFT JOIN master_employees rep_m ON LOWER(TRIM(rep_m.employee_id)) = LOWER(TRIM(rep_u.employee_id))
           WHERE i.id = $1
             AND (
               LOWER(TRIM(COALESCE(rep_m.department, rep_u.department, ''))) = ANY($2::text[])
               OR EXISTS (
                 SELECT 1
                 FROM incident_responsible_employees ire
                 JOIN users ru ON ru.id = ire.employee_id
                 LEFT JOIN master_employees rm ON LOWER(TRIM(rm.employee_id)) = LOWER(TRIM(ru.employee_id))
                 WHERE ire.incident_id = i.id
                   AND LOWER(TRIM(COALESCE(rm.department, ru.department, ''))) = ANY($2::text[])
               )
             )
           LIMIT 1`,
          [incident.id, normalizedDepartments]
        );
        if (teamIncRes.rows.length > 0) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Returns the incident categories linked to an incident for which the given user
 * is an active assigned reviewer in category_feedback_assignees.
 */
async function getUserAssignedCategoriesForIncident(user, incidentId) {
  if (!user || !incidentId) return [];

  const res = await query(
    `SELECT DISTINCT ic.id, ic.name
     FROM incident_category_links icl
     JOIN incident_categories ic ON ic.id = icl.category_id
     JOIN category_feedback_assignees cfa ON cfa.category_id = ic.id
     WHERE icl.incident_id::text = $1
       AND cfa.user_id = $2
       AND cfa.is_active = TRUE
       AND ic.is_active = TRUE
     ORDER BY ic.name ASC`,
    [String(incidentId), user.id]
  );

  return res.rows;
}

/**
 * Legacy department-based letter visibility has been retired; preserved as no-op signature
 * for any caller expecting a Set.
 */
async function getUserManagedDepartmentsForIncident() {
  return new Set();
}

/**
 * Determine whether a non-privileged user may view a specific formal letter record
 * inside the IMS portal.
 *
 * Policy: Formal letters (including employee notices and trainer appointment letters)
 * are exclusively viewable inside the portal by active privileged roles
 * (system_admin, imc, head_management). Primary recipients and CC recipients retain
 * Incident Story access via canUserAccessIncident(), but may not view or download
 * letters inside the portal.
 */
function canNonPrivilegedUserViewLetter() {
  return false;
}

const INTERNAL_LETTER_EVENT_TYPES = new Set([
  'LETTER_DRAFTED',
  'LETTER_REVISED',
  'LETTER_DELETED',
  'LETTERS_SUBMITTED_TO_MGMT',
  'LETTERS_RETURNED_FOR_REVISION',
  'IMC_MEETING_SCHEDULED',
  'IMC_MEETING_RESCHEDULED',
  'IMC_MEETING_COMPLETED',
  'IMC_MEETING_CANCELLED',
  'IMC_MEETING_REMINDER_SENT'
]);

const INTERNAL_LETTER_AUDIT_ACTIONS = new Set([
  'LETTER_DRAFTED',
  'LETTER_REVISED',
  'LETTER_DELETED',
  'LETTERS_SUBMITTED_TO_MGMT',
  'LETTERS_RETURNED_FOR_REVISION',
  'IMC_MEETING_SCHEDULED',
  'IMC_MEETING_RESCHEDULED',
  'IMC_MEETING_COMPLETED',
  'IMC_MEETING_CANCELLED'
]);

const SANITIZED_FOLLOWUP_EVENT_TYPES = new Set([
  'LETTER_FOLLOWUP_SUBMITTED',
  'LETTER_FOLLOWUP_VERIFIED',
  'LETTER_FOLLOWUP_REWORK_REQUESTED',
  'FOLLOWUP_DEADLINE_MODIFIED',
  'FOLLOWUP_REMINDER_1_SENT',
  'FOLLOWUP_REMINDER_2_ESCALATED',
  'MGMT_FOLLOWUP_CLOSED'
]);

const TRAINER_LETTER_CONTENT_FIELDS = [
  'appointment_letter_id',
  'letter_reference_number',
  'letter_date',
  'letter_subject',
  'letter_salutation',
  'letter_body_text',
  'letter_qr_code_url',
  'letter_cc_recipients',
  'letter_status'
];

/**
 * Strip monetary penalty amounts from a responsible employee record for non-privileged users.
 */
function sanitizeResponsibleEmployeeForUser(user, emp) {
  if (isPrivilegedRole(user) || !emp || typeof emp !== 'object') {
    return emp;
  }
  const sanitized = { ...emp };
  delete sanitized.penalty_amount;
  delete sanitized.penaltyAmount;
  delete sanitized.penalty_amount_words;
  delete sanitized.penaltyAmountWords;
  return sanitized;
}

/**
 * Strip monetary penalty amounts from an incident record (and nested responsible_employees)
 * for non-privileged users.
 */
function sanitizeIncidentForUser(user, incidentRow) {
  if (isPrivilegedRole(user) || !incidentRow || typeof incidentRow !== 'object') {
    return incidentRow;
  }
  const sanitized = { ...incidentRow };
  sanitized.penalty_amount = null;
  sanitized.penalty_amount_words = null;
  if (Array.isArray(sanitized.responsible_employees)) {
    sanitized.responsible_employees = sanitized.responsible_employees.map((emp) =>
      sanitizeResponsibleEmployeeForUser(user, emp)
    );
  }
  if (Array.isArray(sanitized.imc_responsible_employees)) {
    sanitized.imc_responsible_employees = sanitized.imc_responsible_employees.map((emp) =>
      sanitizeResponsibleEmployeeForUser(user, emp)
    );
  } else if (typeof sanitized.imc_responsible_employees === 'string' && sanitized.imc_responsible_employees.trim()) {
    try {
      const parsed = JSON.parse(sanitized.imc_responsible_employees);
      if (Array.isArray(parsed)) {
        sanitized.imc_responsible_employees = JSON.stringify(
          parsed.map((emp) => sanitizeResponsibleEmployeeForUser(user, emp))
        );
      }
    } catch (_) {
      // keep non-JSON string as-is
    }
  }
  return sanitized;
}

/**
 * Strip trainer appointment letter contents & PDF linkage for non-privileged users,
 * leaving only a boolean indicator that an appointment letter was dispatched.
 */
function sanitizeTrainerForUser(user, trainerRow) {
  if (!trainerRow || typeof trainerRow !== 'object') {
    return trainerRow;
  }
  const letterDispatched = Boolean(
    trainerRow.appointment_letter_id || trainerRow.letter_reference_number
  );
  if (isPrivilegedRole(user)) {
    return { ...trainerRow, letter_dispatched: letterDispatched };
  }
  const sanitized = { ...trainerRow, letter_dispatched: letterDispatched };
  for (const field of TRAINER_LETTER_CONTENT_FIELDS) {
    delete sanitized[field];
  }
  return sanitized;
}

/**
 * Filter/redact incident audit_logs (timelineEvents) for non-privileged users so
 * internal letter drafting actions and dispatch counts/metadata are never exposed.
 */
function sanitizeAuditLogsForUser(user, logs = []) {
  if (isPrivilegedRole(user) || !Array.isArray(logs)) {
    return logs;
  }
  return logs
    .filter((entry) => !INTERNAL_LETTER_AUDIT_ACTIONS.has(entry.action))
    .map((entry) => {
      if (
        entry.action === 'LETTERS_DISPATCHED_TRAINING_ACTIVE' ||
        entry.action === 'LETTERS_DISPATCHED_AND_CLOSED'
      ) {
        return { ...entry, details: { dispatched: true } };
      }
      return entry;
    });
}

function stripPenaltyFieldsFromPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload;
  }
  const cloned = { ...payload };
  delete cloned.penalty_amount;
  delete cloned.penaltyAmount;
  delete cloned.penalty_amount_words;
  delete cloned.penaltyAmountWords;

  if (Array.isArray(cloned.responsible_employees)) {
    cloned.responsible_employees = cloned.responsible_employees.map((emp) =>
      sanitizeResponsibleEmployeeForUser(null, emp)
    );
  }
  if (Array.isArray(cloned.responsibleEmployees)) {
    cloned.responsibleEmployees = cloned.responsibleEmployees.map((emp) =>
      sanitizeResponsibleEmployeeForUser(null, emp)
    );
  }
  return cloned;
}

/**
 * Filter and redact incident timeline events for non-privileged users:
 * - Drops internal draft/revision letter events.
 * - Redacts LETTERS_APPROVED_DISPATCHED so only a generic dispatch notice is visible.
 * - Strips monetary penalty amounts and words from all event payloads.
 */
function filterIncidentEventsForUser(user, events = []) {
  if (isPrivilegedRole(user) || !Array.isArray(events)) {
    return events;
  }
  return events
    .filter((ev) => !INTERNAL_LETTER_EVENT_TYPES.has(ev.event_type))
    .map((ev) => {
      if (ev.event_type === 'LETTERS_APPROVED_DISPATCHED') {
        return {
          ...ev,
          title: 'Formal Letter Dispatched',
          summary: 'Official letter has been dispatched.',
          payload: { dispatched: true, redacted: true }
        };
      }
      if (SANITIZED_FOLLOWUP_EVENT_TYPES.has(ev.event_type) && ev.payload && typeof ev.payload === 'object') {
        const cleaned = stripPenaltyFieldsFromPayload(ev.payload);
        delete cleaned.referenceNumber;
        delete cleaned.reference_number;
        delete cleaned.subject;
        delete cleaned.letterSubject;
        delete cleaned.templateType;
        delete cleaned.template_type;
        delete cleaned.bodyText;
        delete cleaned.body_text;
        return {
          ...ev,
          payload: cleaned
        };
      }
      if (ev.payload && typeof ev.payload === 'object') {
        return {
          ...ev,
          payload: stripPenaltyFieldsFromPayload(ev.payload)
        };
      }
      return ev;
    });
}

module.exports = {
  isPrivilegedRole,
  getReviewerScope,
  canUserAccessIncident,
  getUserAssignedCategoriesForIncident,
  getUserManagedDepartmentsForIncident,
  canNonPrivilegedUserViewLetter,
  sanitizeResponsibleEmployeeForUser,
  sanitizeIncidentForUser,
  sanitizeTrainerForUser,
  sanitizeAuditLogsForUser,
  filterIncidentEventsForUser
};
