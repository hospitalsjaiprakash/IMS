const { numberToWords } = require('./numberToWords');
const {
  buildTemplateContext,
  interpolateTemplate,
  computeSalutation
} = require('./letterTemplateEngine');

/**
 * Format date in DD/MM/YYYY
 */
function formatDate(d) {
  const date = d ? new Date(d) : new Date();
  if (isNaN(date.getTime())) return String(d);
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return `${day}-${month}-${year}`;
}

/**
 * Default CC list for formal letters — always empty so IMC/Admin selects real staff via employee search.
 */
function getDefaultCcList() {
  return [];
}

/**
 * Consistent display formatter for CC entries on previews, PDFs, and email notifications.
 * Directory-backed entries render as: "Full Name — Complete Designation (Department)".
 * Cleanly omits missing designation/department parts without stray punctuation and
 * preserves safe rendering for legacy { label, role } entries.
 */
function formatCcEntryDisplay(cc) {
  if (!cc) return '';
  if (typeof cc === 'string') return cc.trim();
  const name = String(cc.name || cc.full_name || '').trim();
  const designation = String(cc.designation || '').trim();
  const department = String(cc.department || '').trim();
  if (name) {
    const base = designation ? `${name} — ${designation}` : name;
    return department ? `${base} (${department})` : base;
  }
  const label = String(cc.label || '').trim();
  if (!label) return '';
  const base = designation ? `${label} — ${designation}` : label;
  if (department) return `${base} (${department})`;
  const role = String(cc.role || '').trim();
  return role ? `${base} (${role})` : base;
}

/**
 * Resolve & hydrate CC recipients strictly against active hospital employees in users / master_employees.
 * Preserves user selection order, deduplicates by employee_id / user_id, and ignores non-directory strings
 * or spoofed client emails/designations.
 */
async function resolveCcRecipients(rawCcList, dbQuery) {
  let list = rawCcList;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch (_) { list = []; }
  }
  if (!Array.isArray(list) || list.length === 0) {
    return [];
  }

  const resolved = [];
  const seenKeys = new Set();

  for (const item of list) {
    if (!item) continue;
    let idCandidates = [];
    let empCodeCandidates = [];

    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (!trimmed) continue;
      idCandidates.push(trimmed);
      empCodeCandidates.push(trimmed.toLowerCase());
    } else if (typeof item === 'object') {
      [item.user_id, item.userId, item.id].forEach((v) => {
        if (v !== undefined && v !== null && String(v).trim()) {
          idCandidates.push(String(v).trim());
        }
      });
      [item.employee_id, item.employeeId, item.emp_id, item.employee_code, item.employee_no].forEach((v) => {
        if (v !== undefined && v !== null && String(v).trim()) {
          const s = String(v).trim();
          idCandidates.push(s);
          empCodeCandidates.push(s.toLowerCase());
        }
      });
    }

    idCandidates = [...new Set(idCandidates)];
    empCodeCandidates = [...new Set(empCodeCandidates)];
    if (idCandidates.length === 0 && empCodeCandidates.length === 0) {
      continue;
    }

    const res = await dbQuery(
      `SELECT
         u.id AS user_id,
         m.id AS master_id,
         COALESCE(u.employee_id, m.employee_id) AS employee_id,
         COALESCE(u.full_name, m.name) AS full_name,
         COALESCE(NULLIF(TRIM(u.designation), ''), NULLIF(TRIM(m.designation), ''), '') AS designation,
         COALESCE(NULLIF(TRIM(u.department), ''), NULLIF(TRIM(m.department), ''), '') AS department,
         COALESCE(NULLIF(TRIM(u.email), ''), NULLIF(TRIM(m.email), '')) AS email
       FROM master_employees m
       FULL OUTER JOIN users u ON u.employee_id = m.employee_id
       WHERE COALESCE(m.status, 'active') NOT IN ('terminated', 'inactive', 'deleted')
         AND COALESCE(u.is_active, TRUE) = TRUE
         AND (
           u.id::text = ANY($1::text[])
           OR m.id::text = ANY($1::text[])
           OR LOWER(COALESCE(u.employee_id, m.employee_id, '')) = ANY($2::text[])
         )
       LIMIT 1`,
      [idCandidates, empCodeCandidates]
    );

    if (!res.rows.length) continue;
    const row = res.rows[0];
    const dedupeKey = String(row.employee_id || row.user_id || row.master_id || '').trim().toLowerCase();
    if (!dedupeKey || seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const fullName = String(row.full_name || '').trim();
    const designation = String(row.designation || '').trim();
    const department = String(row.department || '').trim();
    resolved.push({
      user_id: row.user_id || null,
      id: row.user_id || row.master_id || null,
      employee_id: row.employee_id || null,
      name: fullName,
      full_name: fullName,
      designation,
      department,
      email: row.email || null,
      label: formatCcEntryDisplay({ name: fullName, designation, department })
    });
  }

  return resolved;
}

