-- =============================================
-- MIGRATION 047: Unified 3-Module Platform Foundation (Phase 1)
-- Strictly additive — zero breaking changes to live IMS tables
-- =============================================

-- 1. Add module tagging & generic entity_id to notifications (existing IMS rows default to 'ims')
ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS module VARCHAR(30) NOT NULL DEFAULT 'ims',
  ADD COLUMN IF NOT EXISTS entity_id UUID;

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_module_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_module_check
  CHECK (module IN ('ims', 'suo_moto', 'grievance', 'platform'));

CREATE INDEX IF NOT EXISTS idx_notifications_user_module
  ON notifications(user_id, module, is_read, created_at DESC);

-- 2. Add module tagging & generic entity_id to audit_logs (existing IMS rows default to 'ims')
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS module VARCHAR(30) NOT NULL DEFAULT 'ims',
  ADD COLUMN IF NOT EXISTS entity_id UUID;

ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_module_check;
ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_module_check
  CHECK (module IN ('ims', 'suo_moto', 'grievance', 'platform'));

CREATE INDEX IF NOT EXISTS idx_audit_logs_module_created
  ON audit_logs(module, created_at DESC);

-- 3. Add cross-module entitlement flags & per-employee Suo Moto override to users
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_suo_moto_member BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_suo_moto_lead BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_suo_moto_chairperson BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS suo_moto_eligibility_override BOOLEAN DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS suo_moto_eligibility_override_reason TEXT,
  ADD COLUMN IF NOT EXISTS suo_moto_eligibility_override_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS suo_moto_eligibility_override_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS is_grievance_officer BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_egmc_member BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_egmc_lead BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_egmc_chairperson BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_icc_member BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_icc_lead BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_icc_chairperson BOOLEAN NOT NULL DEFAULT FALSE;

-- Expand users_role_check to support future module active roles alongside all existing IMS roles
ALTER TABLE users ALTER COLUMN role TYPE VARCHAR(40);
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN (
    'employee',
    'hod',
    'imc',
    'head_management',
    'system_admin',
    'suo_moto_committee',
    'grievance_officer',
    'egmc_committee',
    'icc_committee'
  ));

-- 4. Admin-managed Designation Eligibility Checklist for Suo Moto ("In-Charge & Above")
CREATE TABLE IF NOT EXISTS suo_moto_designation_eligibility (
  id SERIAL PRIMARY KEY,
  designation_key TEXT NOT NULL UNIQUE,
  designation_name TEXT NOT NULL,
  job_title_id INTEGER,
  is_eligible BOOLEAN NOT NULL DEFAULT FALSE,
  is_new_from_sync BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMP DEFAULT NOW(),
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sm_desig_elig_active
  ON suo_moto_designation_eligibility(is_eligible, designation_key);

-- Seed checklist from all distinct HR designations currently in master_employees and hrms_job_titles
-- All default to FALSE so System Admin explicitly ticks the exact "In-Charge & Above" designations.
INSERT INTO suo_moto_designation_eligibility (designation_key, designation_name, job_title_id, is_eligible, is_new_from_sync)
SELECT DISTINCT ON (UPPER(TRIM(src.designation_name)))
       UPPER(TRIM(src.designation_name)) AS designation_key,
       TRIM(src.designation_name) AS designation_name,
       src.job_title_id,
       FALSE,
       FALSE
FROM (
  SELECT name AS designation_name, job_title_id FROM hrms_job_titles WHERE name IS NOT NULL AND TRIM(name) <> ''
  UNION ALL
  SELECT designation AS designation_name, job_title_id FROM master_employees WHERE designation IS NOT NULL AND TRIM(designation) <> ''
) src
ORDER BY UPPER(TRIM(src.designation_name)), src.job_title_id NULLS LAST
ON CONFLICT (designation_key) DO NOTHING;
