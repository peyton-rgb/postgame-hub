// src/app/api/caption-jobs/callback/route.ts
// ─────────────────────────────────────────────────────────────
// POST /api/caption-jobs/callback   (called by the FFmpeg worker, not the browser)
// Body: { jobId, ok: true, fileId, webViewLink, name, check, captionLines }
//     | { jobId, ok: false, error, check? }
// Flips the caption_jobs row to done / failed, then starts the next queued job.
// captionLines (each line's words, timing, position and still) are saved so the
// Fix captions screen can change a line later. A failed job keeps the lines it had.
// Auth: x-ffmpeg-secret.
// ─────────────────────────────────────────────────────────────

import { NextRequest, NextResponse } from "next/server";
import { createServiceSupabase } from "@/lib/supabase";
import { startNextCaptionJob } from "@/lib/admin/content/caption-jobs-queue";
import { usableCaptionLines } from "@/lib/admin/content/caption-jobs";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(request: NextRequest) {
  if (request.headers.get("x-ffmpeg-secret") !== process.env.FFMPEG_WORKER_SECRET) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const body = await request.json().catch(() => ({}));
  const { jobId, ok } = body;
  if (!jobId) return NextResponse.json({ error: "jobId required" }, { status: 400 });

  const update = ok
    ? { status: "done", result_file_id: body.fileId ?? null, result_link: body.webViewLink ?? null,
        result_name: body.name ?? null, checks: body.check ?? null, error: null,
        ...(usableCaptionLines(body.captionLines) ? { lines: body.captionLines } : {}) }
    : { status: "failed", error: String(body.error || "Something went wrong"), checks: body.check ?? null };

  const { error } = await createServiceSupabase()
    .from("caption_jobs")
    .update({ ...update, updated_at: new Date().toISOString() })
    .eq("id", jobId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  await startNextCaptionJob(request.nextUrl.origin);
  return NextResponse.json({ ok: true });
}
