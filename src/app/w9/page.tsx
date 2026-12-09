// src/app/w9/page.tsx
// ─────────────────────────────────────────────────────────────
// The original W-9 link. Videographers were sent postgame-hub.vercel.app/w9
// before the page split into /w9/videographers and /w9/athletes, so this
// forwards to the videographer page rather than breaking those links.
// ─────────────────────────────────────────────────────────────

import { redirect } from "next/navigation";

export default function W9Redirect() {
  redirect("/w9/videographers");
}
