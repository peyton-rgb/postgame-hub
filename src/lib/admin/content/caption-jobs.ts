// ============================================================
// Captions tool (Admin › Content › Captions) — shared bits.
// Rows live in public.caption_jobs (migration 099).
// ============================================================

export type CaptionJobStatus = "pending" | "done" | "failed";

export type CaptionJob = {
  id: string;
  source_name: string | null;
  status: CaptionJobStatus;
  result_link: string | null;
  result_name: string | null;
  error: string | null;
  created_by_email: string | null;
  created_at: string;
};

export const CAPTION_JOB_COLUMNS =
  "id, source_name, status, result_link, result_name, error, created_by_email, created_at";

/** Pull the file id out of any Drive link (…/file/d/<id>/…, ?id=<id>, open?id=) or a bare id. */
export function parseDriveFileId(input: string): string | null {
  const s = String(input || "").trim();
  const m =
    s.match(/\/file\/d\/([A-Za-z0-9_-]{10,})/) ||
    s.match(/[?&]id=([A-Za-z0-9_-]{10,})/) ||
    s.match(/^([A-Za-z0-9_-]{20,})$/);
  return m ? m[1] : null;
}