/**
 * Letter body generators matching the exact hospital samples
 */
const TEMPLATE_DEFINITIONS = {
  advisory_letter: {
    name: 'Advisory Letter',
    subject: 'Advisory Letter',
    generateBody: ({ employee, incident }) => {
      const incDate = formatDate(incident.incident_date);
      const incRef = incident.reference_id || 'Incident';
      const incBrief = incident.description ? incident.description.slice(0, 150) : 'the reported incident';
      const desig = employee.designation || 'concerned staff member';

      return `This is with reference to Incident Report No. ${incRef} dated ${incDate} regarding ${incBrief}.

The Incident Management Committee has taken serious cognizance of this incident. As the concerned ${desig}, you are advised to exercise greater care, vigilance, and diligence while carrying out your designated responsibilities and document verifications.

You are specifically advised to ensure that all required hospital authorizations, verification procedures, and patient safety protocols are properly followed before proceeding, in order to prevent recurrence of similar incidents in the future.`;
    }
  },

  trainer_appointment_letter: {
    name: 'Trainer Appointment Letter',
    subject: 'Appointment as Designated Trainer - Incident Corrective Action',
    generateBody: ({ trainer = {}, incident = {}, trainingTopic, trainingInstructions, targetDate, trainees = [] }) => {
      const incDate = formatDate(incident.incident_date);
      const incRef = incident.reference_id || 'Incident';
      const traineeList = trainees.length > 0
        ? trainees.map(t => `• ${t.name || t.full_name || t.recipient_name || 'Staff Member'} (${t.department || t.department_name || 'Hospital Staff'}${t.designation ? ' - ' + t.designation : ''})`).join('\n')
        : `• Designated Hospital Staff Member(s)`;

      return `This is with reference to Incident Report No. ${incRef} dated ${incDate}.

The Incident Management Committee (IMC) and Hospital Executive Management have reviewed this incident and mandated corrective competency training under our hospital quality assurance and patient safety protocol.

You are hereby formally appointed as the Designated Trainer to conduct the mandated corrective training session(s).

TRAINING MANDATE DETAILS:
• Training Subject / Topic: ${trainingTopic || 'Standard Operating Procedures & Safety Guidelines'}
• Target Completion Date: ${targetDate ? formatDate(targetDate) : 'Within 7 business days'}
${trainingInstructions ? `• Specific Instructions / Focus Areas:\n${trainingInstructions}\n` : ''}
TRAINEE ROSTER:
${traineeList}

RESPONSIBILITIES OF THE DESIGNATED TRAINER:
1. Conduct structured, hands-on training covering standard operating protocols, safety guidelines, and error-prevention techniques.
2. Conduct practical verification and assessment of trainee competency upon conclusion of the session.
3. Maintain an official attendance record signed by all attending staff.
4. Log into the JPHRC IMS portal to submit your formal Training Completion Report along with the signed attendance sheet and any documentary proof.

Upon submission of your report, the Incident Management Committee will verify the training records and forward the file to Executive Management for official incident closure.

Your expertise and leadership in upholding clinical excellence, organizational discipline, and patient safety are highly valued.`;
    }
  },

  suggestion_letter: {
    name: 'Suggestion Letter',
    subject: 'Suggestion Letter',
    generateBody: ({ employee, incident }) => {
      const incDate = formatDate(incident.incident_date);
      const incRef = incident.reference_id || 'Incident';
      const incBrief = incident.description ? incident.description.slice(0, 150) : 'the reported operational observation';
      const dept = employee.department || 'the concerned department';

      return `This is with reference to Incident Report No. ${incRef} dated ${incDate} regarding ${incBrief}.

The Incident Management Committee values the utmost importance of clinical and operational excellence and requests you to kindly develop and introduce a comprehensive policy/protocol addressing this area of practice.

The protocol should be implemented in ${dept} and all applicable clinical/operational areas to ensure proper management, monitoring, and compliance, and to prevent recurrence of similar incidents in the future.`;
    }
  },

  warning_letter: {
    name: 'Warning Letter',
    subject: 'Warning Letter',
    generateBody: ({ employee, incident }) => {
      const incDate = formatDate(incident.incident_date);
      const incRef = incident.reference_id || 'Incident';
      const incBrief = incident.description ? incident.description.slice(0, 150) : 'the reported procedural non-compliance';

      return `This is with reference to Incident Report No. ${incRef} dated ${incDate} regarding ${incBrief}.

The Incident Management Committee has taken serious cognizance of this incident. As the person responsible in this matter, you are required to exercise greater diligence, adherence to established operating procedures, and professional care.

You are hereby instructed to ensure that all relevant protocols are strictly maintained, regular inventory/procedural audits are conducted, and necessary records are up to date at all times.

You are advised to treat this matter seriously and ensure that such incidents do not recur in the future. Any repeated non-compliance may lead to further disciplinary action.`;
    }
  },

  warning_penalty_letter: {
    name: 'Warning and Penalty Letter',
    subject: 'Warning and Penalty Letter',
    generateBody: ({ employee, incident, penaltyAmount, penaltyAmountWords }) => {
      const incDate = formatDate(incident.incident_date);
      const incRef = incident.reference_id || 'Incident';
      const incBrief = incident.description ? incident.description.slice(0, 150) : 'the incident causing disruption or damage';
      const desig = employee.designation || 'Staff Member';
      const amt = Number(penaltyAmount) || 1000;
      const words = penaltyAmountWords || numberToWords(amt) || 'Rupees One Thousand only';

      return `This is with reference to Incident Report No. ${incRef} dated ${incDate}, regarding ${incBrief}.

The Incident Management Committee has taken serious cognizance of this matter. As the ${desig}, you are advised to exercise self-control and maintain a calm, respectful, and professional demeanor at the workplace. You are expected to handle workplace situations appropriately and ensure that your conduct remains in accordance with the organization’s professional standards.

Further, as recommended by the Incident Management Committee and approved by the Management, a penalty of ₹${amt.toLocaleString('en-IN')}/- (${words}) will be deducted from your monthly salary.

You are hereby advised to exercise greater caution and maintain professional conduct at all times to prevent the recurrence of similar incidents in the future.`;
    }
  },

  training_letter: {
    name: 'Training Letter',
    subject: 'Training Letter',
    generateBody: ({ employee, incident }) => {
      const incDate = formatDate(incident.incident_date);
      const incRef = incident.reference_id || 'Incident';
      const incBrief = incident.description ? incident.description.slice(0, 150) : 'the reported procedural issue';
      const desig = employee.designation || 'department leader';

      return `This is with reference to Incident Report No. ${incRef} dated ${incDate} regarding ${incBrief}.

The Incident Management Committee and Hospital Management have reviewed the matter and noted concerns related to professional practice, clinical workflows, and patient safety. You are hereby advised that, as the ${desig}, kindly ensure that all staff members under your supervision are properly trained in standard operating protocols and safety guidelines.

You are instructed to organize a structured training session, including practical demonstrations using available resources, to educate your team on the prevention of similar errors and adherence to established protocols.

Ensuring patient safety and compliance with hospital guidelines must remain a priority. Kindly take necessary action to complete this training and prevent recurrence of such incidents in the future.`;
    }
  },

  custom_letter: {
    name: 'Custom Formal Letter',
    subject: 'Formal Incident Communication',
    generateBody: ({ employee, incident }) => {
      const incDate = formatDate(incident.incident_date);
      const incRef = incident.reference_id || 'Incident';
      const incBrief = incident.description ? incident.description.slice(0, 150) : 'the reported incident';

      return `This is with reference to Incident Report No. ${incRef} dated ${incDate} regarding ${incBrief}.

The Incident Management Committee and Hospital Executive Management have reviewed this matter and recorded formal instructions regarding this case.

Kindly take note of these directives and ensure full compliance with hospital standards.`;
    }
  }
};

