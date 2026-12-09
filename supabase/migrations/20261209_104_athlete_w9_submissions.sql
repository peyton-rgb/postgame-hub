-- Athlete W-9 submissions, captured by the public /w9/athletes page.
--
-- The athlete twin of videographer_w9_submissions (migration
-- 20260819185730 create_videographer_w9_submissions): same columns, same
-- rules, kept in its own table so athlete and videographer tax paperwork never
-- mix — the PDFs already live in separate Drive folders, and the sheet logs them
-- on separate tabs.
--
-- Everything here is UNVERIFIED input until a human links a row to the
-- athlete's app account via `profile_id` in admin review. That is the same
-- "human gate before lock" rule the videographer table follows. `profiles` is
-- the account table that already carries w9_status / w9_year for the athlete
-- app's Payment settings, so a matched row there is what will eventually flip
-- that status to on_file.
--
-- The PDF itself lives in Google Drive (W9 / Athlete W-9s / <year> Athlete W-9s).
-- This table stores the POINTER, never the file bytes.

create table public.athlete_w9_submissions (
  id                uuid primary key default gen_random_uuid(),
  created_at        timestamptz not null default now(),

  tax_year          integer     not null,

  -- payee identity
  business_name     text,                    -- NULL when the W-9 is personal
  first_name        text        not null,
  last_name         text        not null,
  email             text        not null,
  phone             text        not null,    -- digits only

  -- mailing address (where the 1099 goes)
  address_line1     text        not null,
  address_line2     text,                    -- apt/suite, optional
  city              text        not null,
  state             text        not null,    -- 2-letter, uppercase
  postal_code       text        not null,

  -- attestation
  ack_accurate_at   timestamptz not null,

  -- the document
  drive_file_id     text        not null,
  drive_view_url    text,
  file_name         text        not null,    -- as written to Drive
  file_size_bytes   integer,

  -- human matching, done later in admin
  profile_id        uuid references public.profiles(id),
  matched_at        timestamptz,
  matched_by        text,

  status            text        not null default 'received'
                    check (status in ('received','matched','rejected'))
);

create index on public.athlete_w9_submissions (tax_year, created_at desc);
create index on public.athlete_w9_submissions (profile_id);
create index on public.athlete_w9_submissions (lower(email));

alter table public.athlete_w9_submissions enable row level security;
-- No policies. Nothing reads this with the anon key. The route uses the
-- service-role key, which bypasses RLS. Deliberate: a public form must never
-- expose a way to read other people's tax data back out.
