-- 0007_m4_timeline_waits_holds.sql
-- M4: Parallel milestone groups, completion rules, wait/hold intervals, approved date adjustments, and project hold state.

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS on_hold_since TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS hold_reason TEXT;

ALTER TABLE milestones
  ADD COLUMN IF NOT EXISTS parallel_with_prev BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS completion_rule TEXT NOT NULL DEFAULT 'client' CHECK (completion_rule IN ('studio', 'client', 'both')),
  ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'client_review' CHECK (kind IN ('client_input', 'client_review', 'internal', 'delivery')),
  ADD COLUMN IF NOT EXISTS studio_ready_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS client_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS wait_intervals (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  milestone_id TEXT REFERENCES milestones(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('critical_wait', 'noncritical', 'hold', 'studio')),
  reason TEXT NOT NULL DEFAULT 'client_review',
  start_offset_minutes INTEGER,
  end_offset_minutes INTEGER,
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wait_intervals_project ON wait_intervals(project_id);

CREATE TABLE IF NOT EXISTS approved_date_adjustments (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  change_request_id TEXT REFERENCES change_requests(id) ON DELETE SET NULL,
  days_added INTEGER NOT NULL,
  reason TEXT NOT NULL,
  approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON wait_intervals, approved_date_adjustments TO pipeline_app;

ALTER TABLE wait_intervals ENABLE ROW LEVEL SECURITY;
ALTER TABLE wait_intervals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS wait_intervals_select_policy ON wait_intervals;
CREATE POLICY wait_intervals_select_policy ON wait_intervals FOR SELECT
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = wait_intervals.project_id AND app_can_see_project(p.id, p.stage)
    )
  );
DROP POLICY IF EXISTS wait_intervals_insert_policy ON wait_intervals;
CREATE POLICY wait_intervals_insert_policy ON wait_intervals FOR INSERT
  WITH CHECK (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('design_head'))
  );
DROP POLICY IF EXISTS wait_intervals_update_policy ON wait_intervals;
CREATE POLICY wait_intervals_update_policy ON wait_intervals FOR UPDATE
  USING (
    studio_id = app_studio_id() AND app_studio_user_active()
    AND (app_has_role('admin') OR app_has_role('design_head'))
  );

ALTER TABLE approved_date_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE approved_date_adjustments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS approved_date_adjustments_select_policy ON approved_date_adjustments;
CREATE POLICY approved_date_adjustments_select_policy ON approved_date_adjustments FOR SELECT
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = approved_date_adjustments.project_id AND app_can_see_project(p.id, p.stage)
    )
  );
DROP POLICY IF EXISTS approved_date_adjustments_insert_policy ON approved_date_adjustments;
CREATE POLICY approved_date_adjustments_insert_policy ON approved_date_adjustments FOR INSERT
  WITH CHECK (
    studio_id = app_studio_id() AND (
      (app_studio_user_active() AND app_has_role('admin')) OR
      app_is_active_client_owner(project_id)
    )
  );