/**
 * Pre-populate all fields for a letter given the template type (or live DB template), employee, and incident
 */
function buildInitialLetterData({ templateType, employee, incident, yearSeq = '001', penaltyAmount = null, dbTemplate = null }) {
  const currentYear = new Date().getFullYear();
  const prefix = (dbTemplate?.reference_prefix && String(dbTemplate.reference_prefix).trim()) || 'JPHRC/IMC';
  const refNum = `${prefix}/${currentYear}/${yearSeq}`;
  const def = TEMPLATE_DEFINITIONS[templateType] || TEMPLATE_DEFINITIONS.advisory_letter;
  const letterDateIso = new Date().toISOString().split('T')[0];

  const penaltyWords = penaltyAmount ? numberToWords(penaltyAmount) : '';
  const empName = employee.name || employee.full_name || 'Staff Member';
  const defaultSalutation = computeSalutation(empName);

  let subject = def.subject;
  let salutation = defaultSalutation;
  let body = '';

  if (dbTemplate) {
    const context = buildTemplateContext({
      employee,
      incident,
      referenceNumber: refNum,
      letterDate: letterDateIso,
      penaltyAmount,
      penaltyAmountWords: penaltyWords
    });
    subject = interpolateTemplate(dbTemplate.subject_template || dbTemplate.name || def.subject, context);
    salutation = interpolateTemplate(dbTemplate.salutation_template || '{{salutation}}', context) || defaultSalutation;
    body = interpolateTemplate(dbTemplate.body_template || '', context);
  } else {
    body = def.generateBody({
      employee,
      incident,
      penaltyAmount,
      penaltyAmountWords: penaltyWords
    });
  }

  const ccList = getDefaultCcList(templateType, employee, incident);

  return {
    templateId: dbTemplate?.id || null,
    templateName: dbTemplate?.name || def.name,
    requiresPenalty: Boolean(dbTemplate ? dbTemplate.requires_penalty : String(templateType || '').includes('penalty')),
    templateType: dbTemplate?.code || templateType,
    referenceNumber: refNum,
    letterDate: letterDateIso,
    subject,
    salutation,
    bodyText: body,
    penaltyAmount: penaltyAmount ? Number(penaltyAmount) : null,
    penaltyAmountWords: penaltyWords || null,
    ccRecipients: ccList,
    recipientName: empName,
    recipientEmpNo: employee.employee_id || '',
    recipientDepartment: employee.department || '',
    recipientDesignation: employee.designation || '',
    recipientEmail: employee.email || ''
  };
}

