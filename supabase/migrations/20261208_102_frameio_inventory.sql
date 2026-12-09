-- ============================================================
-- 102 — Frame.io inventory: a plain list of every folder and file in Frame.io.
--
-- WHY: Claude and the Hub could only see Frame.io one folder at a time, so
-- nobody could answer "how much footage do we have, and how much of it is the
-- same file twice?". These two tables are the answer: one row per folder, one
-- row per file. No video is copied here, only names, sizes, lengths and links.
--
-- Filled by GET /api/cron/frameio-inventory (the "crawler"). It walks one
-- folder at a time and can stop and pick up where it left off:
--   frameio_inventory_folders  = the to-do list AND the progress log
--   frameio_inventory_files    = the result
--
-- This is step 1 of the footage catalog. Nothing here describes what a clip
-- SHOWS yet. It only says what exists and where.
--
-- Additive only: no existing table is touched.
-- ============================================================

create table if not exists public.frameio_inventory_folders (
  folder_id           text primary key,            -- Frame.io folder id
  project_id          text not null,
  project_name        text,
  parent_id           text,                        -- null for a project's root folder
  name                text,
  path                text not null,               -- "Project / Folder / Subfolder"
  depth               integer not null default 0,  -- 0 = project root
  status              text not null default 'pending'
                        check (status in ('pending', 'done', 'error')),
  next_cursor         text,                        -- where to resume inside a big folder
  file_count          integer not null default 0,  -- files directly in this folder
  attempts            integer not null default 0,
  error               text,
  frameio_created_at  timestamptz,
  frameio_updated_at  timestamptz,
  first_seen_at       timestamptz not null default now(),
  crawled_at          timestamptz
);

comment on table public.frameio_inventory_folders is
  'Every Frame.io folder the inventory crawler knows about. status=pending means "not walked yet". Written by /api/cron/frameio-inventory.';

create index if not exists frameio_inventory_folders_todo_idx
  on public.frameio_inventory_folders (depth, first_seen_at) where status = 'pending';
create index if not exists frameio_inventory_folders_project_idx
  on public.frameio_inventory_folders (project_id);

create table if not exists public.frameio_inventory_files (
  file_id             text primary key,            -- Frame.io file id
  project_id          text not null,
  project_name        text,
  folder_id           text,                        -- the folder it sits in
  folder_path         text,
  name                text not null,
  version_stack_id    text,                        -- set when this is the newest file of a version stack
  file_size           bigint,                      -- bytes
  media_type          text,                        -- e.g. video/mp4, image/jpeg
  status              text,                        -- Frame.io: created | uploaded | transcoded
  duration_seconds    numeric,                     -- null for photos and for files Frame.io has not measured
  frame_rate          numeric,
  metadata            jsonb,                       -- Frame.io's own metadata, kept verbatim
  view_url            text,
  frameio_created_at  timestamptz,
  frameio_updated_at  timestamptz,
  first_seen_at       timestamptz not null default now(),
  last_seen_at        timestamptz not null default now()
);

comment on table public.frameio_inventory_files is
  'One row per file in Frame.io (name, size, length, folder, link). No video is stored. Written by /api/cron/frameio-inventory.';

create index if not exists frameio_inventory_files_project_idx
  on public.frameio_inventory_files (project_id);
create index if not exists frameio_inventory_files_folder_idx
  on public.frameio_inventory_files (folder_id);
create index if not exists frameio_inventory_files_size_idx
  on public.frameio_inventory_files (file_size);
create index if not exists frameio_inventory_files_name_idx
  on public.frameio_inventory_files (lower(name));

-- Staff-only, same rule as frameio_webhook_events. The crawler uses the
-- service role, which bypasses RLS.
alter table public.frameio_inventory_folders enable row level security;
alter table public.frameio_inventory_files enable row level security;

drop policy if exists frameio_inventory_folders_staff_all on public.frameio_inventory_folders;
create policy frameio_inventory_folders_staff_all on public.frameio_inventory_folders
  for all to authenticated
  using (public.is_postgame_staff())
  with check (public.is_postgame_staff());

drop policy if exists frameio_inventory_files_staff_all on public.frameio_inventory_files;
create policy frameio_inventory_files_staff_all on public.frameio_inventory_files
  for all to authenticated
  using (public.is_postgame_staff())
  with check (public.is_postgame_staff());

-- ------------------------------------------------------------
-- Exact copies: files that are the same size to the byte and the same type.
-- For a multi-megabyte video two different recordings landing on the identical
-- byte count is vanishingly unlikely, so this is a safe first pass. It does NOT
-- catch a proxy or re-export of the same footage (different size) — that needs
-- the frame fingerprints, which come later.
-- Files under 1 MB are left out: tiny files collide by chance.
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
group by file_size, media_type
having count(*) > 1;

comment on view public.frameio_inventory_exact_copies is
  'Groups of Frame.io files with the identical byte size and type: almost certainly the same file uploaded more than once.';

-- Per-project totals, for "how much footage is there".
create or replace view public.frameio_inventory_project_totals
with (security_invoker = true) as
select
  project_id,
  max(project_name)                                              as project_name,
  count(*)                                                       as files,
  count(*) filter (where media_type like 'video/%')              as videos,
  count(*) filter (where media_type like 'image/%')              as images,
  coalesce(sum(file_size), 0)                                    as total_bytes,
  round(coalesce(sum(duration_seconds) filter (where media_type like 'video/%'), 0) / 3600.0, 2) as video_hours,
  count(*) filter (where media_type like 'video/%' and duration_seconds is null) as videos_missing_length
from public.frameio_inventory_files
group by project_id;

comment on view public.frameio_inventory_project_totals is
  'Files, videos, bytes and hours of video per Frame.io project, from frameio_inventory_files.';
