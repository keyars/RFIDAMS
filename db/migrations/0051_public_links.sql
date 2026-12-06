-- Public links: a QR or web link on a label opens a read-only profile page without signing in.
-- The setting lives in companies.settings.public_links; this adds its history section and the
-- one pre-sign-in lookup the public page needs (company by its code).
ALTER TABLE app.settings_history DROP CONSTRAINT IF EXISTS settings_history_section_check;
ALTER TABLE app.settings_history ADD CONSTRAINT settings_history_section_check
  CHECK (section IN ('company', 'numbering', 'audit_rules', 'security', 'notifications', 'integrations', 'data', 'public_links'));

CREATE OR REPLACE FUNCTION app.public_find_company(p_code text)
RETURNS TABLE (id uuid, name text, primary_colour text, enabled boolean, contact_note text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, pg_temp AS $$
  SELECT c.id, c.name,
         coalesce(c.settings->'branding'->>'primary_colour', '#1F5EFF'),
         coalesce((c.settings->'public_links'->>'enabled')::boolean, true),
         c.settings->'public_links'->>'contact_note'
    FROM app.companies c
   WHERE upper(c.code) = upper(p_code) AND c.is_active
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION app.public_find_company(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_find_company(text) TO app_api;
