-- Brio CRM, schema v1.
-- Every business table carries org_id. Isolation between organisations is enforced by
-- PostgreSQL itself (row-level security, see 002_security.sql), not only by the API code.

CREATE EXTENSION IF NOT EXISTS pg_trgm;   -- fast "contains" search on names and emails
CREATE EXTENSION IF NOT EXISTS citext;    -- case-insensitive emails

CREATE TABLE orgs (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    currency    char(3) NOT NULL DEFAULT 'EUR',
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TYPE member_role AS ENUM ('owner', 'admin', 'manager', 'rep');

CREATE TABLE users (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id         uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    email          citext NOT NULL UNIQUE,
    name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    password_hash  text NOT NULL,
    role           member_role NOT NULL DEFAULT 'rep',
    active         boolean NOT NULL DEFAULT true,
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX users_org ON users (org_id);

-- refresh tokens are stored hashed; rotating one revokes it, reusing a revoked one revokes the whole family
CREATE TABLE refresh_tokens (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    family      uuid NOT NULL,
    token_hash  text NOT NULL UNIQUE,
    expires_at  timestamptz NOT NULL,
    revoked_at  timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_family ON refresh_tokens (family);

CREATE TABLE invites (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id      uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    email       citext NOT NULL,
    role        member_role NOT NULL CHECK (role <> 'owner'),
    token_hash  text NOT NULL UNIQUE,
    invited_by  uuid REFERENCES users(id) ON DELETE SET NULL,
    expires_at  timestamptz NOT NULL,
    accepted_at timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TYPE stage_kind AS ENUM ('open', 'won', 'lost');

CREATE TABLE stages (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id      uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    name        text NOT NULL,
    position    int NOT NULL,
    probability int NOT NULL CHECK (probability BETWEEN 0 AND 100),
    kind        stage_kind NOT NULL DEFAULT 'open',
    UNIQUE (org_id, position)
);

CREATE TABLE companies (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id      uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    domain      text,
    industry    text,
    city        text,
    owner_id    uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX companies_org ON companies (org_id);
CREATE INDEX companies_name_trgm ON companies USING gin (name gin_trgm_ops);

CREATE TABLE contacts (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id      uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    company_id  uuid REFERENCES companies(id) ON DELETE SET NULL,
    first_name  text NOT NULL CHECK (length(first_name) BETWEEN 1 AND 60),
    last_name   text NOT NULL DEFAULT '',
    email       citext,
    phone       text,
    title       text,
    owner_id    uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, email)
);
CREATE INDEX contacts_org ON contacts (org_id);
CREATE INDEX contacts_company ON contacts (company_id);
CREATE INDEX contacts_search_trgm ON contacts
    USING gin ((first_name || ' ' || last_name || ' ' || coalesce(email::text, '')) gin_trgm_ops);

CREATE TABLE deals (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    title           text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    value_cents     bigint NOT NULL DEFAULT 0 CHECK (value_cents >= 0),
    stage_id        uuid NOT NULL REFERENCES stages(id),
    position        double precision NOT NULL DEFAULT 0,   -- order inside a kanban column
    company_id      uuid REFERENCES companies(id) ON DELETE SET NULL,
    contact_id      uuid REFERENCES contacts(id) ON DELETE SET NULL,
    owner_id        uuid REFERENCES users(id) ON DELETE SET NULL,
    expected_close  date,
    closed_at       timestamptz,
    lost_reason     text,
    version         int NOT NULL DEFAULT 1,                -- optimistic locking: bumped on every change
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deals_org_stage ON deals (org_id, stage_id, position);
CREATE INDEX deals_owner ON deals (owner_id);
CREATE INDEX deals_title_trgm ON deals USING gin (title gin_trgm_ops);

-- every stage change, for the funnel and "time in stage" reports
CREATE TABLE deal_stage_history (
    id          bigserial PRIMARY KEY,
    org_id      uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    deal_id     uuid NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
    from_stage  uuid REFERENCES stages(id),
    to_stage    uuid NOT NULL REFERENCES stages(id),
    changed_by  uuid REFERENCES users(id) ON DELETE SET NULL,
    changed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deal_stage_history_deal ON deal_stage_history (deal_id, changed_at);

CREATE TYPE activity_kind AS ENUM ('call', 'meeting', 'email', 'task', 'note');

CREATE TABLE activities (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id      uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    kind        activity_kind NOT NULL,
    subject     text NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
    body        text NOT NULL DEFAULT '',
    due_at      timestamptz,
    done_at     timestamptz,
    deal_id     uuid REFERENCES deals(id) ON DELETE CASCADE,
    contact_id  uuid REFERENCES contacts(id) ON DELETE CASCADE,
    company_id  uuid REFERENCES companies(id) ON DELETE CASCADE,
    assignee_id uuid REFERENCES users(id) ON DELETE SET NULL,
    created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activities_org_due ON activities (org_id, due_at) WHERE done_at IS NULL;
CREATE INDEX activities_deal ON activities (deal_id);

CREATE TABLE audit_log (
    id          bigserial PRIMARY KEY,
    org_id      uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
    user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
    entity      text NOT NULL,
    entity_id   uuid NOT NULL,
    action      text NOT NULL,
    changes     jsonb NOT NULL DEFAULT '{}',
    at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_org_at ON audit_log (org_id, at DESC);
