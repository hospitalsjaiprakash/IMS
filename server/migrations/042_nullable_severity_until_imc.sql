-- Migration 042: Hide Initial Severity Status Until IMC Assigns It
-- Removes the 'Pending' default on incidents.severity, clears legacy 'Pending' rows to NULL,
-- and restricts non-null severities strictly to IMC-assigned classifications ('Minor', 'Major', 'Grave').

ALTER TABLE incidents
  ALTER COLUMN severity DROP DEFAULT;

UPDATE incidents
   SET severity = NULL
 WHERE severity IS NOT NULL
   AND LOWER(TRIM(severity)) = 'pending';

UPDATE incidents
   SET imc_severity = NULL
 WHERE imc_severity IS NOT NULL
   AND LOWER(TRIM(imc_severity)) = 'pending';

ALTER TABLE incidents
  DROP CONSTRAINT IF EXISTS incidents_severity_check;

ALTER TABLE incidents
  ADD CONSTRAINT incidents_severity_check
  CHECK (severity IS NULL OR severity IN ('Minor', 'Major', 'Grave'));
