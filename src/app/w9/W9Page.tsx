// src/app/w9/W9Page.tsx
// ─────────────────────────────────────────────────────────────
// Server half of the public W-9 pages (/w9/videographers, /w9/athletes).
// No login, no token — the URL is the whole entry.
//
// Design: the approved dark direction, signed off 19 Aug 2026 — a visual
// clone of the athlete submit page at /submit/[token] with W-9 content in
// place of media upload. Both audiences get the identical page; only the
// heading ("2026 Athlete W-9") and where the upload goes differ.
//
// This file resolves Postgame's marks out of the `brands` table and works out
// the tax year, then hands both to the form. The marks are never typed as
// literal URLs — they live on the brand row so a rebrand is one database edit.
// ─────────────────────────────────────────────────────────────

import { createServiceSupabase } from "@/lib/supabase";
import { currentTaxYear } from "@/lib/w9-tax-year";
import W9Form, { type W9Audience } from "./W9Form";

// Postgame's own brand row. The variant names describe the INK, not the
// background they belong on, which is the trap every time:
//   logo_primary_url = white wordmark + orange plus  → the dark pages
//   logo_dark_url    = black wordmark + orange plus  → the light done screen
const POSTGAME_BRAND_ID = "7a0e28e9-d62f-427d-a207-cd22596fcf50";

export default async function W9Page({ audience }: { audience: W9Audience }) {
  const supabase = createServiceSupabase();

  const { data, error } = await supabase
    .from("brands")
    .select("logo_primary_url, logo_dark_url")
    .eq("id", POSTGAME_BRAND_ID)
    .single();

  // Destructured on purpose: a swallowed error here renders a page with no
  // mark at all, which looks like a broken deploy rather than a missing row.
  if (error) {
    console.error("[w9] couldn't load Postgame branding", error);
  }

  return (
    <W9Form
      audience={audience}
      taxYear={currentTaxYear()}
      logoPrimaryUrl={data?.logo_primary_url ?? null}
      logoDarkUrl={data?.logo_dark_url ?? null}
    />
  );
}
