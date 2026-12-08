-- =============================================
-- MIGRATION 045: Offline IMC Meetings, Convenor Notification Control,
--                and Follow-Up Deadlines / Evidence / Reminders
-- =============================================

-- 1. Create imc_meetings table for offline (in-person) IMC Committee meetings
CREATE TABLE IF NOT EXISTS imc_meetings (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  incident_id UUID NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  meeting_number INTEGER NOT NULL DEFAULT 1,
  meeting_date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME,
  venue TEXT NOT NULL,
  agenda TEXT NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'scheduled' CHECK (status IN (
    'scheduled',
    'rescheduled',
    'completed',
    'cancelled'
  )),
  scheduled_by UUID NOT NULL REFERENCES users(id),
  reschedule_reason TEXT,
  cancel_reason TEXT,
  cancelled_by UUID REFERENCES users(id),
  cancelled_at TIMESTAMP,
  completed_by UUID REFERENCES users(id),
  completed_at TIMESTAMP,
  meeting_notes TEXT,
  reminder_1d_sent_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_imc_meetings_incident ON imc_meetings(incident_id, meeting_number);
CREATE INDEX IF NOT EXISTS idx_imc_meetings_upcoming ON imc_meetings(status, meeting_date);

-- 2. Expand attachments stage check constraint & add optional meeting_id / letter_id links
ALTER TABLE attachments DROP CONSTRAINT IF EXISTS attachments_stage_check;
ALTER TABLE attachments ADD CONSTRAINT attachments_stage_check
  CHECK (stage IN (
    'submission',
    'hod_feedback',
    'imc_feedback',
    'investigator_report',
    'md_decision',
    'imc_report',
    'formal_letter',
    'trainer_report',
    'imc_meeting_minutes',
    'letter_followup_evidence'
  ));

ALTER TABLE attachments
  ADD COLUMN IF NOT EXISTS meeting_id UUID REFERENCES imc_meetings(id) ON DELETE SET NULL;

ALTER TABLE attachments
  ADD COLUMN IF NOT EXISTS letter_id UUID REFERENCES incident_letters(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_attachments_meeting_id ON attachments(meeting_id);
CREATE INDEX IF NOT EXISTS idx_attachments_letter_id ON attachments(letter_id);

-- 3. Expand incidents status check constraint for letter follow-up lifecycle
ALTER TABLE incidents ALTER COLUMN status TYPE VARCHAR(60);
ALTER TABLE incidents DROP CONSTRAINT IF EXISTS incidents_status_check;
ALTER TABLE incidents ADD CONSTRAINT incidents_status_check
  CHECK (status IN (
    'submitted',
    'with_hod',
    'with_hod_and_imc',
    'with_imc',
    'redirect_requested',
    'with_investigator',
    'with_imc_review',
    'with_head_management',
    'pending_letter_generation',
    'pending_management_letter_approval',
    'pending_letter_followup',
    'pending_imc_followup_review',
    'pending_trainer_assignment',
    'training_in_progress',
    'pending_imc_training_review',
    'pending_imc_report',
    'pending_training',
    'resolved',
    'closed',
    'withdrawn',
    'locked'
  ));

-- 4. Add days limit, deadline modification & reminder tracking to incident_trainers
ALTER TABLE incident_trainers
  ADD COLUMN IF NOT EXISTS allowed_days INTEGER,
  ADD COLUMN IF NOT EXISTS deadline_base_date DATE,
  ADD COLUMN IF NOT EXISTS deadline_modified_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_deadline_reason TEXT,
  ADD COLUMN IF NOT EXISTS reminder_1_sent_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS reminder_2_sent_at TIMESTAMP;

CREATE INDEX IF NOT EXISTS idx_incident_trainers_followup_due
  ON incident_trainers(status, target_date)
  WHERE status IN ('assigned', 'rework_requested');

-- 5. Add follow-up tracking, evidence submission & reminder columns to incident_letters
ALTER TABLE incident_letters
  ADD COLUMN IF NOT EXISTS requires_followup BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS followup_allowed_days INTEGER,
  ADD COLUMN IF NOT EXISTS followup_instructions TEXT,
  ADD COLUMN IF NOT EXISTS followup_base_date DATE,
  ADD COLUMN IF NOT EXISTS followup_due_date DATE,
  ADD COLUMN IF NOT EXISTS followup_status VARCHAR(40),
  ADD COLUMN IF NOT EXISTS followup_response_text TEXT,
  ADD COLUMN IF NOT EXISTS followup_submitted_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS followup_submitted_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS followup_rework_notes TEXT,
  ADD COLUMN IF NOT EXISTS followup_verified_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS followup_verified_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS followup_deadline_modified_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS followup_last_deadline_reason TEXT,
  ADD COLUMN IF NOT EXISTS followup_reminder_1_sent_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS followup_reminder_2_sent_at TIMESTAMP;

ALTER TABLE incident_letters DROP CONSTRAINT IF EXISTS incident_letters_followup_status_check;
ALTER TABLE incident_letters ADD CONSTRAINT incident_letters_followup_status_check
  CHECK (followup_status IS NULL OR followup_status IN (
    'pending',
    'submitted',
    'rework_requested',
    'verified_by_imc',
    'closed'
  ));

CREATE INDEX IF NOT EXISTS idx_incident_letters_followup_due
  ON incident_letters(requires_followup, followup_status, followup_due_date)
  WHERE requires_followup = TRUE;

-- 6. Seed default System Settings for follow-up escalations
INSERT INTO system_config (key, value, updated_at)
VALUES
  ('followup_escalation_grace_days', '3', NOW()),
  ('management_office_emails', '', NOW())
ON CONFLICT (key) DO NOTHING;
