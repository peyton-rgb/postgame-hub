-- ============================================================
-- Captions tool — fixing a video after it renders ("Fix captions").
--
-- Until now the worker threw the caption lines away once the video was saved,
-- so a line sitting on someone's face could only be fixed outside the tool.
-- The worker's callback now sends each line (words, timing, position and a
-- caption-free still) and the Hub keeps them here. The Fix captions screen
-- (/admin/content/captions/[id]) edits a line's words or position, writes the
-- change back to `lines`, and re-queues the same row; the worker re-renders
-- from the saved lines without listening to the audio again.
--
-- Additive only. Rows from before this migration have lines = null: the screen
-- offers a one-time re-run for those.
-- ============================================================

alter table public.caption_jobs
  add column if not exists lines          jsonb,        -- [{ text, start, end, bottomY, words: [{start,end,text}], still, stillT }]
  add column if not exists note           text,         -- free note on this video ("moved 0:07 up, was on her face")
  add column if not exists fixed_at       timestamptz,  -- last time a fix was saved
  add column if not exists fixed_by_email text;
