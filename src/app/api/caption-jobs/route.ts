// src/app/api/caption-jobs/route.ts
// ─────────────────────────────────────────────────────────────
// Captions tool (Admin › Content › Captions).
//
// GET  /api/caption-jobs          → the 50 most recent runs (the page polls this)
// POST /api/caption-jobs { link } → queue captions for:
//        - a video link: that one video
//        - a folder link (e.g. an athlete's "No Captions" folder): every video in
//          it, skipping any already done or already in line
//      then starts the next job (jobs run one at a time — caption-jobs-queue.ts).
//      The worker reports back to /api/caption-jobs/callback.
//
// Not to be confused with /api/captions, which writes Instagram post text.
// ─────────────────────────────────────────────────────────────

import { NextRequest, NextResponse } from "next/server";
import { google } from "googleapis";
import { getAdminActor } from "@/lib/admin/auth";
import { createServiceSupabase } from "@/lib/supabase";
import { getGoogleAuth } from "@/lib/google-auth";
import { CAPTION_JOB_COLUMNS, parseDriveLink } from "@/lib/admin/content/caption-jobs";
import { startNextCaptionJob } from "@/lib/admin/content/caption-jobs-queue";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const FOLDER = "application/vnd.google-apps.folder";

export async function GET(request: NextRequest) {
  const actor = await getAdminActor("staff");
  if (!actor) return NextResponse.json({ error: "Not authorized" }, { status: 401 });
  // The page polls this while anything is in line: clear stuck jobs and keep the line moving.
  await startNextCaptionJob(request.nextUrl.origin);
  const { data, error } = await createServiceSupabase()
    .from("caption_jobs")
    .select(CAPTION_JOB_COLUMNS)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ jobs: data ?? [] });
}

export async function POST(request: NextRequest) {
  const actor = await getAdminActor("staff");
  if (!actor) return NextResponse.json({ error: "Not authorized" }, { status: 401 });

  const { link } = await request.json().catch(() => ({ link: "" }));
  const parsed = parseDriveLink(link);
  if (!parsed) {
    return NextResponse.json(
      { error: "That doesn't look like a Google Drive link. Paste the link to a video, or to a folder of videos." },
      { status: 400 },
    );
  }
  if (!process.env.FFMPEG_WORKER_URL || !process.env.FFMPEG_WORKER_SECRET) {
    return NextResponse.json({ error: "The video worker isn't configured." }, { status: 500 });
  }

  // Work out which videos this link means.
  const drive = google.drive({ version: "v3", auth: getGoogleAuth() });
  let videos: { id: string; name: string }[] = [];
  try {
    const f = await drive.files.get({ fileId: parsed.id, supportsAllDrives: true, fields: "id, name, mimeType" });
    if (f.data.mimeType === FOLDER) {
      const list = await drive.files.list({
        q: `'${parsed.id}' in parents and mimeType contains 'video/' and trashed=false`,
        supportsAllDrives: true, includeItemsFromAllDrives: true, corpora: "allDrives",
        fields: "files(id, name)", orderBy: "name", pageSize: 200,
      });
      videos = (list.data.files || []).map((v) => ({ id: v.id!, name: v.name || "Untitled video" }));
      if (!videos.length) {
        return NextResponse.json({ error: `There are no videos in "${f.data.name}".` }, { status: 400 });
      }
    } else if (String(f.data.mimeType || "").startsWith("video/")) {
      videos = [{ id: f.data.id!, name: f.data.name || "Untitled video" }];
    } else {
      return NextResponse.json({ error: `"${f.data.name}" isn't a video or a folder.` }, { status: 400 });
    }
  } catch {
    return NextResponse.json(
      { error: "Couldn't open that link. Check it, and that it's in the Postgame shared drive." },
      { status: 400 },
    );
  }

  // Never queue a video twice. A single video link can redo a finished video
  // (re-running replaces its captioned copy); a folder link skips finished ones.
  const supabase = createServiceSupabase();
  const { data: existing } = await supabase
    .from("caption_jobs")
    .select("drive_file_id, status")
    .in("drive_file_id", videos.map((v) => v.id))
    .in("status", ["queued", "pending", "done"]);
  const skipStatuses = parsed.kind === "folder" ? ["queued", "pending", "done"] : ["queued", "pending"];
  const skip = new Set((existing || []).filter((r) => skipStatuses.includes(r.status)).map((r) => r.drive_file_id));
  const toAdd = videos.filter((v) => !skip.has(v.id));
  if (!toAdd.length) {
    return NextResponse.json(
      { error: parsed.kind === "folder"
          ? "Every video in that folder is already captioned or in line."
          : `"${videos[0].name}" is already being captioned.` },
      { status: 400 },
    );
  }

  const { data: jobs, error } = await supabase
    .from("caption_jobs")
    .insert(toAdd.map((v) => ({ drive_file_id: v.id, source_name: v.name, status: "queued",
                                created_by: actor.id, created_by_email: actor.email })))
    .select(CAPTION_JOB_COLUMNS);
  if (error || !jobs) {
    return NextResponse.json({ error: "Couldn't start: " + (error?.message || "unknown") }, { status: 500 });
  }

  await startNextCaptionJob(request.nextUrl.origin);
  return NextResponse.json({ jobs, skipped: videos.length - toAdd.length });
}
