// ============================================================
// GET /api/cron/footage-notes — writes down what each video shows.
//
// Step 2 of the footage catalog. Step 1 (/api/cron/frameio-inventory) lists
// every file in Frame.io. This reads Frame.io's contact sheet for a video (one
// image of 100 frames spread across the clip), asks Claude what happens in it,
// and saves the answer to footage_notes and footage_moments.
//
// It READS from Frame.io and WRITES only to footage_notes, footage_moments and
// footage_jobs. No video is downloaded. Nothing in Frame.io is changed.
//
// THIS COSTS MONEY (Claude API), so it is fenced three ways:
//   1. It only describes files that have a footage_notes row with status
//      'pending'. Merging this starts nothing; someone has to queue files.
//   2. footage_jobs row 'footage_notes' must exist with enabled = true.
//   3. It stops when the total already spent reaches settings.spend_cap_usd.
//      Missing row, disabled, or no cap all mean "do nothing" (fail closed).
//
// WHO CAN CALL IT
//   - Vercel's scheduler, with `Authorization: Bearer <CRON_SECRET>`
//   - a signed-in Hub staff member, in the browser
//
// MODES
//   (no params)   describe pending files until the time budget runs out
//   ?status=1     report progress and spend, do nothing
// ============================================================

import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import Anthropic from "@anthropic-ai/sdk";
import sharp from "sharp";
import { getHubStaff } from "@/lib/staff-auth";
import { createLiveServiceSupabase } from "@/lib/supabase-server";
import { FRAMEIO_API, getFrameioAccessToken } from "@/lib/frameio";
import { usageFrom } from "@/lib/agents/pricing";
import {
  layoutFrom,
  splitSheet,
  describeParts,
  partCaption,
  captionLine,
  SHEET_TOKENS,
  frameSpan,
  cleanNotes,
  searchText,
  fitSize,
  NOTES_SYSTEM,
  NOTES_TOOL,
  type SheetMeta,
} from "@/lib/footage-notes";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const JOB = "footage_notes";
const TIME_BUDGET_MS = 225_000; // stop well inside the 300 s limit
const AT_ONCE = 4; // videos described side by side
const DEFAULT_MODEL = "claude-haiku-5-5";
// Room for the answer. 1,800 was too little for fast-cut edits: all three in the
// pilot stopped mid-form. Only the words actually written are billed.
const MAX_ANSWER_TOKENS = 4000;

async function authorized(req: Request): Promise<boolean> {
  const secret = process.env.CRON_SECRET;
  if (secret && (req.headers.get("authorization") || "") === `Bearer ${secret}`) return true;
  if (!secret && process.env.NODE_ENV !== "production") return true;
  const staff = await getHubStaff();
  return staff.ok;
}

type JobRow = { enabled: boolean; settings: { spend_cap_usd?: number; model?: string } | null };
type Pending = { file_id: string; attempts: number };
type InventoryFile = {
  file_id: string;
  name: string;
  project_name: string | null;
  folder_path: string | null;
  duration_seconds: number | string | null;
};

/** A failure that should stop the whole run rather than be blamed on one file. */
class StopRun extends Error {}

async function spendAndCounts(supabase: SupabaseClient) {
  const { data } = await supabase.from("footage_notes_progress").select("*").maybeSingle();
  const p = (data ?? {}) as Record<string, number | string | null>;
  return {
    pending: Number(p.pending ?? 0),
    done: Number(p.done ?? 0),
    skipped: Number(p.skipped ?? 0),
    errors: Number(p.errors ?? 0),
    spent_usd: Number(p.spent_usd ?? 0),
  };
}

async function noteJob(supabase: SupabaseClient, error: string | null) {
  const now = new Date().toISOString();
  await supabase
    .from("footage_jobs")
    .update(error ? { last_run_at: now, last_error: error.slice(0, 500), last_error_at: now } : { last_run_at: now, last_ok_at: now })
    .eq("job", JOB);
}

