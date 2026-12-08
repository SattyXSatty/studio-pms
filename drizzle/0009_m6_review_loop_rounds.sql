-- 0009_m6_review_loop_rounds.sql
-- M6: Immutable per-version round submissions, free reopens, out-of-scope refunds, explicit V2 fix mapping, and round adjustments.

ALTER TABLE comments
  ADD COLUMN IF NOT EXISTS assignee_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS out_of_scope BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS change_request_id TEXT REFERENCES change_requests(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS resolved_in_version_id TEXT REFERENCES versions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS resolved_asset_id TEXT,
  ADD COLUMN IF NOT EXISTS resolved_frame INTEGER,
  ADD COLUMN IF NOT EXISTS resolved_x_pct NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS resolved_y_pct NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS is_reopen BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS reopened_from_comment_id TEXT REFERENCES comments(id) ON DELETE SET NULL;

ALTER TABLE rounds
  ADD COLUMN IF NOT EXISTS ordinal INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS waived_reason TEXT,
  ADD COLUMN IF NOT EXISTS review_cycle_key TEXT,
  ADD COLUMN IF NOT EXISTS frozen_comment_revisions JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS idx_rounds_review_cycle_key
  ON rounds (studio_id, version_id, review_cycle_key)
  WHERE review_cycle_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS round_adjustments (
  id TEXT PRIMARY KEY,
  studio_id TEXT NOT NULL REFERENCES studios(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  round_id TEXT REFERENCES rounds(id) ON DELETE SET NULL,
  delta INTEGER NOT NULL CHECK (delta <> 0),
  reason TEXT NOT NULL,
  change_request_id TEXT REFERENCES change_requests(id) ON DELETE SET NULL,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Approving an extra-round change request twice grants +1 allowance ONLY ONCE (REVIEW-02)
CREATE UNIQUE INDEX IF NOT EXISTS idx_round_adjustments_cr_once
  ON round_adjustments (studio_id, change_request_id)
  WHERE change_request_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON round_adjustments TO pipeline_app;

ALTER TABLE round_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE round_adjustments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS round_adjustments_select_policy ON round_adjustments;
CREATE POLICY round_adjustments_select_policy ON round_adjustments FOR SELECT
  USING (
    studio_id = app_studio_id() AND EXISTS (
      SELECT 1 FROM projects p WHERE p.id = round_adjustments.project_id AND app_can_see_project(p.id, p.stage)
    )
  );
DROP POLICY IF EXISTS round_adjustments_insert_policy ON round_adjustments;
CREATE POLICY round_adjustments_insert_policy ON round_adjustments FOR INSERT
  WITH CHECK (
    studio_id = app_studio_id() AND (
      (app_studio_user_active() AND (app_has_role('admin') OR app_has_role('sales') OR app_has_role('design_head'))) OR
      app_is_active_client_owner(project_id)
    )
  );
