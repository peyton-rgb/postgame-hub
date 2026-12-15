// src/app/api/caption-jobs/[id]/route.ts
// ─────────────────────────────────────────────────────────────
// Captions tool — fixing one video after it renders (Fix captions screen).
//
// PATCH /api/caption-jobs/<id>  { lines?: [{ text, bottomY }], note?: string }
//   lines: one entry per saved line, in order. `text` is the retyped words (empty
//   removes the line); `bottomY` is where the bottom of the letters sits on the
//   1080x1920 canvas, kept inside the safe zone here and again on the worker.
//   If any line changed, the SAME row goes back in line ("queued") and the worker
//   re-renders from the saved lines, replacing the captioned copy in Drive.
//   A note on its own is just saved.
// ─────────────────────────────────────────────────────────────

import { NextRequest, NextResponse } from "next/server";
import { getAdminActor } from "@/lib/admin/auth";
import { createServiceSupabase } from "@/lib/supabase";
import { clampCaptionY, usableCaptionLines } from "@/lib/admin/content/caption-jobs";
import { startNextCaptionJob } from "@/lib/admin/content/caption-jobs-queue";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tidy = (t: unknown) => String(t ?? "").replace(/\s+/g, " ").trim().toUpperCase().slice(0, 200);

export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const actor = await getAdminActor("staff");
  if (!actor) return NextResponse.json({ error: "Not authorized" }, { status: 401 });
  if (!UUID.test(params.id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const body = await request.json().catch(() => ({}));
  const supabase = createServiceSupabase();
  const { data: job } = await supabase
    .from("caption_jobs")
    .select("id, status, lines, note")
    .eq("id", params.id)
    .maybeSingle();
  if (!job) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const note = typeof body.note === "string" ? body.note.trim().slice(0, 2000) || null : job.note;
  const now = new Date().toISOString();
  const saved = usableCaptionLines(job.lines);
  const edits = Array.isArray(body.lines) ? body.lines : null;

  let lines = saved;
  let changed = false;
  if (edits) {
    if (!saved) {
      return NextResponse.json({ error: "This video was captioned before fixes existed. Re-run it once first." }, { status: 409 });
    }
    if (edits.length !== saved.length) {
      return NextResponse.json({ error: "These captions changed since you opened them. Reload the page and try again." }, { status: 409 });
    }
    lines = saved.map((l, i) => {
      const text = tidy(edits[i]?.text ?? l.text);
      const bottomY = clampCaptionY(edits[i]?.bottomY ?? l.bottomY);
      if (text !== tidy(l.text) || bottomY !== l.bottomY) changed = true;
      return { ...l, text, bottomY };
    });
    if (changed && !lines.some((l) => l.text)) {
      return NextResponse.json({ error: "Every line is empty. Leave at least one caption line." }, { status: 400 });
    }
  }

  if (!changed) {
    const { error } = await supabase.from("caption_jobs").update({ note }).eq("id", job.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, rerender: false });
  }

  if (job.status !== "done" && job.status !== "failed") {
    return NextResponse.json({ error: "This video is still being captioned. Try again when it's done." }, { status: 409 });
  }

  // Back in line. Only claim it if nothing else moved it meanwhile.
  const { data: queued, error } = await supabase
    .from("caption_jobs")
    .update({ lines, note, status: "queued", error: null, fixed_at: now, fixed_by_email: actor.email, updated_at: now })
    .eq("id", job.id)
    .eq("status", job.status)
    .select("id")
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!queued) return NextResponse.json({ error: "This video just changed. Reload the page and try again." }, { status: 409 });

  await startNextCaptionJob(request.nextUrl.origin);
  return NextResponse.json({ ok: true, rerender: true });
}
