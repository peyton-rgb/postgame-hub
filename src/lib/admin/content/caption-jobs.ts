// ============================================================
// Captions tool (Admin › Content › Captions) — shared bits.
// Rows live in public.caption_jobs (migration 099).
//
// Status flow: queued → pending (the worker is adding captions) → done | failed.
// Jobs run one at a time: a new job, or the worker finishing one, starts the
// next queued job (see caption-jobs-queue.ts). One worker at a time keeps the
// FFmpeg machine from running out of memory when a whole folder is pasted.
// ============================================================

export type CaptionJobStatus = "queued" | "pending" | "done" | "failed";

export type CaptionJob = {
  id: string;
  source_name: string | null;
  status: CaptionJobStatus;
  result_link: string | null;
  result_name: string | null;
  error: string | null;
  created_by_email: string | null;
  created_at: string;
  /** The worker's line checks. On a "done" job, problems = lines saved but flagged. */
  checks: { problems?: { line: string; problem: string }[] } | null;
};

export const CAPTION_JOB_COLUMNS =
  "id, source_name, status, result_link, result_name, error, created_by_email, created_at, checks";

export type DriveLink = { kind: "file" | "folder"; id: string };

/**
 * Read a Drive link. Handles every form people copy:
 *   file:   …/file/d/<id>/view, …/file/u/1/d/<id>/view, open?id=<id>, uc?id=<id>
 *   folder: …/drive/folders/<id>, …/drive/u/1/folders/<id>
 *   a bare id (treated as a file; the server checks which it is)
 */
export function parseDriveLink(input: string): DriveLink | null {
  const s = String(input || "").trim();
  const ID = "([A-Za-z0-9_-]{10,})";
  let m = s.match(new RegExp(`/folders/${ID}`));
  if (m) return { kind: "folder", id: m[1] };
  m = s.match(new RegExp(`/d/${ID}`)) || s.match(new RegExp(`[?&]id=${ID}`));
  if (m) return { kind: "file", id: m[1] };
  m = s.match(new RegExp(`^${ID}$`));
  if (m && m[1].length >= 20) return { kind: "file", id: m[1] };
  return null;
}

/** @deprecated kept for older callers; use parseDriveLink. */
export function parseDriveFileId(input: string): string | null {
  const l = parseDriveLink(input);
  return l && l.kind === "file" ? l.id : null;
}

/**
 * Turn a failed job's raw error (often FFmpeg output) into one sentence Jake
 * can act on. Messages the worker already writes in plain English pass through.
 */
export function friendlyCaptionError(raw: string | null): string {
  const s = String(raw || "");
  if (/caption lines failed the check|isn't a video|stopped before finishing|couldn't find the folder/i.test(s)) return s;
  if (/vertical 9:16/i.test(s)) return "This video isn't vertical (9:16). Captions only work on vertical videos.";
  if (/no speech/i.test(s)) return "No speech was found in this video, so there was nothing to caption.";
  if (/out of memory|exited null|stopped \(SIG/i.test(s))
    return "This video was too heavy for the caption machine. Paste the link again to retry — if it fails twice, send Peyton the link.";
  if (/transcription failed/i.test(s)) return "Listening to the audio failed. Paste the link again to retry.";
  return "Something went wrong adding captions. Paste the link again to retry — if it fails twice, send Peyton the link.";
}
