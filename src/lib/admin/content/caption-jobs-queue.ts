// ============================================================
// Captions tool — the one-at-a-time queue (server only).
//
// startNextCaptionJob() hands the oldest queued job to the FFmpeg worker,
// unless the worker is already busy with one. It's called when jobs are added
// and when the worker reports a job finished, so a pasted folder works through
// its videos one after another. A job stuck "pending" for over 15 minutes (the
// worker crashed or restarted) no longer blocks the line.
// ============================================================

import { createServiceSupabase } from "@/lib/supabase";

const STUCK_AFTER_MS = 15 * 60 * 1000;

export async function startNextCaptionJob(origin: string): Promise<void> {
  const workerUrl = process.env.FFMPEG_WORKER_URL;
  const workerSecret = process.env.FFMPEG_WORKER_SECRET;
  if (!workerUrl || !workerSecret) return;
  const supabase = createServiceSupabase();

  const since = new Date(Date.now() - STUCK_AFTER_MS).toISOString();
  const { count: busy } = await supabase
    .from("caption_jobs")
    .select("id", { count: "exact", head: true })
    .eq("status", "pending")
    .gte("updated_at", since);
  if (busy) return;

  const { data: next } = await supabase
    .from("caption_jobs")
    .select("id, drive_file_id")
    .eq("status", "queued")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!next) return;

  // Claim it: only succeeds if nobody else claimed it first.
  const { data: claimed } = await supabase
    .from("caption_jobs")
    .update({ status: "pending", updated_at: new Date().toISOString() })
    .eq("id", next.id)
    .eq("status", "queued")
    .select("id")
    .maybeSingle();
  if (!claimed) return;

  // Fire-and-forget: the worker holds the request open while it works and calls back.
  fetch(`${workerUrl}/captions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ffmpeg-secret": workerSecret },
    body: JSON.stringify({ driveFileId: next.drive_file_id, jobId: next.id,
                           callbackUrl: `${origin}/api/caption-jobs/callback` }),
  }).catch((e) => console.error("[caption-jobs] worker fire failed:", e?.message));
  // Give the request a moment to leave before the serverless function freezes.
  await new Promise((r) => setTimeout(r, 300));
}
