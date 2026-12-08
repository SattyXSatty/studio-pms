-- 0005_m2_deals_obligations_bookings_invites.sql
-- M2: Direct Won deals, proof-pending flag, obligations, dated artist bookings, milestone templates, and project-scoped invitations.

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS proof_pending BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS call_confirmation_note TEXT,
  ADD COLUMN IF NOT EXISTS extra_round_price_minor BIGINT,
  ADD COLUMN IF NOT EXISTS response_window_hours INTEGER NOT NULL DEFAULT 8,
  ADD COLUMN IF NOT EXISTS client_target_date DATE,
  ADD COLUMN IF NOT EXISTS handoff_idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS kickoff_idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_handoff_idempotency
  ON projects (studio_id, handoff_idempotency_key)
  WHERE handoff_idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_kickoff_idempotency
  ON projects (studio_id, kickoff_idempotency_key)
  WHERE kickoff_idempotency_key IS NOT NULL;

ALTER TABLE deliverables
  ADD COLUMN IF NOT EXISTS acceptance_criteria TEXT,
  ADD COLUMN IF NOT EXISTS resolution TEXT,
  ADD COLUMN IF NOT EXISTS duration_seconds INTEGER;

CREATE TABLE IF NOT EXISTS obligations (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  percent INTEGER NOT NULL CHECK (percent > 0 AND percent <= 100),
  principal_minor BIGINT NOT NULL CHECK (principal_minor >= 0),
  currency TEXT NOT NULL CHECK (currency IN ('INR', 'USD')),
  trigger TEXT NOT NULL CHECK (trigger IN (
    'won', 'on_won', 'on_brief_lock', 'on_milestone', 'milestone_approval', 'on_delivery', 'delivery', 'final_delivery', 'days_after_delivery', 'post_release'
  )),
  release_required BOOLEAN NOT NULL DEFAULT true,
  status TEXT NOT NULL DEFAULT 'unbilled' CHECK (status IN ('unbilled', 'invoiced', 'settled', 'credited')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_obligations_project ON obligations(project_id);

ALTER TABLE obligations DROP CONSTRAINT IF EXISTS obligations_trigger_check;
ALTER TABLE obligations ADD CONSTRAINT obligations_trigger_check CHECK (trigger IN (
  'won', 'on_won', 'on_brief_lock', 'on_milestone', 'milestone_approval', 'on_delivery', 'delivery', 'final_delivery', 'days_after_delivery', 'post_release'
));

CREATE TABLE IF NOT EXISTS dated_bookings (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  artist_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  booking_date DATE NOT NULL,
  minutes INTEGER NOT NULL CHECK (minutes > 0 AND minutes <= 960),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dated_bookings_artist_date ON dated_bookings(studio_id, artist_id, booking_date);
CREATE INDEX IF NOT EXISTS idx_dated_bookings_project ON dated_bookings(project_id);

CREATE TABLE IF NOT EXISTS milestone_templates (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (studio_id, name)
);

CREATE TABLE IF NOT EXISTS milestone_template_items (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES milestone_templates(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('client_input', 'client_review', 'internal', 'delivery')),
  planned_days INTEGER NOT NULL DEFAULT 1,
  completion_rule TEXT NOT NULL CHECK (completion_rule IN ('studio', 'client', 'both')),
  UNIQUE (template_id, ordinal)
);

ALTER TABLE invitations
  ADD COLUMN IF NOT EXISTS token_hash TEXT,
  ADD COLUMN IF NOT EXISTS is_backup_approver BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_invitations_token_hash
  ON invitations (token_hash) WHERE token_hash IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_invitations_idempotency
  ON invitations (studio_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- Grant pipeline_app access to new tables
GRANT SELECT, INSERT, UPDATE, DELETE ON obligations, dated_bookings, milestone_templates, milestone_template_items TO pipeline_app;

-- Forced RLS on obligations (Admin/Sales full; Client Owner read-only on active member projects; never Design Head/Artist/Reviewer)
ALTER TABLE obligations ENABLE ROW LEVEL SECURITY;
ALTER TABLE obligations FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS obligations_select_policy ON obligations;
CREATE POLICY obligations_select_policy ON obligations FOR SELECT
  USING (
    studio_id = app_studio_id() AND (
      (app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales'))) OR
      app_is_active_client_owner(project_id)
    )
  );

DROP POLICY IF EXISTS obligations_insert_policy ON obligations;
CREATE POLICY obligations_insert_policy ON obligations FOR INSERT
  WITH CHECK (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales')));

DROP POLICY IF EXISTS obligations_update_policy ON obligations;
CREATE POLICY obligations_update_policy ON obligations FOR UPDATE
  USING (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales')))
  WITH CHECK (studio_id = app_studio_id() AND app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales')));

-- Forced RLS on dated_bookings (Admin & Design Head see all; Artist sees OWN bookings only; Sales & Clients see 0 rows)
ALTER TABLE dated_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE dated_bookings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dated_bookings_select_policy ON dated_bookings;
CREATE POLICY dated_bookings_select_policy ON dated_bookings FOR SELECT
  USING (
    studio_id = app_studio_id() AND app_studio_user_active() AND (
      app_has_role('admin') OR
      app_has_role('design_head') OR
      (app_has_role('artist') AND artist_id = app_user_id())
    )
  );

DROP POLICY IF EXISTS dated_bookings_insert_policy ON dated_bookings;
CREATE POLICY dated_bookings_insert_policy ON dated_bookings FOR INSERT
  WITH CHECK (
    studio_id = app_studio_id() AND app_studio_user_active() AND (
      app_has_role('admin') OR app_has_role('design_head')
    )
  );

DROP POLICY IF EXISTS dated_bookings_delete_policy ON dated_bookings;
CREATE POLICY dated_bookings_delete_policy ON dated_bookings FOR DELETE
  USING (
    studio_id = app_studio_id() AND app_studio_user_active() AND (
      app_has_role('admin') OR app_has_role('design_head')
    )
  );

-- Forced RLS on milestone_templates (Studio read; Admin write)
ALTER TABLE milestone_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE milestone_templates FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS milestone_templates_select_policy ON milestone_templates;
CREATE POLICY milestone_templates_select_policy ON milestone_templates FOR SELECT
  USING (studio_id = app_studio_id() AND app_side() = 'studio' AND app_studio_user_active());