async function describeOne(
  supabase: SupabaseClient,
  anthropic: Anthropic,
  model: string,
  accountId: string,
  token: string,
  row: Pending,
  file: InventoryFile | undefined
): Promise<{ status: "done" | "skipped" | "error"; cost: number }> {
  const fail = async (status: "skipped" | "error", message: string) => {
    await supabase
      .from("footage_notes")
      .update({ status, error: message.slice(0, 500), attempts: row.attempts + 1 })
      .eq("file_id", row.file_id);
    return { status, cost: 0 } as const;
  };

  if (!file) return fail("skipped", "not in the Frame.io inventory any more");

  // 1. Ask Frame.io for this video's contact sheet.
  const res = await fetch(`${FRAMEIO_API}/accounts/${accountId}/files/${row.file_id}?include=media_links.scrub_sheet`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (res.status === 401) throw new StopRun("Frame.io rejected the saved login (401)");
  if (res.status === 429) throw new StopRun("Frame.io rate limit");
  if (res.status === 404) return fail("skipped", "file no longer exists in Frame.io");
  if (!res.ok) return fail("error", `Frame.io ${res.status}`);
  const body = (await res.json().catch(() => ({}))) as {
    data?: { media_links?: { scrub_sheet?: { url?: string | null; download_url?: string | null; metadata?: SheetMeta } | null } };
  };
  const sheet = body.data?.media_links?.scrub_sheet;
  const sheetUrl = sheet?.url || sheet?.download_url;
  if (!sheetUrl) return fail("skipped", "Frame.io has no contact sheet for this file");

  // 2. Download the sheet (one image) and cut it into its rows of frames.
  const imgRes = await fetch(sheetUrl, { cache: "no-store" });
  if (!imgRes.ok) return fail("error", `contact sheet download ${imgRes.status}`);
  const buf = Buffer.from(await imgRes.arrayBuffer());
  const dims = await sharp(buf).metadata();
  const layout = layoutFrom(sheet?.metadata ?? null, dims.width ?? 0, dims.height ?? 0);
  if (!layout) return fail("skipped", "contact sheet layout could not be read");
  const parts = splitSheet(layout);
  const images = await Promise.all(
    parts.map((p) => {
      const bandHeight = Math.min(p.height, (dims.height as number) - p.top);
      const size = fitSize(dims.width as number, bandHeight, SHEET_TOKENS / parts.length);
      return sharp(buf)
        .extract({ left: 0, top: p.top, width: dims.width as number, height: bandHeight })
        .resize({ width: size.width, height: size.height, fit: "fill" })
        .jpeg({ quality: 80 })
        .toBuffer();
    })
  );

  // 3. Ask Claude what the frames show.
  const duration = file.duration_seconds === null ? null : Number(file.duration_seconds);
  const context = [
    `Project: ${file.project_name ?? "unknown"}`,
    `Folder: ${file.folder_path ?? "unknown"}`,
    `File: ${file.name}`,
    "(The names above are filing labels for context. Do not copy any person's name into your notes.)",
    "",
    describeParts(layout, parts, duration),
  ].join("\n");

  let response;
  try {
    response = await anthropic.messages.create({
      model,
      max_tokens: MAX_ANSWER_TOKENS,
      system: NOTES_SYSTEM,
      tools: [NOTES_TOOL],
      tool_choice: { type: "tool", name: NOTES_TOOL.name },
      messages: [
        {
          role: "user",
          content: [
            { type: "text" as const, text: context },
            // Each row's picture comes straight after the line saying which frames it holds.
            ...images.flatMap((b, i) => [
              { type: "text" as const, text: partCaption(parts[i], layout, duration) },
              {
                type: "image" as const,
                source: { type: "base64" as const, media_type: "image/jpeg" as const, data: b.toString("base64") },
              },
            ]),
          ],
        },
      ],
    });
  } catch (e) {
    const status = (e as { status?: number })?.status;
    const message = e instanceof Error ? e.message : String(e);
    // Rate limits, overload and auth problems are not this file's fault.
    if (status === 401 || status === 403 || status === 429 || status === 529 || (status ?? 0) >= 500) {
      throw new StopRun(`Claude API ${status ?? ""}: ${message}`.slice(0, 300));
    }
    return fail("error", `Claude API ${status ?? ""}: ${message}`);
  }

  const usage = usageFrom(model, response.usage);
  const toolUse = response.content.find((c) => c.type === "tool_use");
  // An answer that ran out of room is half a form: in the pilot, cut-off answers
  // were saved with the moments or the tags missing. Record it as an error
  // instead, so it is retried rather than trusted.
  const cutOff = response.stop_reason === "max_tokens";
  const notes = cutOff ? null : cleanNotes(toolUse && "input" in toolUse ? toolUse.input : null, layout.frames);
  if (!notes) {
    await supabase
      .from("footage_notes")
      .update({
        status: "error",
        error: cutOff ? "Claude's answer was cut off before it finished" : "Claude returned no usable notes",
        attempts: row.attempts + 1,
        model,
        input_tokens: usage.input_tokens,
        output_tokens: usage.output_tokens,
        cost_usd: usage.cost_usd,
      })
      .eq("file_id", row.file_id);
    return { status: "error", cost: usage.cost_usd };
  }

  // 4. Save.
  const { error: saveError } = await supabase
    .from("footage_notes")
    .update({
      status: "done",
      error: null,
      attempts: row.attempts + 1,
      summary: notes.summary,
      kind: notes.kind,
      setting: notes.setting,
      people_count: notes.people_count,
      shot_types: notes.shot_types,
      visible_brands: notes.visible_brands,
      products: notes.products,
      text_on_screen: notes.text_on_screen,
      usable_for: notes.usable_for,
      quality_flags: notes.quality_flags,
      search_text: searchText(notes),
      frames: layout.frames,
      model,
      input_tokens: usage.input_tokens,
      output_tokens: usage.output_tokens,
      cost_usd: usage.cost_usd,
      described_at: new Date().toISOString(),
    })
    .eq("file_id", row.file_id);
  if (saveError) throw new Error(`Could not save notes for ${file.name}: ${saveError.message}`);

  await supabase.from("footage_moments").delete().eq("file_id", row.file_id);
  // A name caption is saved as its own row, for exactly the frames where it is
  // printed. That is the only place a person's name is tied to a time.
  const rows = [
    ...notes.moments,
    ...notes.captions.map((c) => ({ start_frame: c.start_frame, end_frame: c.end_frame, what: captionLine(c) })),
  ];
  if (rows.length) {
    const { error: momentError } = await supabase.from("footage_moments").insert(
      rows.map((m) => {
        const span = frameSpan(m.start_frame, m.end_frame, layout.frames, duration);
        return {
          file_id: row.file_id,
          start_frame: m.start_frame,
          end_frame: m.end_frame,
          start_seconds: span.start,
          end_seconds: span.end,
          what: m.what,
        };
      })
    );
    if (momentError) throw new Error(`Could not save moments for ${file.name}: ${momentError.message}`);
  }
  return { status: "done", cost: usage.cost_usd };
}

export async function GET(req: Request) {
  if (!(await authorized(req))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const params = new URL(req.url).searchParams;
  const supabase = createLiveServiceSupabase();
  const startedAt = Date.now();
  const timeLeft = () => TIME_BUDGET_MS - (Date.now() - startedAt);

  try {
    const before = await spendAndCounts(supabase);
    const { data: jobData } = await supabase.from("footage_jobs").select("enabled, settings").eq("job", JOB).maybeSingle();
    const job = jobData as JobRow | null;
    const cap = Number(job?.settings?.spend_cap_usd ?? 0);
    const model = job?.settings?.model || DEFAULT_MODEL;

    if (params.get("status") === "1") {
      return NextResponse.json({ ok: true, enabled: !!job?.enabled, spend_cap_usd: cap, model, ...before });
    }

    // The three fences. Any one of them closed means: do nothing.
    if (!before.pending) return NextResponse.json({ ok: true, idle: true, ...before });
    if (!job?.enabled) return NextResponse.json({ ok: true, stopped_because: "switched off", ...before });
    if (!(cap > 0)) return NextResponse.json({ ok: true, stopped_because: "no spending cap set", ...before });
    if (before.spent_usd >= cap) {
      return NextResponse.json({ ok: true, stopped_because: `spending cap of $${cap} reached`, ...before });
    }
    if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set");

    const { data: conn } = await supabase.from("frameio_connection").select("account_id").eq("id", 1).maybeSingle();
    if (!conn?.account_id) throw new Error("Frame.io connection has no account saved");

    const anthropic = new Anthropic();
    let spent = before.spent_usd;
    let described = 0;
    let skipped = 0;
    let errored = 0;
    let stopped: string | null = null;

    while (timeLeft() > 45_000 && !stopped) {
      const { data: pendingData, error: pickError } = await supabase
        .from("footage_notes")
        .select("file_id, attempts")
        .eq("status", "pending")
        .order("queued_at", { ascending: true })
        .order("file_id", { ascending: true })
        .limit(AT_ONCE);
      if (pickError) throw new Error(`Could not read the queue: ${pickError.message}`);
      const batch = (pendingData ?? []) as Pending[];
      if (!batch.length) break;

      const { data: invData } = await supabase
        .from("frameio_inventory_files")
        .select("file_id, name, project_name, folder_path, duration_seconds")
        .in("file_id", batch.map((b) => b.file_id));
      const inventory = new Map(((invData ?? []) as InventoryFile[]).map((f) => [f.file_id, f]));

      const token = await getFrameioAccessToken(supabase);
      const results = await Promise.allSettled(
        batch.map((row) => describeOne(supabase, anthropic, model, conn.account_id as string, token, row, inventory.get(row.file_id)))
      );

      for (let i = 0; i < results.length; i++) {
        const r = results[i];
        if (r.status === "fulfilled") {
          spent += r.value.cost;
          if (r.value.status === "done") described++;
          else if (r.value.status === "skipped") skipped++;
          else errored++;
        } else if (r.reason instanceof StopRun) {
          stopped = r.reason.message; // the file stays 'pending' and is retried next run
        } else {
          // Unexpected failure on one file: record it so the queue cannot stall on it.
          errored++;
          await supabase
            .from("footage_notes")
            .update({
              status: "error",
              error: (r.reason instanceof Error ? r.reason.message : String(r.reason)).slice(0, 500),
              attempts: batch[i].attempts + 1,
            })
            .eq("file_id", batch[i].file_id);
        }
      }
      if (!stopped && spent >= cap) stopped = `spending cap of $${cap} reached`;
    }

    await noteJob(supabase, stopped && !stopped.startsWith("spending cap") ? stopped : null);
    return NextResponse.json({
      ok: true,
      this_run: { described, skipped, errored },
      stopped_because: stopped ?? (timeLeft() <= 45_000 ? "time budget" : "nothing left to do"),
      model,
      spend_cap_usd: cap,
      ...(await spendAndCounts(supabase)),
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    await noteJob(supabase, message).catch(() => {});
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
