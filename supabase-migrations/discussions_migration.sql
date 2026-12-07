-- New "discussions" feature: schedulable multi-participant discussions,
-- promotable to epic/dev item/task, promotable FROM an issue or a dev item,
-- with a comment feed logging every movement (mirrors epics).
CREATE SEQUENCE IF NOT EXISTS discussion_code_seq START 1;

CREATE TABLE IF NOT EXISTS public.discussions (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    discussion_code      TEXT UNIQUE DEFAULT ('DISC-'::text || lpad((nextval('discussion_code_seq'::regclass))::text, 4, '0'::text)),
    title                TEXT NOT NULL,
    description          TEXT,
    status               TEXT NOT NULL DEFAULT 'pending',  -- pending | scheduled | cancelled | finished
    scheduled_at         TIMESTAMPTZ,
    participants         TEXT[] NOT NULL DEFAULT '{}',     -- usernames
    department_id        INTEGER REFERENCES public.departments(department_id),
    department_name      TEXT,
    source_issue_id      UUID REFERENCES public.issues(id),
    source_dev_item_id   UUID REFERENCES public.dev_items(id),
    promoted_epic_id     UUID REFERENCES public.epics(epic_id),
    promoted_dev_item_id UUID REFERENCES public.dev_items(id),
    promoted_task_id     UUID REFERENCES public.tasks(id),
    created_by           TEXT NOT NULL,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.discussion_comments (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    discussion_id   TEXT NOT NULL,
    username        TEXT,
    comment         TEXT NOT NULL,
    attachment_urls TEXT[],
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.discussions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discussion_comments ENABLE ROW LEVEL SECURITY;

-- Lets an issue, once promoted, link back to the discussion it created.
ALTER TABLE public.issues
  ADD COLUMN IF NOT EXISTS discussion_id UUID REFERENCES public.discussions(id);

-- Lets a dev item, once promoted, link back to the discussion it created.
ALTER TABLE public.dev_items
  ADD COLUMN IF NOT EXISTS discussion_id UUID REFERENCES public.discussions(id);
