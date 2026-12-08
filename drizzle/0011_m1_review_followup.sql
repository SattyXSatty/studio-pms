-- M1 Review Follow-up Migration:
-- 1. Add freelance metadata columns to invitations
-- 2. Add optional capability: artist -> team_load.view_all_artists (default off)
-- 3. Extend dated_bookings_select_policy to honor artist team_load.view_all_artists capability

ALTER TABLE invitations
  ADD COLUMN IF NOT EXISTS is_freelance BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS access_ends_on DATE;

ALTER TABLE capability_settings
  DROP CONSTRAINT IF EXISTS optional_capabilities_only_check;

ALTER TABLE capability_settings
  ADD CONSTRAINT optional_capabilities_only_check CHECK (
    (role = 'design_head' AND capability = 'prospects.view_without_amounts')
    OR (role = 'artist' AND capability = 'finals.download')
    OR (role = 'artist' AND capability = 'team_load.view_all_artists')
  );

DROP POLICY IF EXISTS dated_bookings_select_policy ON dated_bookings;

CREATE POLICY dated_bookings_select_policy ON dated_bookings
  FOR SELECT
  USING (
    studio_id = app_studio_id()
    AND app_studio_user_active()
    AND (
      app_has_role('admin')
      OR app_has_role('design_head')
      OR (
        app_has_role('artist')
        AND (
          artist_id = app_user_id()
          OR EXISTS (
            SELECT 1 FROM capability_settings cs
            WHERE cs.studio_id = app_studio_id()
              AND cs.role = 'artist'
              AND cs.capability = 'team_load.view_all_artists'
              AND cs.enabled = true
          )
        )
      )
    )
  );
