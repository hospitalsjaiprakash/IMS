const { numberToWords } = require('./numberToWords');

/**
 * Format a date consistently as DD-MM-YYYY for official hospital letters.
 */
function formatLetterDate(d) {
  const date = d ? new Date(d) : new Date();
  if (isNaN(date.getTime())) return String(d || '');
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return `${day}-${month}-${year}`;
}

/**
 * Canonical catalog of dynamic placeholder tokens supported in Letter Templates.
 * Served to Admin UI for one-click insertion and live preview hydration.
 */
const PLACEHOLDER_CATALOG = [
  // Employee / Recipient
  { group: 'Employee / Recipient', token: '{{employee_name}}', key: 'employee_name', label: 'Employee Name', scope: 'all', sample: 'Rahul Sharma' },
  { group: 'Employee / Recipient', token: '{{employee_id}}', key: 'employee_id', label: 'Employee ID', scope: 'all', sample: '10425' },
  { group: 'Employee / Recipient', token: '{{designation}}', key: 'designation', label: 'Designation', scope: 'all', sample: 'Senior Staff Nurse' },
  { group: 'Employee / Recipient', token: '{{department}}', key: 'department', label: 'Department', scope: 'all', sample: 'NURSING SERVICES - ICU-1 (NS 11)' },
  { group: 'Employee / Recipient', token: '{{salutation}}', key: 'salutation', label: 'Auto Salutation', scope: 'all', sample: 'Dear Rahul,' },

  // Incident
  { group: 'Incident', token: '{{incident_id}}', key: 'incident_id', label: 'Incident Reference ID', scope: 'all', sample: 'JPHRC/IMS/2026/0042' },
  { group: 'Incident', token: '{{incident_date}}', key: 'incident_date', label: 'Incident Date', scope: 'all', sample: '24-11-2026' },
  { group: 'Incident', token: '{{incident_category}}', key: 'incident_category', label: 'Incident Category', scope: 'all', sample: 'Medication Related' },
  { group: 'Incident', token: '{{incident_type}}', key: 'incident_type', label: 'Incident Type', scope: 'all', sample: 'Wrong Dose Administration' },
  { group: 'Incident', token: '{{incident_summary}}', key: 'incident_summary', label: 'Incident Summary', scope: 'all', sample: 'medication dosage discrepancy noticed during routine ICU medication reconciliation' },
  { group: 'Incident', token: '{{location}}', key: 'location', label: 'Location', scope: 'all', sample: 'Dandiapali Main Hospital - ICU Ward 2' },

  // Letter & Penalty
  { group: 'Letter & Penalty', token: '{{date}}', key: 'date', label: 'Letter Date', scope: 'all', sample: '02-12-2026' },
  { group: 'Letter & Penalty', token: '{{reference_number}}', key: 'reference_number', label: 'Letter Ref No.', scope: 'all', sample: 'JPHRC/IMC/2026/001' },
  { group: 'Letter & Penalty', token: '{{penalty_amount}}', key: 'penalty_amount', label: 'Penalty Amount (₹)', scope: 'employee', sample: '₹1,500/-' },
  { group: 'Letter & Penalty', token: '{{penalty_amount_words}}', key: 'penalty_amount_words', label: 'Penalty in Words', scope: 'employee', sample: 'Rupees One Thousand Five Hundred only' },

  // Trainer Appointment
  { group: 'Trainer Appointment', token: '{{training_topic}}', key: 'training_topic', label: 'Training Topic', scope: 'trainer', sample: 'Medication Safety & Five Rights SOP' },
  { group: 'Trainer Appointment', token: '{{target_date}}', key: 'target_date', label: 'Target Completion Date', scope: 'trainer', sample: '09-12-2026' },
  { group: 'Trainer Appointment', token: '{{trainee_list}}', key: 'trainee_list', label: 'Trainee Roster', scope: 'trainer', sample: '• Rahul Sharma (NURSING SERVICES - ICU-1 (NS 11) - Senior Staff Nurse)\n• Priya Nair (NURSING SERVICES - ICU-2 (NS 13) - Staff Nurse)' },
  { group: 'Trainer Appointment', token: '{{training_instructions}}', key: 'training_instructions', label: 'Specific Instructions', scope: 'trainer', sample: '• Specific Instructions / Focus Areas:\nConduct practical medication double-check walkthrough and verify competency checklist.' },
];

/**
 * Compute default hospital salutation from full name (Dr. -> Dear Doctor, else Dear FirstName,)
 */
