// src/app/api/caption-jobs/route.ts
// ─────────────────────────────────────────────────────────────
// Captions tool (Admin › Content › Captions).
//
// GET  /api/caption-jobs          → the 25 most recent runs (the page polls this)
// POST /api/caption-jobs { link } → start one: checks the Drive link opens and is
//      a video, writes a `pending` caption_jobs row, and fires the FFmpeg worker's
//      /captions job FIRE-AND-FORGET (same pattern as /api/drive/render-videos).
//      The worker reports back to /api/caption-jobs/callback.
//
// Not to be confused with /api/captions, which writes Instagram post text.
// ─────────────────────────────────────────────────────────────

import { NextRequest, NextResponse } from "next/server";
import { google } from "googleapis";
import { getAdminActor } from "@/lib/admin/auth";
import { createServiceSupabase } from "@/lib/supabase";
import { getGoogleAuth } from "@/lib/google-auth";
import { CAPTION_JOB_COLUMNS, parseDriveFileId } from "@/lib/admin/content/caption-jobs";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET() {
  const actor = await getAdminActor("staff");
  if (!actor) return NextResponse.json({ error: "Not authorized" }, { status: 401 });
  const { data, error } = await createServiceSupabase()
    .from("caption_jobs")
    .select(CAPTION_JOB_COLUMNS)
    .order("created_at", { ascending: false })
    .limit(25);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ jobs: data ?? [] });
}

export async function POST(request: NextRequest) {
  const actor = await getAdminActor("staff");
  if (!actor) return NextResponse.json({ error: "Not authorized" }, { status: 401 });

  const { link } = await request.json().catch(() => ({ link: "" }));
  const fileId = parseDriveFileId(link);
  if (!fileId) {
    return NextResponse.json({ error: "That doesn't look like a Drive file link." }, { status: 400 });
  }

  const workerUrl = process.env.FFMPEG_WORKER_URL;
  const workerSecret = process.env.FFMPEG_WORKER_SECRET;
  if (!workerUrl || !workerSecret) {
    return NextResponse.json({ error: "The video worker isn't configured." }, { status: 500 });
  }

  // Make sure we can open it before queueing anything.
  let name: string;
  try {
    const drive = google.drive({ version: "v3", auth: getGoogleAuth() });
    const f = await drive.files.get({ fileId, supportsAllDrives: true, fields: "name, mimeType" });
    if (!String(f.data.mimeType || "").startsWith("video/")) {
      return NextResponse.json({ error: `"${f.data.name}" isn't a video.` }, { status: 400 });
    }
    name = f.data.name || "Untitled video";
  } catch {
    return NextResponse.json(
      { error: "Couldn't open that file. Check the link, and that it's in the Postgame shared drive." },
      { status: 400 },
    );
  }

  const supabase = createServiceSupabase();
  const { data: job, error } = await supabase
    .from("caption_jobs")
    .insert({ drive_file_id: fileId, source_name: name, status: "pending",
              created_by: actor.id, created_by_email: actor.email })
    .select(CAPTION_JOB_COLUMNS)
    .single();
  if (error || !job) {
    return NextResponse.json({ error: "Couldn't start the job: " + (error?.message || "unknown") }, { status: 500 });
  }

  // Fire-and-forget: the worker holds the request open while it works and calls back.
  fetch(`${workerUrl}/captions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-ffmpeg-secret": workerSecret },
    body: JSON.stringify({ driveFileId: fileId, jobId: job.id,
                           callbackUrl: `${request.nextUrl.origin}/api/caption-jobs/callback` }),
  }).catch((e) => console.error("[caption-jobs] worker fire failed:", e?.message));

  return NextResponse.json({ job });
}
