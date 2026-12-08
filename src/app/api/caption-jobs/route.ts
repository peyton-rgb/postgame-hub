// src/app/api/caption-jobs/route.ts
// ─────────────────────────────────────────────────────────────
// Captions tool (Admin › Content › Captions).
//
// GET  /api/caption-jobs          → the 50 most recent runs (the page polls this)
// POST /api/caption-jobs { link } → queue captions for:
//        - a video link: that one video
//        - a folder link (an athlete's folder or its "No Captions" folder): every
//          video in it or in folders inside it (3 levels), skipping "Captions"
//          folders, captioned copies, and videos already done or in line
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

/** A link we turned away. Logged so a "it didn't work" can be traced to the
 *  exact link and reason without asking (shows in Vercel's runtime logs). */
function refuse(email: string | null | undefined, link: unknown, error: string, status = 400) {
  console.error(`[caption-jobs refused] ${email ?? "?"} | ${error} | link=${String(link ?? "").slice(0, 300)}`);
  return NextResponse.json({ error }, { status });
}

/** Every video in a folder and in the folders inside it, up to 3 levels down.
 *  Skips the tool's own "Captions" output folders and captioned copies. */
async function videosInFolder(drive: ReturnType<typeof google.drive>, folderId: string) {
  const videos: { id: string; name: string }[] = [];
  let level = [folderId];
  for (let depth = 0; depth < 3 && level.length; depth++) {
    const next: string[] = [];
    for (const parent of level) {
      let pageToken: string | undefined;
      do {
        const list = await drive.files.list({
          q: `'${parent}' in parents and trashed=false and (mimeType contains 'video/' or mimeType = '${FOLDER}')`,
          supportsAllDrives: true, includeItemsFromAllDrives: true, corpora: "allDrives",
          fields: "nextPageToken, files(id, name, mimeType)", orderBy: "name", pageSize: 200, pageToken,
        });
        for (const f of list.data.files || []) {
          const name = f.name || "";
          if (f.mimeType === FOLDER) {
            if (!/^captions?$/i.test(name.trim())) next.push(f.id!);
          } else if (!/- captioned/i.test(name)) {
            videos.push({ id: f.id!, name: name || "Untitled video" });
          }
        }
        pageToken = list.data.nextPageToken || undefined;
      } while (pageToken && videos.length < 200);
    }
    level = next;
  }
  return videos;
}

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
    return refuse(actor.email, link,
      "That doesn't look like a Google Drive link. Paste the link to a video, or to a folder of videos.");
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
      videos = await videosInFolder(drive, parsed.id);
      if (!videos.length) {
        return refuse(actor.email, link, `There are no videos in "${f.data.name}" or the folders inside it.`);
      }
    } else if (String(f.data.mimeType || "").startsWith("video/")) {
      videos = [{ id: f.data.id!, name: f.data.name || "Untitled video" }];
    } else {
      return refuse(actor.email, link, `"${f.data.name}" isn't a video or a folder.`);
    }
  } catch (err) {
    console.error(`[caption-jobs refused] detail: ${(err as Error)?.message ?? err}`);
    return refuse(actor.email, link,
      "Couldn't open that link. Check that the video is in the Postgame shared drive, then try again.");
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
    return refuse(actor.email, link, parsed.kind === "folder"
      ? "Every video in that folder is already captioned or in line."
      : `"${videos[0].name}" is already being captioned.`);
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