function computeSalutation(fullName, fallback = 'Dear Staff,') {
  const name = String(fullName || '').trim();
  if (!name || name === 'Staff Member') return fallback;
  if (name.toLowerCase().startsWith('dr.')) return 'Dear Doctor,';
  const first = name.split(/\s+/)[0] || name;
  return `Dear ${first},`;
}

/**
 * Build token lookup map from employee/trainer, incident, penalty, and training context.
 */
function buildTemplateContext({
  employee = {},
  trainer = null,
  incident = {},
  referenceNumber = '',
  letterDate = null,
  penaltyAmount = null,
  penaltyAmountWords = null,
  trainingTopic = '',
  trainingInstructions = '',
  targetDate = null,
  trainees = []
} = {}) {
  const person = trainer || employee || {};
  const empName = String(person.full_name || person.name || 'Staff Member').trim();
  const empId = String(person.employee_id || '').trim();
  const designation = String(person.designation || 'concerned staff member').trim();
  const department = String(person.department || 'the concerned department').trim();
  const salutation = computeSalutation(empName);

  const incRef = String(incident.reference_id || 'Incident').trim();
  const incDate = formatLetterDate(incident.incident_date);
  const incCategory = String(incident.incident_category || '').trim() || 'General Incident';
  const incType = String(incident.incident_type || '').trim() || 'Incident Report';
  const rawDesc = String(incident.description || '').trim();
  const incSummary = rawDesc ? rawDesc.slice(0, 150) : 'the reported incident';

  const mainLoc = String(incident.main_location_name || '').trim();
  const subLoc = String(incident.sub_location_name || '').trim();
  const location = [mainLoc, subLoc].filter(Boolean).join(' - ') || 'Hospital Premises';

  const numericPenalty = penaltyAmount !== null && penaltyAmount !== undefined && penaltyAmount !== ''
    ? Number(penaltyAmount)
    : null;
  const formattedPenalty = numericPenalty && !isNaN(numericPenalty)
    ? `₹${numericPenalty.toLocaleString('en-IN')}/-`
    : '₹1,000/-';
  const computedWords = penaltyAmountWords || (numericPenalty && !isNaN(numericPenalty) ? numberToWords(numericPenalty) : 'Rupees One Thousand only');

  const traineeList = Array.isArray(trainees) && trainees.length > 0
    ? trainees
        .map((t) => `• ${t.name || t.full_name || t.recipient_name || 'Staff Member'} (${t.department || t.department_name || 'Hospital Staff'}${t.designation ? ' - ' + t.designation : ''})`)
        .join('\n')
    : '• Designated Hospital Staff Member(s)';

  const cleanInstructions = String(trainingInstructions || '').trim();
  const formattedInstructions = cleanInstructions
    ? `• Specific Instructions / Focus Areas:\n${cleanInstructions}`
    : '';

  return {
    employee_name: empName,
    employee_id: empId,
    designation,
    department,
    salutation,
    incident_id: incRef,
    incident_date: incDate,
    incident_category: incCategory,
    incident_type: incType,
    incident_summary: incSummary,
    location,
    date: formatLetterDate(letterDate || new Date()),
    reference_number: String(referenceNumber || '').trim(),
    penalty_amount: formattedPenalty,
    penalty_amount_words: computedWords,
    training_topic: String(trainingTopic || '').trim() || 'Standard Operating Procedures & Safety Guidelines',
    target_date: targetDate ? formatLetterDate(targetDate) : 'Within 7 business days',
    trainee_list: traineeList,
    training_instructions: formattedInstructions
  };
}

/**
 * Single-pass, non-executing {{token}} interpolator.
 * Replaces only known placeholder keys from context; collapses 3+ blank lines cleanly.
 */
function interpolateTemplate(templateText, context = {}) {
  if (typeof templateText !== 'string' || !templateText) return '';
  const rendered = templateText.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key) => {
    if (Object.prototype.hasOwnProperty.call(context, key)) {
      return context[key] === null || context[key] === undefined ? '' : String(context[key]);
    }
    return match;
  });
  return rendered.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Normalize a user-supplied template code into a clean lowercase slug (a-z, 0-9, underscore).
 */
function slugifyTemplateCode(input) {
  return String(input || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
}

/**
 * Human-readable fallback formatter for any custom template_type code when no snapshot/template name exists.
 */
function formatTemplateCodeLabel(code) {
  if (!code) return 'Official Letter';
  return String(code)
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .trim();
}

module.exports = {
  PLACEHOLDER_CATALOG,
  formatLetterDate,
  computeSalutation,
  buildTemplateContext,
  interpolateTemplate,
  slugifyTemplateCode,
  formatTemplateCodeLabel
};
