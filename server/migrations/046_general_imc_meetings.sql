-- =============================================
-- MIGRATION 046: Upgrade IMC Meetings to Standalone General Committee Meetings
-- =============================================

-- 1. Remove per-incident link columns from imc_meetings and add standalone reference & title
DROP INDEX IF EXISTS idx_imc_meetings_incident;

ALTER TABLE imc_meetings
  DROP COLUMN IF EXISTS incident_id,
  DROP COLUMN IF EXISTS meeting_number;

ALTER TABLE imc_meetings
  ADD COLUMN IF NOT EXISTS meeting_ref VARCHAR(40),
  ADD COLUMN IF NOT EXISTS meeting_year INTEGER,
  ADD COLUMN IF NOT EXISTS seq_number INTEGER,
  ADD COLUMN IF NOT EXISTS title TEXT,
  ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES users(id);

-- Backfill safety in case any rows already exist
UPDATE imc_meetings
SET meeting_year = COALESCE(meeting_year, EXTRACT(YEAR FROM COALESCE(meeting_date, CURRENT_DATE))::integer),
    title = COALESCE(NULLIF(TRIM(title), ''), 'IMC Committee Meeting')
WHERE meeting_year IS NULL OR title IS NULL;

WITH numbered AS (
  SELECT id, meeting_year,
         ROW_NUMBER() OVER (PARTITION BY meeting_year ORDER BY created_at ASC, id ASC) AS rn
  FROM imc_meetings
  WHERE seq_number IS NULL OR meeting_ref IS NULL
)
UPDATE imc_meetings m
SET seq_number = n.rn,
    meeting_ref = 'IMC/MTG/' || n.meeting_year::text || '/' || LPAD(n.rn::text, 3, '0')
FROM numbered n
WHERE m.id = n.id;

ALTER TABLE imc_meetings
  ALTER COLUMN meeting_ref SET NOT NULL,
  ALTER COLUMN meeting_year SET NOT NULL,
  ALTER COLUMN seq_number SET NOT NULL,
  ALTER COLUMN title SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_imc_meetings_ref ON imc_meetings(meeting_ref);
CREATE UNIQUE INDEX IF NOT EXISTS uq_imc_meetings_year_seq ON imc_meetings(meeting_year, seq_number);
DROP INDEX IF EXISTS idx_imc_meetings_upcoming;
CREATE INDEX IF NOT EXISTS idx_imc_meetings_upcoming ON imc_meetings(status, meeting_date, start_time);

-- 2. Allow standalone meeting minutes attachments (incident_id = NULL, meeting_id = <uuid>)
ALTER TABLE attachments
  ALTER COLUMN incident_id DROP NOT NULL;
