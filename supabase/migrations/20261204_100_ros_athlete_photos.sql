-- Talent headshots on run of show pages, so crew can spot the talent on site.
-- Same order as the names in ros_shoots.athlete (split on "/").
alter table public.ros_shoots add column if not exists athlete_photos jsonb not null default '[]'::jsonb;
comment on column public.ros_shoots.athlete_photos is 'Talent headshot URLs, same order as names in athlete (split on /). Shown large on the run of show page.';
