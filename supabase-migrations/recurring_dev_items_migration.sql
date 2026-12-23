-- Recurring dev items: open-ended items that don't require story points,
-- expected to stay open for their whole start_date..estimated_end_date span.
ALTER TABLE public.dev_items
  ADD COLUMN IF NOT EXISTS is_recurring BOOLEAN NOT NULL DEFAULT false;
