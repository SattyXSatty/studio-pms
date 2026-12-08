-- 0002_projects_memberships_scope_stubs.sql
-- Projects, project memberships, deal notes, milestones, deliverables, threads, versions, files, comments, invoices, payments, change requests.

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  client_company_id TEXT NOT NULL REFERENCES client_companies(id) ON DELETE RESTRICT,
  stage TEXT NOT NULL CHECK (stage IN (
    'lead', 'quoted', 'won', 'lost', 'kickoff', 'in_production', 'delivered', 'closed', 'on_hold', 'cancelled'
  )),
  sales_owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  campaign_key TEXT,
  value_minor BIGINT NOT NULL DEFAULT 0,
  currency TEXT NOT NULL CHECK (currency IN ('INR', 'USD')),
  schedule_label TEXT,
  included_rounds INTEGER NOT NULL DEFAULT 3,
  contract_days INTEGER NOT NULL DEFAULT 12,
  calendar_version TEXT NOT NULL DEFAULT 'cal-1',
  advance_required BOOLEAN NOT NULL DEFAULT true,
  finals_locked_until_paid BOOLEAN NOT NULL DEFAULT true,
  proof_on_file BOOLEAN NOT NULL DEFAULT false,
  po_number TEXT,
  won_at TIMESTAMPTZ,
  quote_sent_at DATE,
  brief_locked_at DATE,
  original_due_date DATE,
  current_due_date DATE,
  projected_finish DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (studio_id, code)
);

CREATE TABLE IF NOT EXISTS project_members (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('design_head', 'artist', 'client_owner', 'client_reviewer')),
  is_backup_approver BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'removed')),
  accepted_at TIMESTAMPTZ,
  removed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (studio_id, project_id, user_id),
  CONSTRAINT backup_only_for_reviewer_check CHECK (
    NOT is_backup_approver OR role = 'client_reviewer'
  )
);

-- One active Client Owner per project
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_owner_per_project
  ON project_members (studio_id, project_id)
  WHERE role = 'client_owner' AND status = 'active';

-- At most one active named backup approver per project
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_backup_per_project
  ON project_members (studio_id, project_id)
  WHERE is_backup_approver = true AND status = 'active';

CREATE INDEX IF NOT EXISTS idx_project_members_user ON project_members(user_id, status);

CREATE TABLE IF NOT EXISTS deal_notes (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS milestones (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  planned_days INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'not_started',
  planned_start DATE,
  planned_end DATE,
  actual_start DATE,
  actual_end DATE,
  projected_end DATE,
  owner_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS deliverables (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  kind TEXT NOT NULL,
  scope_revision INTEGER NOT NULL DEFAULT 1,
  formats TEXT[] NOT NULL DEFAULT ARRAY['MP4']::TEXT[],
  aspect_ratio TEXT,
  quantity INTEGER NOT NULL DEFAULT 1,
  creative_approved BOOLEAN NOT NULL DEFAULT false,
  master_storage_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('client', 'internal')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, kind)
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS versions (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  milestone_id TEXT NOT NULL REFERENCES milestones(id) ON DELETE CASCADE,
  deliverable_id TEXT REFERENCES deliverables(id) ON DELETE SET NULL,
  number INTEGER NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('internal', 'shared')),
  proxy_status TEXT NOT NULL DEFAULT 'ready',
  proxy_storage_key TEXT,
  source_fps NUMERIC(8,3) DEFAULT 25,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (milestone_id, number)
);

CREATE TABLE IF NOT EXISTS file_assets (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  section TEXT NOT NULL CHECK (section IN ('brief', 'wip', 'final', 'commercial')),
  version_id TEXT REFERENCES versions(id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  checksum TEXT,
  storage_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rounds (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  milestone_id TEXT NOT NULL REFERENCES milestones(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  submitted_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  counted BOOLEAN NOT NULL DEFAULT true,
  idempotency_key TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  asset_id TEXT,
  anchor_type TEXT NOT NULL DEFAULT 'general' CHECK (anchor_type IN ('frame', 'pin', 'general')),
  frame INTEGER,
  fps NUMERIC(8,3),
  x_pct NUMERIC(5,2),
  y_pct NUMERIC(5,2),
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'open', 'in_progress', 'resolved', 'verified', 'reopened')),
  conflict_flagged BOOLEAN NOT NULL DEFAULT false,
  round_id TEXT REFERENCES rounds(id) ON DELETE SET NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number TEXT NOT NULL,
  label TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('INR', 'USD')),
  subtotal_minor BIGINT NOT NULL,
  tax_minor BIGINT NOT NULL DEFAULT 0,
  total_minor BIGINT NOT NULL,
  issue_date DATE,
  due_date DATE,
  status TEXT NOT NULL CHECK (status IN ('draft', 'sent', 'partly_paid', 'paid', 'overdue', 'void')),
  void_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (studio_id, number)
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  received_on DATE NOT NULL,
  amount_minor BIGINT NOT NULL,
  tds_minor BIGINT NOT NULL DEFAULT 0,
  mode TEXT NOT NULL,
  reference TEXT,
  recorded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS change_requests (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('extra_round', 'out_of_scope', 'timeline')),
  description TEXT NOT NULL,
  amount_minor BIGINT,
  currency TEXT CHECK (currency IN ('INR', 'USD')),
  days_impact INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'awaiting_price',
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
