-- ============================================================================
-- Migration 0076: Include ACME-UAE (Al Noor Holdings LLC / Adeeb) in the
--   Login Organization Selector (#11) with brandKey='adeeb' so it keeps
--   its original Adeeb Group branding while other orgs use their own.
-- ============================================================================

UPDATE app.companies
   SET industry_type = 'general',
       industry_config = COALESCE(industry_config, '{}'::jsonb) || jsonb_build_object(
         'demoOrder', 11,
         'industryLabel', 'Enterprise RFID (Adeeb Group)',
         'shortLabel', 'Adeeb · RFID',
         'colour', '#006A71',
         'tagline', 'Full-scale enterprise dataset — 107,466 assets, 42 branches, 470 RFID handhelds',
         'brandKey', 'adeeb'
       )
 WHERE code = 'ACME-UAE';
