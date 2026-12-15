// ============================================================
// Captions tool (Admin › Content › Captions) — shared bits.
// Rows live in public.caption_jobs (migration 099).
//
// Status flow: queued → pending (the worker is adding captions) → done | failed.
// Jobs run one at a time: a new job, or the worker finishing one, starts the
// next queued job (see caption-jobs-queue.ts). One worker at a time keeps the
// FFmpeg machine from running out of memory when a whole folder is pasted.
// ============================================================

// Fixing after a render ("Fix captions", migration 105): the worker's callback
// saves every line to caption_jobs.lines. The fix screen changes a line's words
// or position and re-queues the SAME row; the worker then re-renders from the
// saved lines (no transcription). Rows from before migration 105 have no lines.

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

/** One caption line as the worker saved it. Positions are in px on the
 *  1080x1920 caption canvas; bottomY is the bottom of the letters. */
export type CaptionLine = {
  text: string;
  start: number;
  end: number;
  bottomY: number;
  words: { start: number; end: number; text: string }[];
  still: string | null;    // caption-free frame while this line is on screen
  stillT: number | null;
};

/** A job opened on the fix screen. */
export type CaptionJobDetail = CaptionJob & {
  drive_file_id: string;
  lines: CaptionLine[] | null;
  note: string | null;
  fixed_at: string | null;
  fixed_by_email: string | null;
};

export const CAPTION_JOB_DETAIL_COLUMNS =
  CAPTION_JOB_COLUMNS + ", drive_file_id, lines, note, fixed_at, fixed_by_email";

/** Kirsten's Reels safe zone and where a line may sit. Keep in step with
 *  ffmpeg-worker/captions/glass-karaoke.js (POSITION) — the worker clamps and
 *  checks again, so a mismatch can't put a caption outside the zone. */
export const CAPTION_CANVAS = { w: 1080, h: 1920 };
export const CAPTION_SAFE_ZONE = { left: 120, top: 270, right: 959, stepY: 1142, rightBelowStep: 839, bottom: 1469 };
export const CAPTION_POSITION = {
  min: 324, standard: 1128, max: 1452,
  centerX: 540, maxWidth: 808,             // at or above the standard spot
  lowerCenterX: 480, lowerMaxWidth: 688,   // below it, beside the like/comment/share buttons
};

export function clampCaptionY(y: unknown): number {
  const n = Math.round(Number(y));
  if (!Number.isFinite(n)) return CAPTION_POSITION.standard;
  return Math.min(CAPTION_POSITION.max, Math.max(CAPTION_POSITION.min, n));
}

/** Lines only count if they're the full objects (an older worker sent plain text). */
export function usableCaptionLines(lines: unknown): CaptionLine[] | null {
  if (!Array.isArray(lines) || !lines.length) return null;
  const ok = lines.every((l) => l && typeof l === "object" && Array.isArray((l as CaptionLine).words) && (l as CaptionLine).words.length);
  return ok ? (lines as CaptionLine[]) : null;
}

/** "0:07" */
export function captionClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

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
