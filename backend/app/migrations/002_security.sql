-- Row-level security: the database refuses to show or change another organisation's rows.
--
-- The API connects with one database user and, inside every request's transaction, runs
--     SET LOCAL ROLE brio_app;  SELECT set_config('app.org_id', '<org>', true);
-- brio_app is not a superuser and not the table owner, so the policies below always apply to it.
-- If a query forgets "WHERE org_id = ...", PostgreSQL still filters by the current organisation.

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'brio_app') THEN
        CREATE ROLE brio_app NOLOGIN;
    END IF;
END $$;

GRANT brio_app TO CURRENT_USER;   -- lets the API's connection switch into it
GRANT USAGE ON SCHEMA public TO brio_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON
    orgs, stages, companies, contacts, deals, deal_stage_history, activities, audit_log, users, invites
    TO brio_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO brio_app;

CREATE FUNCTION current_org() RETURNS uuid
    LANGUAGE sql STABLE
    AS $$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;

ALTER TABLE orgs ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant ON orgs USING (id = current_org()) WITH CHECK (id = current_org());

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['users', 'invites', 'stages', 'companies', 'contacts', 'deals',
                             'deal_stage_history', 'activities', 'audit_log']
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY tenant ON %I USING (org_id = current_org()) WITH CHECK (org_id = current_org())', t);
    END LOOP;
END $$;

-- the audit log is append-only for the application
REVOKE UPDATE, DELETE ON audit_log FROM brio_app;
