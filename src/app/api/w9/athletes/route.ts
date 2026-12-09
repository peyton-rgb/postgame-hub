// src/app/api/w9/athletes/route.ts
// ─────────────────────────────────────────────────────────────
// PUBLIC athlete W-9 submission — NO session, NO token.
//
//   POST /api/w9/athletes   multipart/form-data, single request, no chunking.
//
// Same checks as the videographer route (src/lib/w9-intake.ts); ATHLETE_W9
// sends the PDF to "W9 / Athlete W-9s / <year> Athlete W-9s", the row to
// athlete_w9_submissions, and the log line to the "Athletes <year>" tab.
// ─────────────────────────────────────────────────────────────

import type { NextRequest } from "next/server";
import { handleW9Submission, ATHLETE_W9 } from "@/lib/w9-intake";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function POST(request: NextRequest) {
  return handleW9Submission(request, ATHLETE_W9);
}
