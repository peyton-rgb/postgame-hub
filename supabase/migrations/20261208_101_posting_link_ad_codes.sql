-- 101 · Athlete ad codes on posting links
--
-- Athletes paste their Instagram partnership ad code and TikTok Spark code on
-- /deliver/[token], right after the link to that platform's post. The code
-- belongs to that one post on that one platform, so it lives on the link row.
--
-- Additive only: two nullable columns, no backfill, nothing renamed or dropped.
-- Rows written before this migration simply have no code yet.

alter table public.posting_package_links
  add column if not exists ad_code text,
  add column if not exists ad_code_submitted_at timestamptz;

comment on column public.posting_package_links.ad_code is
  'Instagram partnership ad code or TikTok Spark code the athlete pasted for this post. Never overwritten by the athlete.';
comment on column public.posting_package_links.ad_code_submitted_at is
  'When the athlete saved ad_code.';