/**
 * Pre-populate all fields for an official Trainer Appointment Letter
 */
function buildTrainerAppointmentLetterData({ trainer, incident, trainingTopic, trainingInstructions, targetDate, trainees = [], yearSeq = '001', ccRecipients = [], dbTemplate = null }) {
  const currentYear = new Date().getFullYear();
  const prefix = (dbTemplate?.reference_prefix && String(dbTemplate.reference_prefix).trim()) || 'JPHRC/TRN';
  const refNum = `${prefix}/${currentYear}/${yearSeq}`;
  const def = TEMPLATE_DEFINITIONS.trainer_appointment_letter;
  const letterDateIso = new Date().toISOString().split('T')[0];

  const trainerName = trainer.name || trainer.full_name || 'Designated Trainer';
  const defaultSalutation = computeSalutation(trainerName, 'Dear Trainer,');

  let subject = `Trainer Appointment Letter - Incident ${incident.reference_id}`;
  let salutation = defaultSalutation;
  let body = '';

  if (dbTemplate) {
    const context = buildTemplateContext({
      trainer,
      incident,
      referenceNumber: refNum,
      letterDate: letterDateIso,
      trainingTopic,
      trainingInstructions,
      targetDate,
      trainees
    });
    subject = interpolateTemplate(dbTemplate.subject_template || subject, context);
    salutation = interpolateTemplate(dbTemplate.salutation_template || '{{salutation}}', context) || defaultSalutation;
    body = interpolateTemplate(dbTemplate.body_template || '', context);
  } else {
    body = def.generateBody({
      trainer,
      incident,
      trainingTopic,
      trainingInstructions,
      targetDate,
      trainees
    });
  }

  const ccList = Array.isArray(ccRecipients) ? ccRecipients : [];

  return {
    templateId: dbTemplate?.id || null,
    templateName: dbTemplate?.name || def.name,
    templateType: dbTemplate?.code || 'trainer_appointment_letter',
    referenceNumber: refNum,
    letterDate: letterDateIso,
    subject,
    salutation,
    bodyText: body,
    penaltyAmount: null,
    penaltyAmountWords: null,
    ccRecipients: ccList,
    recipientName: trainerName,
    recipientEmpNo: trainer.employee_id || '',
    recipientDepartment: trainer.department || '',
    recipientDesignation: trainer.designation || 'Designated Trainer',
    recipientEmail: trainer.email || ''
  };
}

module.exports = {
  TEMPLATE_DEFINITIONS,
  getDefaultCcList,
  formatCcEntryDisplay,
  resolveCcRecipients,
  buildInitialLetterData,
  buildTrainerAppointmentLetterData,
  formatDate
};
