-- 0001_foundations_identity_tenants.sql
-- Tenant root, client companies, users, studio memberships, capabilities, invitations, sessions, magic links.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pipeline_app') THEN
    CREATE ROLE pipeline_app LOGIN PASSWORD 'pipeline_app_dev' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS studios (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  working_days TEXT[] NOT NULL DEFAULT ARRAY['mon','tue','wed','thu','fri','sat'],
  holidays DATE[] NOT NULL DEFAULT ARRAY[]::DATE[],
  calendar_version TEXT NOT NULL DEFAULT 'cal-1',
  hours_start TEXT NOT NULL DEFAULT '09:00',
  hours_end TEXT NOT NULL DEFAULT '17:00',
  working_minutes_per_day INTEGER NOT NULL DEFAULT 480,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS client_companies (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  billing_contact_email TEXT NOT NULL,
  default_currency TEXT NOT NULL CHECK (default_currency IN ('INR', 'USD')),
  advance_required BOOLEAN NOT NULL DEFAULT true,
  finals_locked_until_paid BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (studio_id, key)
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  side TEXT NOT NULL CHECK (side IN ('studio', 'client')),
  client_company_id TEXT REFERENCES client_companies(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'deactivated')),
  deactivated_at TIMESTAMPTZ,
  deactivated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  last_active_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (studio_id, key),
  UNIQUE (studio_id, email),
  CONSTRAINT users_side_company_check CHECK (
    (side = 'studio' AND client_company_id IS NULL) OR
    (side = 'client' AND client_company_id IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS studio_memberships (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  roles TEXT[] NOT NULL,
  sign_in_method TEXT NOT NULL CHECK (sign_in_method IN ('google', 'email_link')),
  is_freelance BOOLEAN NOT NULL DEFAULT false,
  access_ends_on DATE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'deactivated')),
  invite_expires_at DATE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Allowed studio roles: single role OR admin + sales only (PRD §10.1, DECISIONS.md)
  CONSTRAINT studio_roles_allowed_check CHECK (
    roles = ARRAY['admin']::TEXT[] OR
    roles = ARRAY['sales']::TEXT[] OR
    roles = ARRAY['design_head']::TEXT[] OR
    roles = ARRAY['artist']::TEXT[] OR
    roles = ARRAY['admin', 'sales']::TEXT[] OR
    roles = ARRAY['sales', 'admin']::TEXT[]
  ),
  CONSTRAINT freelance_must_be_artist_check CHECK (
    NOT is_freelance OR roles = ARRAY['artist']::TEXT[]
  )
);

-- Enforce that only users with side='studio' can hold a studio_membership
CREATE OR REPLACE FUNCTION enforce_studio_side_on_membership()
RETURNS TRIGGER AS $$
DECLARE
  u_side TEXT;
  u_studio TEXT;
BEGIN
  SELECT side, studio_id INTO u_side, u_studio FROM users WHERE id = NEW.user_id;
  IF u_side IS DISTINCT FROM 'studio' THEN
    RAISE EXCEPTION 'Cannot assign studio membership to non-studio user %', NEW.user_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF u_studio IS DISTINCT FROM NEW.studio_id THEN
    RAISE EXCEPTION 'Studio mismatch on studio membership for user %', NEW.user_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_enforce_studio_side ON studio_memberships;
CREATE TRIGGER trg_enforce_studio_side
  BEFORE INSERT OR UPDATE ON studio_memberships
  FOR EACH ROW EXECUTE FUNCTION enforce_studio_side_on_membership();

-- Last-Admin protection: never allow removing, downgrading, or deactivating the last active admin
CREATE OR REPLACE FUNCTION prevent_last_admin_removal()
RETURNS TRIGGER AS $$
DECLARE
  remaining_admins INTEGER;
BEGIN
  IF (TG_OP = 'DELETE' AND OLD.status = 'active' AND 'admin' = ANY(OLD.roles)) OR
     (TG_OP = 'UPDATE' AND OLD.status = 'active' AND 'admin' = ANY(OLD.roles) AND (NEW.status <> 'active' OR NOT ('admin' = ANY(NEW.roles)))) THEN
    SELECT COUNT(*) INTO remaining_admins
    FROM studio_memberships
    WHERE studio_id = OLD.studio_id
      AND user_id <> OLD.user_id
      AND status = 'active'
      AND 'admin' = ANY(roles);
    IF remaining_admins < 1 THEN
      RAISE EXCEPTION 'Cannot remove or downgrade the last active Admin for studio %', OLD.studio_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_prevent_last_admin_removal ON studio_memberships;
CREATE TRIGGER trg_prevent_last_admin_removal
  BEFORE UPDATE OR DELETE ON studio_memberships
  FOR EACH ROW EXECUTE FUNCTION prevent_last_admin_removal();

CREATE TABLE IF NOT EXISTS capability_settings (
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  role TEXT NOT NULL,
  capability TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  changed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (studio_id, role, capability),
  CONSTRAINT optional_capabilities_only_check CHECK (
    (role = 'design_head' AND capability = 'prospects.view_without_amounts') OR
    (role = 'artist' AND capability = 'finals.download')
  )
);

CREATE TABLE IF NOT EXISTS invitations (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  email TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('studio', 'client')),
  roles TEXT[] NOT NULL,
  client_company_id TEXT REFERENCES client_companies(id) ON DELETE RESTRICT,
  project_id TEXT,
  invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  preview_as_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS magic_link_tokens (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  return_to TEXT NOT NULL DEFAULT '/projects',
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_magic_links_email ON magic_link_tokens(email, created_at);
