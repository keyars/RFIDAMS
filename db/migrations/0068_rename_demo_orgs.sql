-- ============================================================================
-- Migration 0068: Rename Healthcare & Corporate IT demo organizations
--   Apollo Metro Medical Center  -> XYZ Medical Center
--   CoreNine Global Technologies -> OClock Software Pvt Ltd
-- ============================================================================

UPDATE app.companies
   SET name = 'XYZ Medical Center'
 WHERE code = 'HEALTH';

UPDATE app.users
   SET email = 'admin@xyz-medical.demo'
 WHERE company_id = (SELECT id FROM app.companies WHERE code = 'HEALTH')
   AND lower(email::text) = 'admin@apollo-health.demo';

UPDATE app.companies
   SET name = 'OClock Software Pvt Ltd'
 WHERE code = 'CORPIT';

UPDATE app.users
   SET email = 'admin@oclock-software.demo'
 WHERE company_id = (SELECT id FROM app.companies WHERE code = 'CORPIT')
   AND lower(email::text) = 'admin@corenine-it.demo';
