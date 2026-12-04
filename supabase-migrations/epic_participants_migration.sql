-- Adds a participants array to epics: everyone involved in the epic beyond
-- the single Epic Lead (assignee_name/assignee_email). Auto-populated
-- whenever a dev item under the epic gets assigned to someone — see
-- add_epic_participant() in services/epics.py.
ALTER TABLE public.epics
  ADD COLUMN IF NOT EXISTS participants TEXT[] NOT NULL DEFAULT '{}';
