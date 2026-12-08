// src/app/api/recap/review-block-test/route.ts
// ─────────────────────────────────────────────────────────────
// TEMPORARY smoke test for the recap review-block booker. Remove before merge.
//
// GET /api/recap/review-block-test         → explains, does nothing
// GET /api/recap/review-block-test?run=1   → books (or finds) the review block
//                                            for POSTGAME (TEST) and DMs Peyton
//
// Refuses to run on the production deployment. Preview deployments sit
// behind Vercel's login, so only the team can open it.
// ─────────────────────────────────────────────────────────────
import { NextResponse } from "next/server";
import { bookRecapReview } from "@/lib/recap-review-block";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request) {
  if (process.env.VERCEL_ENV === "production") {
    return NextResponse.json({ error: "Test route is disabled in production." }, { status: 404 });
  }
  const run = new URL(req.url).searchParams.get("run") === "1";
  if (!run) {
    return NextResponse.json({
      ok: true,
      message: "Add ?run=1 to book a test 'Review recap: POSTGAME (TEST)' block and DM Peyton.",
    });
  }
  const outcome = await bookRecapReview({
    key: "test:postgame-test",
    name: "POSTGAME (TEST)",
    source: "Preview smoke test (review-block-test route)",
  });
  return NextResponse.json({ ok: outcome.status !== "failed", outcome });
}
