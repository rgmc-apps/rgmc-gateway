-- Issue viewers: tracks which staff (admin/management/department head) have
-- opened an issue's detail modal. Viewer list is admin-only (see
-- GET /api/admin/issues/<id>/viewers in controllers/issues.py).
CREATE TABLE IF NOT EXISTS public.issue_views (
    id        UUID        DEFAULT gen_random_uuid() PRIMARY KEY,
    issue_id  UUID        NOT NULL REFERENCES public.issues(id) ON DELETE CASCADE,
    username  TEXT        NOT NULL,
    viewed_at TIMESTAMPTZ DEFAULT now(),
    UNIQUE (issue_id, username)
);

CREATE INDEX IF NOT EXISTS idx_issue_views_issue_id ON public.issue_views(issue_id);

-- Acknowledgement: management, department heads, and admins can mark an
-- issue or epic as "presented to them".
ALTER TABLE public.issues ADD COLUMN IF NOT EXISTS acknowledged    BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.issues ADD COLUMN IF NOT EXISTS acknowledged_by TEXT;
ALTER TABLE public.issues ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ;

ALTER TABLE public.epics ADD COLUMN IF NOT EXISTS acknowledged    BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.epics ADD COLUMN IF NOT EXISTS acknowledged_by TEXT;
ALTER TABLE public.epics ADD COLUMN IF NOT EXISTS acknowledged_at TIMESTAMPTZ;
