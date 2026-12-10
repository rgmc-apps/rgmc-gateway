ALTER TABLE epics DROP CONSTRAINT epics_epic_status_check;
ALTER TABLE epics ADD CONSTRAINT epics_epic_status_check
  CHECK (epic_status = ANY (ARRAY['for_approval'::text, 'planning'::text, 'active'::text, 'on_hold'::text, 'done'::text, 'cancelled'::text, 'rejected'::text]));
ALTER TABLE epics ADD COLUMN IF NOT EXISTS approval_remarks TEXT;
ALTER TABLE epics ADD COLUMN IF NOT EXISTS approved_by TEXT;
ALTER TABLE epics ADD COLUMN IF NOT EXISTS approval_processed_at TIMESTAMPTZ;
