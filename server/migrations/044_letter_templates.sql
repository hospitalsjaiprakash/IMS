-- Migration 044: Dynamic Letter Templates Management
-- Creates letter_templates table, widens incident_letters.template_type, drops rigid CHECK constraint,
-- links incident_letters.template_id (ON DELETE SET NULL) + template_name_snapshot so editing or deleting
-- a template never alters or breaks previously drafted, approved, or dispatched letters,
-- and idempotently seeds all 12 starter hospital letter templates.

CREATE TABLE IF NOT EXISTS letter_templates (
  id SERIAL PRIMARY KEY,
  code VARCHAR(80) NOT NULL UNIQUE,
  name VARCHAR(150) NOT NULL,
  description TEXT,
  category VARCHAR(30) NOT NULL DEFAULT 'employee'
    CHECK (category IN ('employee', 'trainer')),
  reference_prefix VARCHAR(40) NOT NULL DEFAULT 'JPHRC/IMC',
  subject_template VARCHAR(300) NOT NULL,
  salutation_template VARCHAR(150) NOT NULL DEFAULT '{{salutation}}',
  body_template TEXT NOT NULL,
  mapped_outcomes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  requires_penalty BOOLEAN NOT NULL DEFAULT FALSE,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 100,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_letter_templates_active_sort
  ON letter_templates (is_active, category, sort_order, id);

ALTER TABLE incident_letters
  ALTER COLUMN template_type TYPE VARCHAR(100);

ALTER TABLE incident_letters
  DROP CONSTRAINT IF EXISTS incident_letters_template_type_check;

ALTER TABLE incident_letters
  ADD COLUMN IF NOT EXISTS template_id INTEGER REFERENCES letter_templates(id) ON DELETE SET NULL;

ALTER TABLE incident_letters
  ADD COLUMN IF NOT EXISTS template_name_snapshot VARCHAR(150);

CREATE INDEX IF NOT EXISTS idx_incident_letters_template_id
  ON incident_letters (template_id);

-- Seed 12 starter hospital letter templates idempotently
INSERT INTO letter_templates (
  code, name, description, category, reference_prefix,
  subject_template, salutation_template, body_template,
  mapped_outcomes, requires_penalty, is_system, is_active, sort_order
) VALUES
(
  'warning_letter',
  'Warning Letter',
  'Formal disciplinary notice regarding procedural lapse or non-compliance',
  'employee',
  'JPHRC/IMC',
  'Warning Letter',
  '{{salutation}}',
  E'This is with reference to Incident Report No. {{incident_id}} dated {{incident_date}} regarding {{incident_summary}}.\n\nThe Incident Management Committee has taken serious cognizance of this incident. As the person responsible in this matter, you are required to exercise greater diligence, adherence to established operating procedures, and professional care.\n\nYou are hereby instructed to ensure that all relevant protocols are strictly maintained, regular inventory/procedural audits are conducted, and necessary records are up to date at all times.\n\nYou are advised to treat this matter seriously and ensure that such incidents do not recur in the future. Any repeated non-compliance may lead to further disciplinary action.',
  ARRAY['Issue a Warning Letter'],
  FALSE,
  TRUE,
  TRUE,
  10
),
(
  'warning_penalty_letter',
  'Warning & Financial Penalty Letter',
  'Disciplinary warning combined with Management-approved monetary salary deduction',
  'employee',
  'JPHRC/IMC',
  'Warning and Penalty Letter',
  '{{salutation}}',
  E'This is with reference to Incident Report No. {{incident_id}} dated {{incident_date}}, regarding {{incident_summary}}.\n\nThe Incident Management Committee has taken serious cognizance of this matter. As the {{designation}}, you are advised to exercise self-control and maintain a calm, respectful, and professional demeanor at the workplace. You are expected to handle workplace situations appropriately and ensure that your conduct remains in accordance with the organization’s professional standards.\n\nFurther, as recommended by the Incident Management Committee and approved by the Management, a penalty of {{penalty_amount}} ({{penalty_amount_words}}) will be deducted from your monthly salary.\n\nYou are hereby advised to exercise greater caution and maintain professional conduct at all times to prevent the recurrence of similar incidents in the future.',
  ARRAY['Financial Penalty'],
  TRUE,
  TRUE,
  TRUE,
  20
),
(
  'advisory_letter',
  'Advisory Letter',
  'Formal guidance and protocol adherence counsel for hospital staff',
  'employee',
  'JPHRC/IMC',
  'Advisory Letter',
  '{{salutation}}',
  E'This is with reference to Incident Report No. {{incident_id}} dated {{incident_date}} regarding {{incident_summary}}.\n\nThe Incident Management Committee has taken serious cognizance of this incident. As the concerned {{designation}}, you are advised to exercise greater care, vigilance, and diligence while carrying out your designated responsibilities and document verifications.\n\nYou are specifically advised to ensure that all required hospital authorizations, verification procedures, and patient safety protocols are properly followed before proceeding, in order to prevent recurrence of similar incidents in the future.',
  ARRAY['Issue an Advisory Letter'],
  FALSE,
  TRUE,
  TRUE,
  30
),
(
  'suggestion_letter',
  'Suggestion Letter',
  'Process improvement, SOP creation, and best-practice protocol recommendation',
  'employee',
  'JPHRC/IMC',
  'Suggestion Letter',
  '{{salutation}}',
  E'This is with reference to Incident Report No. {{incident_id}} dated {{incident_date}} regarding {{incident_summary}}.\n\nThe Incident Management Committee values the utmost importance of clinical and operational excellence and requests you to kindly develop and introduce a comprehensive policy/protocol addressing this area of practice.\n\nThe protocol should be implemented in {{department}} and all applicable clinical/operational areas to ensure proper management, monitoring, and compliance, and to prevent recurrence of similar incidents in the future.',
  ARRAY['New Protocol and Process Flow', 'Modifying Protocol and Process Flow'],
  FALSE,
  TRUE,
  TRUE,
  40
),
(
  'training_letter',
  'Training Letter',
  'Corrective competency training and protocol reinforcement directive',
  'employee',
  'JPHRC/IMC',
  'Training Letter',
  '{{salutation}}',
  E'This is with reference to Incident Report No. {{incident_id}} dated {{incident_date}} regarding {{incident_summary}}.\n\nThe Incident Management Committee and Hospital Management have reviewed the matter and noted concerns related to professional practice, clinical workflows, and patient safety. You are hereby advised that, as the {{designation}}, kindly ensure that all staff members under your supervision are properly trained in standard operating protocols and safety guidelines.\n\nYou are instructed to organize a structured training session, including practical demonstrations using available resources, to educate your team on the prevention of similar errors and adherence to established protocols.\n\nEnsuring patient safety and compliance with hospital guidelines must remain a priority. Kindly take necessary action to complete this training and prevent recurrence of such incidents in the future.',
  ARRAY['Counselling / Education / Training'],
  FALSE,
  TRUE,
  TRUE,
  50
),
(
  'suspension_letter',
  'Suspension Notice',
  'Formal notice of temporary suspension from duties for a stipulated period',
  'employee',
  'JPHRC/IMC',
  'Suspension Notice',
  '{{salutation}}',
  E'This is with reference to Incident Report No. {{incident_id}} dated {{incident_date}} regarding {{incident_summary}}.\n\nFollowing a thorough review by the Incident Management Committee and approval by Executive Management, it has been decided to place you under suspension from duty for a stipulated period with immediate effect in accordance with hospital service regulations.\n\nDuring the suspension period, you are instructed to adhere to all HR and administrative directives communicated to you and refrain from entering clinical/operational duty areas without prior written authorization from Management.\n\nFurther instructions regarding resumption of duty or subsequent review will be communicated through Human Resources.',
  ARRAY['Suspension for a Stipulated Period'],
  FALSE,
  TRUE,
  TRUE,
  60
),
(
  'transfer_letter',
  'Department Transfer Order',
  'Administrative directive transferring an employee to another hospital department',
  'employee',
  'JPHRC/IMC',
  'Department Transfer Order',
  '{{salutation}}',
  E'This is with reference to Incident Report No. {{incident_id}} dated {{incident_date}} regarding {{incident_summary}}.\n\nBased on the recommendations of the Incident Management Committee and approval by Executive Management, you are hereby informed of your administrative transfer from {{department}} to the designated department as coordinated with Human Resources.\n\nYou are advised to complete all pending handover formalities with your current department supervisor and report to Human Resources for formal joining instructions.\n\nYou are expected to uphold the highest standards of patient safety, clinical quality, and professional conduct in your new assignment.',
  ARRAY['Transfer to Other Dept.'],
  FALSE,
  TRUE,
  TRUE,
  70
),
(
  'demotion_letter',
  'Demotion Notice',
  'Formal disciplinary order revising designation and responsibilities',
  'employee',
  'JPHRC/IMC',
  'Disciplinary Order - Revision of Designation',
  '{{salutation}}',
  E'This is with reference to Incident Report No. {{incident_id}} dated {{incident_date}} regarding {{incident_summary}}.\n\nFollowing detailed evaluation by the Incident Management Committee and Executive Management regarding the gravity of the incident and lapse in supervisory/professional accountability as {{designation}} in {{department}}, Management has approved a formal revision of your designation and scope of responsibilities.\n\nHuman Resources will issue the updated terms and role expectations separately. You are expected to demonstrate sustained adherence to hospital protocols and professional standards going forward.',
  ARRAY['Demotion'],
  FALSE,
  TRUE,
  TRUE,
  80
),
(
  'termination_letter',
  'Termination Order',
  'Formal notice of termination of employment following grave non-compliance',
  'employee',
  'JPHRC/IMC',
  'Termination of Employment Order',
  '{{salutation}}',
  E'This is with reference to Incident Report No. {{incident_id}} dated {{incident_date}} regarding {{incident_summary}}.\n\nAfter comprehensive inquiry by the Incident Management Committee and review by Executive Management, the breach of hospital policy, patient safety, and professional conduct standards has been found to be of grave nature.\n\nAccordingly, Management has decided to terminate your services with Jaiprakash Hospital and Research Centre Pvt. Ltd. in accordance with applicable hospital service rules. You are directed to complete handover of all hospital property, ID card, and clearance formalities with Human Resources.',
  ARRAY['Termination'],
  FALSE,
  TRUE,
  TRUE,
  90
),
(
  'disciplinary_committee_letter',
  'Disciplinary Committee Notice',
  'Formal notice referring the matter to the Disciplinary, Conflict Resolution, or Legal Committee',
  'employee',
  'JPHRC/IMC',
  'Notice of Referral to Disciplinary / Review Committee',
  '{{salutation}}',
  E'This is with reference to Incident Report No. {{incident_id}} dated {{incident_date}} regarding {{incident_summary}}.\n\nBased on the assessment of the Incident Management Committee and directives of Executive Management, this matter has been formally referred to the Hospital Disciplinary / Review Committee for detailed inquiry and appropriate action.\n\nYou are hereby notified to remain available for scheduled committee proceedings and cooperate fully by providing any clarifications or supporting documentation requested by the committee.',
  ARRAY['Disciplinary Committee', 'Conflict Resolution Committee', 'Legal Action'],
  FALSE,
  TRUE,
  TRUE,
  100
),
(
  'custom_letter',
  'Custom Official Communication',
  'Tailored executive or committee communication for special cases',
  'employee',
  'JPHRC/IMC',
  'Formal Incident Communication',
  '{{salutation}}',
  E'This is with reference to Incident Report No. {{incident_id}} dated {{incident_date}} regarding {{incident_summary}}.\n\nThe Incident Management Committee and Hospital Executive Management have reviewed this matter and recorded formal instructions regarding this case.\n\nKindly take note of these directives and ensure full compliance with hospital standards.',
  ARRAY['Others', 'Inappropriate Complaint'],
  FALSE,
  TRUE,
  TRUE,
  110
),
(
  'trainer_appointment_letter',
  'Trainer Appointment Letter',
  'Official appointment letter issued automatically when IMC appoints a Designated Trainer',
  'trainer',
  'JPHRC/TRN',
  'Trainer Appointment Letter - Incident {{incident_id}}',
  '{{salutation}}',
  E'This is with reference to Incident Report No. {{incident_id}} dated {{incident_date}}.\n\nThe Incident Management Committee (IMC) and Hospital Executive Management have reviewed this incident and mandated corrective competency training under our hospital quality assurance and patient safety protocol.\n\nYou are hereby formally appointed as the Designated Trainer to conduct the mandated corrective training session(s).\n\nTRAINING MANDATE DETAILS:\n• Training Subject / Topic: {{training_topic}}\n• Target Completion Date: {{target_date}}\n{{training_instructions}}\n\nTRAINEE ROSTER:\n{{trainee_list}}\n\nRESPONSIBILITIES OF THE DESIGNATED TRAINER:\n1. Conduct structured, hands-on training covering standard operating protocols, safety guidelines, and error-prevention techniques.\n2. Conduct practical verification and assessment of trainee competency upon conclusion of the session.\n3. Maintain an official attendance record signed by all attending staff.\n4. Log into the JPHRC IMS portal to submit your formal Training Completion Report along with the signed attendance sheet and any documentary proof.\n\nUpon submission of your report, the Incident Management Committee will verify the training records and forward the file to Executive Management for official incident closure.\n\nYour expertise and leadership in upholding clinical excellence, organizational discipline, and patient safety are highly valued.',
  ARRAY[]::TEXT[],
  FALSE,
  TRUE,
  TRUE,
  120
)
ON CONFLICT (code) DO NOTHING;

-- Backfill template_id and template_name_snapshot on any existing historical letters cleanly
UPDATE incident_letters l
   SET template_id = lt.id,
       template_name_snapshot = COALESCE(l.template_name_snapshot, lt.name)
  FROM letter_templates lt
 WHERE l.template_id IS NULL
   AND LOWER(TRIM(l.template_type)) = LOWER(TRIM(lt.code));
