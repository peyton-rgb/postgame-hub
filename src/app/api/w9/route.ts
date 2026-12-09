// src/app/api/w9/route.ts
// ─────────────────────────────────────────────────────────────
// PUBLIC videographer W-9 submission — NO session, NO token.
//
//   POST /api/w9   multipart/form-data, single request, no chunking.
//
// Kept at its original address (rather than /api/w9/videographers) so a
// videographer page already open in someone's browser keeps working through a
// deploy. All the checks and the Drive → Supabase → sheet order live in
// src/lib/w9-intake.ts, shared with the athlete route; VIDEOGRAPHER_W9 says
// where a videographer's W-9 lands.
// ─────────────────────────────────────────────────────────────

import type { NextRequest } from "next/server";
import { handleW9Submission, VIDEOGRAPHER_W9 } from "@/lib/w9-intake";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function POST(request: NextRequest) {
  return handleW9Submission(request, VIDEOGRAPHER_W9);
}
