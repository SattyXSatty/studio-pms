-- 0010_m8_finance_adjustments_release.sql
-- M8: Immutable invoice adjustments (write-offs, credits, payment reversals), scoped deliverable release overrides, and master download audit trail.

CREATE TABLE IF NOT EXISTS invoice_adjustments (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  payment_id TEXT REFERENCES payments(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('write_off', 'credit', 'payment_reversal')),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency IN ('INR', 'USD')),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  effective_on DATE NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_invoice_adjustments_invoice ON invoice_adjustments(invoice_id);

CREATE TABLE IF NOT EXISTS release_overrides (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  deliverable_id TEXT NOT NULL REFERENCES deliverables(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  effective_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_release_overrides_deliverable ON release_overrides(deliverable_id);

CREATE TABLE IF NOT EXISTS master_download_audits (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  deliverable_id TEXT NOT NULL REFERENCES deliverables(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  range_header TEXT,
  downloaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_master_download_audits_deliv ON master_download_audits(deliverable_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON invoice_adjustments, release_overrides, master_download_audits TO pipeline_app;

-- Forced RLS
ALTER TABLE invoice_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_adjustments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS invoice_adjustments_select_policy ON invoice_adjustments;
CREATE POLICY invoice_adjustments_select_policy ON invoice_adjustments FOR SELECT
  USING (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales')));
DROP POLICY IF EXISTS invoice_adjustments_insert_policy ON invoice_adjustments;
CREATE POLICY invoice_adjustments_insert_policy ON invoice_adjustments FOR INSERT
  WITH CHECK (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales')));

ALTER TABLE release_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE release_overrides FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS release_overrides_select_policy ON release_overrides;
CREATE POLICY release_overrides_select_policy ON release_overrides FOR SELECT
  USING (
    studio_id = app_studio_id() AND (
      (app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head'))) OR
      app_is_active_member(project_id)
    )
  );
DROP POLICY IF EXISTS release_overrides_insert_policy ON release_overrides;
CREATE POLICY release_overrides_insert_policy ON release_overrides FOR INSERT
  WITH CHECK (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales')));

ALTER TABLE master_download_audits ENABLE ROW LEVEL SECURITY;
ALTER TABLE master_download_audits FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS master_download_audits_select_policy ON master_download_audits;
CREATE POLICY master_download_audits_select_policy ON master_download_audits FOR SELECT
  USING (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales')));
DROP POLICY IF EXISTS master_download_audits_insert_policy ON master_download_audits;
CREATE POLICY master_download_audits_insert_policy ON master_download_audits FOR INSERT
  WITH CHECK (studio_id = app_studio_id());
