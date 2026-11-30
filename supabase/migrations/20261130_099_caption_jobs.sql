-- ============================================================
-- Captions tool (Admin › Content › Captions) — one row per video run.
--
-- The Hub route (/api/caption-jobs) writes a `pending` row and fires the FFmpeg
-- worker's /captions job; the worker's callback (/api/caption-jobs/callback)
-- flips the row to `done` (with the captioned file's Drive link) or `failed`
-- (with the reason). The Captions page lists recent rows and polls while any
-- are pending. Mirrors video_render_jobs (migration 014).
--
-- All DB access is server-side (service role). Additive only. RLS: staff r/w.
-- ============================================================

create table if not exists public.caption_jobs (
  id               uuid primary key default gen_random_uuid(),
  drive_file_id    text not null,              -- the uncaptioned original (never modified)
  source_name      text,                       -- its file name, for the list
  status           text not null default 'pending',   -- pending | done | failed
  result_file_id   text,                       -- "<name> - Captioned.mp4" in the Captions folder
  result_link      text,                       -- its Drive webViewLink
  result_name      text,
  checks           jsonb,                      -- { total, passed, problems: [{ line, problem }] }
  error            text,
  created_by       uuid,                       -- profiles.id of who pressed "Add captions"
  created_by_email text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists idx_caption_jobs_created on public.caption_jobs (created_at desc);
create index if not exists idx_caption_jobs_status on public.caption_jobs (status);

alter table public.caption_jobs enable row level security;

drop policy if exists caption_jobs_staff_all on public.caption_jobs;
create policy caption_jobs_staff_all on public.caption_jobs
  for all to authenticated using (public.is_staff()) with check (public.is_staff());
