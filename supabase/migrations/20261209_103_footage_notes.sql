-- ============================================================
-- 103 — Footage notes: what each video shows.
--
-- Step 2 of the footage catalog. Migration 102 listed every Frame.io file.
-- These tables hold a written description of each VIDEO, so Claude can read
-- the notes for the whole library before anyone asks for a clip.
--
--   footage_notes     one row per video: the queue AND the result
--   footage_moments   the stretches inside a video, with timestamps
--   footage_jobs      on/off switch, spending cap and last error per job
--
-- Filled by GET /api/cron/footage-notes. That job spends money (Claude API),
-- so nothing is described until a file is queued here with status 'pending',
-- the job is enabled, and a spending cap is set.
--
-- Also in this migration: a correction to the exact-copies view from 102.
--
-- Additive only, apart from that one view definition.
-- ============================================================

create table if not exists public.footage_jobs (
  job            text primary key,              -- 'frameio_inventory' | 'footage_notes'
  enabled        boolean not null default true,
  settings       jsonb not null default '{}'::jsonb,
  last_run_at    timestamptz,
  last_ok_at     timestamptz,
  last_error     text,
  last_error_at  timestamptz
);

comment on table public.footage_jobs is
  'One row per footage-catalog job: on/off switch, settings (footage_notes: spend_cap_usd, model) and the last error it hit.';

insert into public.footage_jobs (job, enabled, settings) values
  ('frameio_inventory', true, '{}'::jsonb),
  ('footage_notes', true, '{"spend_cap_usd": 25, "model": "claude-haiku-5-5"}'::jsonb)
on conflict (job) do nothing;

create table if not exists public.footage_notes (
  file_id         text primary key,              -- frameio_inventory_files.file_id
  status          text not null default 'pending'
                    check (status in ('pending', 'done', 'skipped', 'error', 'copy')),
  copy_of         text,                          -- status 'copy': the file_id whose notes apply to this one too
  summary         text,                          -- two or three plain sentences
  kind            text,                          -- raw | edit | graphic | other
  setting         text,
  people_count    text,                          -- none | one | two | small group | crowd
  shot_types      text[] not null default '{}',
  visible_brands  text[] not null default '{}',
  products        text[] not null default '{}',
  text_on_screen  text[] not null default '{}',
  usable_for      text[] not null default '{}',
  quality_flags   text[] not null default '{}',
  search_text     text,                          -- everything above in one block, for word search
  frames          integer,                       -- frames on the contact sheet that was read
  model           text,
  input_tokens    integer,
  output_tokens   integer,
  cost_usd        numeric,
  attempts        integer not null default 0,
  error           text,
  queued_at       timestamptz not null default now(),
  described_at    timestamptz
);

comment on table public.footage_notes is
  'What each Frame.io video shows, written by Claude from the video''s contact sheet. status=pending means "queued, not described yet". Written by /api/cron/footage-notes.';

create index if not exists footage_notes_todo_idx
  on public.footage_notes (queued_at, file_id) where status = 'pending';
create index if not exists footage_notes_search_idx
  on public.footage_notes using gin (to_tsvector('english', coalesce(search_text, '')));
create index if not exists footage_notes_copy_of_idx
  on public.footage_notes (copy_of) where copy_of is not null;

create table if not exists public.footage_moments (
  id             bigint generated always as identity primary key,
  file_id        text not null references public.footage_notes (file_id) on delete cascade,
  start_frame    integer not null,
  end_frame      integer not null,
  start_seconds  numeric,                        -- null when the clip's length is unknown
  end_seconds    numeric,
  what           text not null
);

comment on table public.footage_moments is
  'Stretches inside a video (start and end seconds, one sentence on what is happening). Written by /api/cron/footage-notes.';

create index if not exists footage_moments_file_idx on public.footage_moments (file_id, start_frame);
create index if not exists footage_moments_search_idx
  on public.footage_moments using gin (to_tsvector('english', what));

alter table public.footage_jobs enable row level security;
alter table public.footage_notes enable row level security;
alter table public.footage_moments enable row level security;

drop policy if exists footage_jobs_staff_all on public.footage_jobs;
create policy footage_jobs_staff_all on public.footage_jobs
  for all to authenticated using (public.is_postgame_staff()) with check (public.is_postgame_staff());

drop policy if exists footage_notes_staff_all on public.footage_notes;
create policy footage_notes_staff_all on public.footage_notes
  for all to authenticated using (public.is_postgame_staff()) with check (public.is_postgame_staff());

drop policy if exists footage_moments_staff_all on public.footage_moments;
create policy footage_moments_staff_all on public.footage_moments
  for all to authenticated using (public.is_postgame_staff()) with check (public.is_postgame_staff());

-- Progress and total spend, in one row. The job reads this before every run.
create or replace view public.footage_notes_progress
with (security_invoker = true) as
select
  count(*) filter (where status = 'pending')  as pending,
  count(*) filter (where status = 'done')     as done,
  count(*) filter (where status = 'skipped')  as skipped,
  count(*) filter (where status = 'error')    as errors,
  count(*) filter (where status = 'copy')     as copies,
  coalesce(sum(cost_usd), 0)                  as spent_usd
from public.footage_notes;

-- The catalog: every Frame.io file with its notes beside it. A file marked as
-- a copy shows the notes of the file it is a copy of.
create or replace view public.footage_catalog
with (security_invoker = true) as
select
  f.file_id,
  f.project_name,
  f.folder_path,
  f.name,
  f.media_type,
  f.file_size,
  f.duration_seconds,
  f.view_url,
  own.status                         as notes_status,
  own.copy_of,
  n.summary,
  n.kind,
  n.setting,
  n.people_count,
  n.shot_types,
  n.visible_brands,
  n.products,
  n.text_on_screen,
  n.usable_for,
  n.quality_flags,
  n.search_text,
  n.described_at,
  coalesce(own.copy_of, own.file_id) as notes_file_id
from public.frameio_inventory_files f
left join public.footage_notes own on own.file_id = f.file_id
left join public.footage_notes n   on n.file_id = coalesce(own.copy_of, own.file_id);

comment on view public.footage_catalog is
  'Every Frame.io file with what it shows. Search search_text with to_tsvector/plainto_tsquery; join footage_moments on notes_file_id for timestamps.';

-- ------------------------------------------------------------
-- CORRECTION to 102's exact-copies view.
-- "Same size to the byte" turned out NOT to be enough: camera files recorded
-- at a fixed quality and the same length come out the same size even when they
-- are different shots (FX3_Luke_3365.MP4 and FX3_Luke_3401.MP4 are both
-- 201,608,427 bytes). The view now also requires the same file name. That
-- misses a copy that was renamed, which is the safe direction to be wrong in.
-- ------------------------------------------------------------
create or replace view public.frameio_inventory_exact_copies
with (security_invoker = true) as
select
  file_size,
  media_type,
  count(*)                                  as copies,
  count(distinct project_id)                as projects,
  (count(*) - 1) * file_size                as wasted_bytes,
  min(name)                                 as example_name,
  array_agg(file_id order by frameio_created_at nulls last, file_id) as file_ids,
  array_agg(folder_path order by frameio_created_at nulls last, file_id) as folder_paths
from public.frameio_inventory_files
where file_size >= 1000000
group by file_size, media_type, lower(name)
having count(*) > 1;

comment on view public.frameio_inventory_exact_copies is
  'Groups of Frame.io files with the same name, byte size and type: the same file filed in more than one place.';
