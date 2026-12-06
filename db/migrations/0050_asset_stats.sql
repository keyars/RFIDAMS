-- Pre-aggregated asset counts so list headers and dashboards do not scan every asset.
CREATE TABLE app.asset_stats (
  company_id  uuid NOT NULL,
  branch_id   uuid NOT NULL,
  category_id uuid NOT NULL,
  location_id uuid NOT NULL,
  status      text NOT NULL,
  tag_state   text NOT NULL,
  is_active   boolean NOT NULL,
  n           bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, branch_id, category_id, location_id, status, tag_state, is_active)
);

ALTER TABLE app.asset_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.asset_stats FORCE ROW LEVEL SECURITY;
CREATE POLICY asset_stats_tenant ON app.asset_stats USING (company_id = app.current_company_id()) WITH CHECK (company_id = app.current_company_id());
GRANT SELECT ON app.asset_stats TO app_api, app_worker, app_readonly;

CREATE OR REPLACE FUNCTION app.asset_stats_apply(sign int, rows_ record) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END $$;
DROP FUNCTION app.asset_stats_apply(int, record);

CREATE OR REPLACE FUNCTION app.asset_stats_rebuild() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = app, pg_temp AS $$
  DELETE FROM app.asset_stats;
  INSERT INTO app.asset_stats
    SELECT company_id, branch_id, category_id, location_id, status, tag_state::text, is_active, count(*)
      FROM app.assets GROUP BY 1,2,3,4,5,6,7;
$$;

CREATE OR REPLACE FUNCTION app.asset_stats_ins() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  INSERT INTO app.asset_stats
    SELECT company_id, branch_id, category_id, location_id, status, tag_state::text, is_active, count(*)
      FROM new_rows GROUP BY 1,2,3,4,5,6,7
  ON CONFLICT (company_id, branch_id, category_id, location_id, status, tag_state, is_active)
  DO UPDATE SET n = app.asset_stats.n + EXCLUDED.n;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION app.asset_stats_del() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  UPDATE app.asset_stats s SET n = s.n - d.c
    FROM (SELECT company_id, branch_id, category_id, location_id, status, tag_state::text AS tag_state, is_active, count(*) AS c
            FROM old_rows GROUP BY 1,2,3,4,5,6,7) d
   WHERE s.company_id = d.company_id AND s.branch_id = d.branch_id AND s.category_id = d.category_id
     AND s.location_id = d.location_id AND s.status = d.status AND s.tag_state = d.tag_state AND s.is_active = d.is_active;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION app.asset_stats_upd() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  -- net change per group: new rows minus old rows
  INSERT INTO app.asset_stats
    SELECT company_id, branch_id, category_id, location_id, status, tag_state, is_active, sum(d)
      FROM (
        SELECT company_id, branch_id, category_id, location_id, status, tag_state::text AS tag_state, is_active, 1::bigint AS d FROM new_rows
        UNION ALL
        SELECT company_id, branch_id, category_id, location_id, status, tag_state::text, is_active, -1 FROM old_rows
      ) x GROUP BY 1,2,3,4,5,6,7 HAVING sum(d) <> 0
  ON CONFLICT (company_id, branch_id, category_id, location_id, status, tag_state, is_active)
  DO UPDATE SET n = app.asset_stats.n + EXCLUDED.n;
  RETURN NULL;
END $$;

CREATE TRIGGER trg_asset_stats_ins AFTER INSERT ON app.assets
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION app.asset_stats_ins();
CREATE TRIGGER trg_asset_stats_upd AFTER UPDATE ON app.assets
  REFERENCING NEW TABLE AS new_rows OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.asset_stats_upd();
CREATE TRIGGER trg_asset_stats_del AFTER DELETE ON app.assets
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION app.asset_stats_del();

SELECT app.asset_stats_rebuild();
