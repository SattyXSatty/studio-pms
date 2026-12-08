-- 0006_m3_brief_approvals_overrides.sql
-- M3: Manual invoice-to-obligation link, brief checklist, shared approval primitive, immutable brief snapshots, and audited advance overrides.

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS obligation_id TEXT REFERENCES obligations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_obligation ON invoices(obligation_id);

CREATE TABLE IF NOT EXISTS brief_checklist_items (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  item_key TEXT NOT NULL,
  label TEXT NOT NULL,
  required BOOLEAN NOT NULL DEFAULT true,
  completed BOOLEAN NOT NULL DEFAULT false,
  file_asset_id TEXT REFERENCES file_assets(id) ON DELETE SET NULL,
  completed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, item_key)
);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('brief_lock', 'change_request', 'final_delivery')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'withdrawn', 'expired')),
  requested_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  terms_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key TEXT,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_approvals_idempotency
  ON approvals (studio_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Immutable once decided (PRD §11 Approvals: "Immutable once decided; terms_snapshot keeps what the client accepted")
CREATE OR REPLACE FUNCTION prevent_decided_approval_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.status IN ('approved', 'declined') THEN
    RAISE EXCEPTION 'Approval % is already decided (%) and immutable', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_approval_immutable_once_decided ON approvals;
CREATE TRIGGER trg_approval_immutable_once_decided
  BEFORE UPDATE OR DELETE ON approvals
  FOR EACH ROW EXECUTE FUNCTION prevent_decided_approval_mutation();

CREATE TABLE IF NOT EXISTS brief_snapshots (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1,
  calendar_version TEXT NOT NULL DEFAULT 'cal-1',
  working_days TEXT[] NOT NULL DEFAULT ARRAY['mon','tue','wed','thu','fri','sat'],
  holidays DATE[] NOT NULL DEFAULT ARRAY[]::DATE[],
  contract_days INTEGER NOT NULL,
  response_minutes INTEGER NOT NULL DEFAULT 480,
  included_rounds INTEGER NOT NULL DEFAULT 3,
  round_policy TEXT NOT NULL DEFAULT 'project',
  deliverable_ids TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  payment_terms JSONB NOT NULL DEFAULT '{}'::jsonb,
  accepted_on DATE NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  studio_ready_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approval_id TEXT REFERENCES approvals(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, revision)
);

CREATE OR REPLACE FUNCTION prevent_brief_snapshot_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'brief_snapshots is immutable' USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_brief_snapshot_immutable ON brief_snapshots;
CREATE TRIGGER trg_brief_snapshot_immutable
  BEFORE UPDATE OR DELETE ON brief_snapshots
  FOR EACH ROW EXECUTE FUNCTION prevent_brief_snapshot_mutation();

CREATE TABLE IF NOT EXISTS advance_overrides (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  obligation_id TEXT REFERENCES obligations(id) ON DELETE SET NULL,
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  effective_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_advance_overrides_project ON advance_overrides(project_id);

-- Grant pipeline_app access
GRANT SELECT, INSERT, UPDATE, DELETE ON brief_checklist_items, approvals, brief_snapshots, advance_overrides TO pipeline_app;

-- Forced RLS
ALTER TABLE brief_checklist_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE brief_checklist_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS brief_checklist_select_policy ON brief_checklist_items;
CREATE POLICY brief_checklist_select_policy ON brief_checklist_items FOR SELECT
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = brief_checklist_items.project_id AND app_can_see_project(p.id, p.stage)
    )
  );
DROP POLICY IF EXISTS brief_checklist_insert_policy ON brief_checklist_items;
CREATE POLICY brief_checklist_insert_policy ON brief_checklist_items FOR INSERT
  WITH CHECK (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = brief_checklist_items.project_id AND app_can_see_project(p.id, p.stage)
    )
  );
DROP POLICY IF EXISTS brief_checklist_update_policy ON brief_checklist_items;
CREATE POLICY brief_checklist_update_policy ON brief_checklist_items FOR UPDATE
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = brief_checklist_items.project_id AND app_can_see_project(p.id, p.stage)
    )
  );

ALTER TABLE approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE approvals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS approvals_select_policy ON approvals;
CREATE POLICY approvals_select_policy ON approvals FOR SELECT
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = approvals.project_id AND app_can_see_project(p.id, p.stage)
    )
  );
DROP POLICY IF EXISTS approvals_insert_policy ON approvals;
CREATE POLICY approvals_insert_policy ON approvals FOR INSERT
  WITH CHECK (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head'))
  );
DROP POLICY IF EXISTS approvals_update_policy ON approvals;
CREATE POLICY approvals_update_policy ON approvals FOR UPDATE
  USING (
    studio_id = app_studio_id() AND (
      (app_studio_user_active() AND (app_has_role('admin') OR app_has_role('design_head'))) OR
      app_is_active_member(project_id)
    )
  );

ALTER TABLE brief_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE brief_snapshots FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS brief_snapshots_select_policy ON brief_snapshots;
CREATE POLICY brief_snapshots_select_policy ON brief_snapshots FOR SELECT
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = brief_snapshots.project_id AND app_can_see_project(p.id, p.stage)
    )
  );
DROP POLICY IF EXISTS brief_snapshots_insert_policy ON brief_snapshots;
CREATE POLICY brief_snapshots_insert_policy ON brief_snapshots FOR INSERT
  WITH CHECK (
    studio_id = app_studio_id() AND app_is_active_client_owner(project_id)
  );

ALTER TABLE advance_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE advance_overrides FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS advance_overrides_select_policy ON advance_overrides;
CREATE POLICY advance_overrides_select_policy ON advance_overrides FOR SELECT
  USING (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head'))
  );
DROP POLICY IF EXISTS advance_overrides_insert_policy ON advance_overrides;
CREATE POLICY advance_overrides_insert_policy ON advance_overrides FOR INSERT
  WITH CHECK (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('sales'))
  );
