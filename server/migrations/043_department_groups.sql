-- Migration 043: Configurable Department Groups for Smart "My Team" Visibility
-- Creates department_groups and department_group_members tables and idempotently seeds
-- the 11 starter hospital department groups based on active HR departments in master_employees.

CREATE TABLE IF NOT EXISTS department_groups (
  id SERIAL PRIMARY KEY,
  name VARCHAR(120) NOT NULL UNIQUE,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS department_group_members (
  id SERIAL PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES department_groups(id) ON DELETE CASCADE,
  department_name VARCHAR(255) NOT NULL,
  created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_dept_group_members_unique
  ON department_group_members (group_id, LOWER(TRIM(department_name)));

CREATE INDEX IF NOT EXISTS idx_dept_group_members_dept_lower
  ON department_group_members (LOWER(TRIM(department_name)));

-- Seed the 11 starter department groups idempotently
INSERT INTO department_groups (name, description) VALUES
  ('Biomedical', 'Biomedical Core, MGPS, PTS and allied biomedical engineering units'),
  ('CRBD (Corporate Relations & Business Dev.)', 'Corporate Relations, Public Relations, and Business Development units'),
  ('Nursing Services', 'All Nursing Services units, ICUs, wards, OPD, OT, NICU, PICU, Emergency, Dialysis, and Reserve Force'),
  ('Facilities, Amenities & Services (FASM)', 'FASM core, Accommodation, Ambulance/Transport, F&B, Housekeeping, Linen/Laundry, and Security'),
  ('General Maintenance & Engineering', 'General Maintenance across Civil, Electrical, HVAC, Mechanical, and Plumbing trades'),
  ('Patient Care & Front Office', 'Patient Care teams across Main Lobby, OPD, Floors, ICUs, Emergency, OT Complex, CC units, and TPA'),
  ('Information Technology (IT)', 'Information Technology core, Hardware, and Software units'),
  ('Stores & Supply', 'Central Stores, Medical Stores, and Non-Medical Stores'),
  ('Digital Communications', 'Unified Digital Communications units'),
  ('JPIEE (Institute of Education)', 'Jaiprakash Institute of Education & Erudition, Administration, and College of Nursing'),
  ('Medical Services & Clinical Specialties', 'Medical Services, Medical Education, and clinical specialty departments')
ON CONFLICT (name) DO NOTHING;

-- 1. Biomedical
INSERT INTO department_group_members (group_id, department_name)
SELECT g.id, v.dept
FROM department_groups g
JOIN (VALUES
  ('BIOMEDICAL - CORE'),
  ('BIOMEDICAL - MGPS, PTS & ALLIED')
) AS v(dept) ON TRUE
WHERE g.name = 'Biomedical'
ON CONFLICT DO NOTHING;

-- 2. CRBD
INSERT INTO department_group_members (group_id, department_name)
SELECT g.id, v.dept
FROM department_groups g
JOIN (VALUES
  ('CRBD - BUSINESS DEVELOPMENT'),
  ('CRBD - CORPORATE RELATION AND BUSINESS DEVELOPMENT'),
  ('CRBD - CORPORATE RELATIONS'),
  ('CRBD - PUBLIC RELATIONS')
) AS v(dept) ON TRUE
WHERE g.name = 'CRBD (Corporate Relations & Business Dev.)'
ON CONFLICT DO NOTHING;

-- 3. Nursing Services (all 26 exact HR department names)
INSERT INTO department_group_members (group_id, department_name)
SELECT g.id, v.dept
FROM department_groups g
JOIN (VALUES
  ('NURSING SERVICES'),
  ('NURSING SERVICES - CC RGP'),
  ('NURSING SERVICES - CC UN'),
  ('NURSING SERVICES  -DIALYSIS (NS 12)'),
  ('NURSING SERVICES - DRESSER'),
  ('NURSING SERVICES - EMERGENCY (NS 1)'),
  ('NURSING SERVICES - ICU-1 (NS 11)'),
  ('NURSING SERVICES - ICU-2 (NS 13)'),
  ('NURSING SERVICES - ICU-3 & CARDIAC DAYCARE (NS 14)'),
  ('NURSING SERVICES - ICU - 4 & 6 (NS 15)'),
  ('NURSING SERVICES - ICU - 5 (NS 16)'),
  ('NURSING SERVICES - ICU-7 (NS 31)'),
  ('NURSING SERVICES - ICU-8 (NS 41)'),
  ('NURSING SERVICES - ICU-10 & 11 (NS 51)'),
  ('NURSING SERVICES - NICU (NS 34)'),
  ('NURSING SERVICES - (NS 30)'),
  ('NURSING SERVICES - (NS 32)'),
  ('NURSING SERVICES - (NS 35)'),
  ('NURSING SERVICES - (NS 40)'),
  ('NURSING SERVICES - (NS 42)'),
  ('NURSING SERVICES - (NS 43)'),
  ('NURSING SERVICES - NURSING EDUCATION'),
  ('NURSING SERVICES - OPD'),
  ('NURSING SERVICES - OT (NS 18 & 19)'),
  ('NURSING SERVICES - PICU (NS 33)'),
  ('NURSING SERVICES - RESERVE FORCE')
) AS v(dept) ON TRUE
WHERE g.name = 'Nursing Services'
ON CONFLICT DO NOTHING;

-- 4. Facilities, Amenities & Services (FASM)
INSERT INTO department_group_members (group_id, department_name)
SELECT g.id, v.dept
FROM department_groups g
JOIN (VALUES
  ('FACILITIES, AMENITIES & SERVICES MANAGEMENT (FASM)'),
  ('FASM - ACCOMODATION AND AMENITIES'),
  ('FASM - AMBULANCE TRAVEL AND TRANSPORT'),
  ('FASM - FOOD AND BEVERAGES'),
  ('FASM - HOUSEKEEPING'),
  ('FASM - LINEN AND LAUNDRY'),
  ('FASM - SECURITY SERVICES')
) AS v(dept) ON TRUE
WHERE g.name = 'Facilities, Amenities & Services (FASM)'
ON CONFLICT DO NOTHING;

-- 5. General Maintenance & Engineering
INSERT INTO department_group_members (group_id, department_name)
SELECT g.id, v.dept
FROM department_groups g
JOIN (VALUES
  ('GENERAL MAINTENANCE'),
  ('GENERAL MAINTENANCE - CIVIL'),
  ('GENERAL MAINTENANCE - ELECTRICAL'),
  ('GENERAL MAINTENANCE - HVAC'),
  ('GENERAL MAINTENANCE - MECHANICAL'),
  ('GENERAL MAINTENANCE - PLUMBING')
) AS v(dept) ON TRUE
WHERE g.name = 'General Maintenance & Engineering'
ON CONFLICT DO NOTHING;

-- 6. Patient Care & Front Office
INSERT INTO department_group_members (group_id, department_name)
SELECT g.id, v.dept
FROM department_groups g
JOIN (VALUES
  ('PATIENT CARE'),
  ('PATIENT CARE - 1ST FLOOR ICU'),
  ('PATIENT CARE - 3RD FLOOR'),
  ('PATIENT CARE - 4TH & 5TH FLOOR'),
  ('PATIENT CARE - CC RGP'),
  ('PATIENT CARE - CC UN'),
  ('PATIENT CARE - EMERGENCY'),
  ('PATIENT CARE - MAIN LOBBY'),
  ('PATIENT CARE - OPD MAIN HOSPITAL'),
  ('PATIENT CARE - OT COMPLEX'),
  ('PATIENT CARE - TPA & INSURANCE')
) AS v(dept) ON TRUE
WHERE g.name = 'Patient Care & Front Office'
ON CONFLICT DO NOTHING;

-- 7. Information Technology (IT)
INSERT INTO department_group_members (group_id, department_name)
SELECT g.id, v.dept
FROM department_groups g
JOIN (VALUES
  ('INFORMATION TECHNOLOGY'),
  ('INFORMATION TECHNOLOGY - HARDWARE'),
  ('INFORMATION TECHNOLOGY - SOFTWARE')
) AS v(dept) ON TRUE
WHERE g.name = 'Information Technology (IT)'
ON CONFLICT DO NOTHING;

-- 8. Stores & Supply
INSERT INTO department_group_members (group_id, department_name)
SELECT g.id, v.dept
FROM department_groups g
JOIN (VALUES
  ('STORES'),
  ('STORES - MEDICAL'),
  ('STORES - NON - MEDICAL')
) AS v(dept) ON TRUE
WHERE g.name = 'Stores & Supply'
ON CONFLICT DO NOTHING;

-- 9. Digital Communications
INSERT INTO department_group_members (group_id, department_name)
SELECT g.id, v.dept
FROM department_groups g
JOIN (VALUES
  ('DIGITAL COMMUNICATION'),
  ('Digital Communications')
) AS v(dept) ON TRUE
WHERE g.name = 'Digital Communications'
ON CONFLICT DO NOTHING;

-- 10. JPIEE (Institute of Education)
INSERT INTO department_group_members (group_id, department_name)
SELECT g.id, v.dept
FROM department_groups g
JOIN (VALUES
  ('JPIEE (JAIPRAKASH INSTITUTE OF EDUCATON AND ERUDITION)'),
  ('JPIEE ADMINISTRATION'),
  ('JPIEE - COLLEGE OF NURSING')
) AS v(dept) ON TRUE
WHERE g.name = 'JPIEE (Institute of Education)'
ON CONFLICT DO NOTHING;

-- 11. Medical Services & Clinical Specialties (all 27 exact HR department names)
INSERT INTO department_group_members (group_id, department_name)
SELECT g.id, v.dept
FROM department_groups g
JOIN (VALUES
  ('MEDICAL SERVICES'),
  ('MEDICAL EDUCATION'),
  ('ACCIDENT & EMERGENCY (CASUALTY)'),
  ('ANESTHESIOLOGY'),
  ('CARDIOLOGY'),
  ('CARDIOTHORACIC AND VASCULAR SURGERY (CTVS)'),
  ('CATHLAB'),
  ('COSMETOLOGY'),
  ('CRANIO-MAXILLOFACIAL SURGERY'),
  ('CRITICAL CARE'),
  ('DENTISTRY'),
  ('DIALYSIS'),
  ('EMERGENCY MEDICINE'),
  ('ENT (OTO-RHINO-LARYNGOLOGY)'),
  ('FAMILY MEDICINE'),
  ('GENERAL MEDICINE'),
  ('GENERAL SURGERY'),
  ('GYNAECOLOGY'),
  ('MATERNAL-FETAL MEDICINE'),
  ('NEUROLOGY'),
  ('OBSTETRICS & GYNAECOLOGY'),
  ('OPERATION THEATRE COMPLEX'),
  ('OPHTHALMOLOGY'),
  ('ORTHOPAEDICS'),
  ('PAEDIATRICS'),
  ('PEDIATRIC'),
  ('PLASTIC SURGERY')
) AS v(dept) ON TRUE
WHERE g.name = 'Medical Services & Clinical Specialties'
ON CONFLICT DO NOTHING;
