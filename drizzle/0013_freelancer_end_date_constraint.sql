-- Round 5 Migration: Freelancers must always have an access_ends_on date
-- Enforce at DB level on both studio_memberships and invitations.

UPDATE studio_memberships
SET access_ends_on = '2026-12-31'
WHERE is_freelance = true
  AND access_ends_on IS NULL;

UPDATE invitations
SET access_ends_on = (expires_at::date + INTERVAL '30 days')::date
WHERE is_freelance = true
  AND access_ends_on IS NULL;

ALTER TABLE studio_memberships
  DROP CONSTRAINT IF EXISTS freelance_requires_end_date_check;

ALTER TABLE studio_memberships
  ADD CONSTRAINT freelance_requires_end_date_check
  CHECK (NOT is_freelance OR access_ends_on IS NOT NULL);

ALTER TABLE invitations
  DROP CONSTRAINT IF EXISTS invitation_freelance_requires_end_date_check;

ALTER TABLE invitations
  ADD CONSTRAINT invitation_freelance_requires_end_date_check
  CHECK (NOT is_freelance OR access_ends_on IS NOT NULL);
