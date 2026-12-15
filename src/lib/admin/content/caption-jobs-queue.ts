// ============================================================
// Captions tool — the one-at-a-time queue (server only).
//
// startNextCaptionJob() hands the oldest queued job to the FFmpeg worker,
// unless the worker is already busy with one. It's called when jobs are added
// and when the worker reports a job finished, so a pasted folder works through
// its videos one after another. A job stuck "pending" for over 30 minutes (the
// worker crashed or was stopped) is marked failed so it stops spinning, and no
// longer blocks the line.
// ============================================================

import { createServiceSupabase } from "@/lib/supabase";
import { usableCaptionLines } from "@/lib/admin/content/caption-jobs";

const STUCK_AFTER_MS = 30 * 60 * 1000;   // a big 4K file can take 10+ minutes

/** Mark jobs that have been "Adding captions…" too long as failed, so they stop spinning. */
export async function failStuckCaptionJobs(): Promise<number> {
  const before = new Date(Date.now() - STUCK_AFTER_MS).toISOString();
  const { data } = await createServiceSupabase()
    .from("caption_jobs")
    .update({ status: "failed", updated_at: new Date().toISOString(),
              error: "The video worker stopped before finishing. Paste the link again to retry." })
    .eq("status", "pending")
    .lt("updated_at", before)
    .select("id");
  return (data || []).length;
}

export async function startNextCaptionJob(origin: string): Promise<void> {
  const workerUrl = process.env.FFMPEG_WORKER_URL;
  const workerSecret = process.env.FFMPEG_WORKER_SECRET;
  if (!workerUrl || !workerSecret) return;
  const supabase = createServiceSupabase();
  await failStuckCaptionJobs();

  const since = new Date(Date.now() - STUCK_AFTER_MS).toISOString();
  const { count: busy } = await supabase
    .from("caption_jobs")
    .select("id", { count: "exact", head: true })
    .eq("status", "pending")
    .gte("updated_at", since);
  if (busy) return;

  const { data: next } = await supabase
    .from("caption_jobs")
    .select("id, drive_file_id, lines")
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
    // A row re-queued from the Fix captions screen already has its lines: send
    // them so the worker re-renders from those and doesn't transcribe again.
    body: JSON.stringify({ driveFileId: next.drive_file_id, jobId: next.id,
                           callbackUrl: `${origin}/api/caption-jobs/callback`,
                           ...(usableCaptionLines(next.lines) ? { lines: next.lines } : {}) }),
  }).catch((e) => console.error("[caption-jobs] worker fire failed:", e?.message));
  // Give the request a moment to leave before the serverless function freezes.
  await new Promise((r) => setTimeout(r, 300));
}
