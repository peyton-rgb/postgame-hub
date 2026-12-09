// ============================================================
// GET /api/cron/frameio-inventory — the Frame.io "crawler".
//
// Builds a plain list of every folder and file in Frame.io (step 1 of the
// footage catalog). It READS from Frame.io and WRITES only to
// frameio_inventory_folders and frameio_inventory_files. It never changes,
// moves or deletes anything in Frame.io, and it copies no video.
//
// HOW IT WORKS
// frameio_inventory_folders is the to-do list. Each run takes the next folder
// marked 'pending', asks Frame.io what is inside it, saves the files, adds any
// sub-folders to the to-do list as 'pending', and marks the folder 'done'.
// A run stops itself after ~4 minutes (Vercel's limit is 5) and the next run
// carries on from where it stopped, even in the middle of a big folder
// (next_cursor remembers the page). When nothing is pending, a run does one
// cheap database read and exits.
//
// Frame.io allows 100 calls a minute per user. This paces itself under that.
//
// WHO CAN CALL IT
//   - Vercel's scheduler, with `Authorization: Bearer <CRON_SECRET>`
//   - a signed-in Hub staff member, in the browser
//
// MODES
//   (no params)            walk pending folders until the time budget runs out
//   ?status=1              report progress, do nothing
//   ?seed=all              add every project's root folder to the to-do list
//   ?seed=<project_id>     add one project's root folder
//   ?retry_errors=1        put folders that failed back on the to-do list
//
// Seeding never resets a folder that is already known, so it is safe to repeat.
// ============================================================

import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getHubStaff } from "@/lib/staff-auth";
import { createLiveServiceSupabase } from "@/lib/supabase-server";
import { FRAMEIO_API, getFrameioAccessToken } from "@/lib/frameio";
import {
  splitChildren,
  cursorFromNextLink,
  type FrameioChild,
  type InventoryFolder,
} from "@/lib/frameio-inventory";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const TIME_BUDGET_MS = 230_000; // stop well inside the 300 s limit
const PAGE_SIZE = 200;
const CALL_GAP_MS = 700; // about 85 calls a minute, under Frame.io's 100

async function authorized(req: Request): Promise<boolean> {
  const secret = process.env.CRON_SECRET;
  if (secret && (req.headers.get("authorization") || "") === `Bearer ${secret}`) return true;
  if (!secret && process.env.NODE_ENV !== "production") return true;
  const staff = await getHubStaff();
  return staff.ok;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const JOB = "frameio_inventory";

// Remember how the last run went, so a failure is visible in footage_jobs
// without anyone having to open this address to find out.
async function noteJob(supabase: SupabaseClient, error: string | null) {
  const now = new Date().toISOString();
  await supabase
    .from("footage_jobs")
    .update(error ? { last_run_at: now, last_error: error.slice(0, 500), last_error_at: now } : { last_run_at: now, last_ok_at: now })
    .eq("job", JOB);
}

// Adobe lets the saved Frame.io login lapse after about two quiet weeks, and
// the Hub only renews it when something uses Frame.io. So when there is no
// crawling to do, renew it once a day anyway. (This is what broke the first
// test run on 8 Dec 2026: the login had last been used on 19 Nov.)
const RENEW_AFTER_MS = 20 * 60 * 60 * 1000;
async function keepLoginAlive(supabase: SupabaseClient) {
  const { data: conn } = await supabase.from("frameio_connection").select("updated_at").eq("id", 1).maybeSingle();
  const last = conn?.updated_at ? new Date(conn.updated_at as string).getTime() : 0;
  if (!conn || Date.now() - last < RENEW_AFTER_MS) return;
  try {
    await getFrameioAccessToken(supabase); // renews because the hourly token has expired
    await noteJob(supabase, null);
  } catch (e) {
    await noteJob(supabase, `Frame.io login could not be renewed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

type ApiResult<T> = { ok: true; body: T } | { ok: false; status: number; detail: string };

async function frameioCall<T>(token: string, path: string): Promise<ApiResult<T>> {
  const res = await fetch(`${FRAMEIO_API}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errors = (body as { errors?: { detail?: string; title?: string }[] })?.errors;
    const detail = Array.isArray(errors)
      ? errors.map((e) => e.detail || e.title).filter(Boolean).join("; ")
      : "";
    return { ok: false, status: res.status, detail: detail || `HTTP ${res.status}` };
  }
  return { ok: true, body: body as T };
}

type ListResponse<T> = { data?: T[]; links?: { next?: string | null } };
type Project = { id: string; name?: string | null; root_folder_id?: string | null };

async function progress(supabase: SupabaseClient) {
  const count = async (table: string, status?: string) => {
    let q = supabase.from(table).select("*", { count: "exact", head: true });
    if (status) q = q.eq("status", status);
    const { count: n } = await q;
    return n ?? 0;
  };
  const [pending, done, errored, files] = await Promise.all([
    count("frameio_inventory_folders", "pending"),
    count("frameio_inventory_folders", "done"),
    count("frameio_inventory_folders", "error"),
    count("frameio_inventory_files"),
  ]);
  return { folders_pending: pending, folders_done: done, folders_error: errored, files };
}

// Adds project root folders to the to-do list. Existing rows are left alone.
async function seed(supabase: SupabaseClient, token: string, which: string) {
  const { data: conn } = await supabase
    .from("frameio_connection")
    .select("account_id, workspace_id")
    .eq("id", 1)
    .maybeSingle();
  if (!conn?.account_id || !conn?.workspace_id) throw new Error("Frame.io connection has no account/workspace saved");

  const projects: Project[] = [];
  let after: string | null = null;
  do {
    const path =
      `/accounts/${conn.account_id}/workspaces/${conn.workspace_id}/projects?page_size=100` +
      (after ? `&after=${encodeURIComponent(after)}` : "");
    const r = await frameioCall<ListResponse<Project>>(token, path);
    if (!r.ok) throw new Error(`Could not list Frame.io projects (${r.status}): ${r.detail}`);
    projects.push(...(r.body.data ?? []));
    after = cursorFromNextLink(r.body.links?.next);
    if (after) await sleep(CALL_GAP_MS);
  } while (after);

  const wanted = projects.filter((p) => p.root_folder_id && (which === "all" || p.id === which));
  if (wanted.length === 0) return { projects_found: projects.length, seeded: 0 };

  const rows = wanted.map((p) => ({
    folder_id: p.root_folder_id as string,
    project_id: p.id,
    project_name: p.name ?? null,
    parent_id: null,
    name: p.name ?? null,
    path: p.name ?? p.id,
    depth: 0,
  }));
  const { error } = await supabase
    .from("frameio_inventory_folders")
    .upsert(rows, { onConflict: "folder_id", ignoreDuplicates: true });
  if (error) throw new Error(`Could not save project folders: ${error.message}`);
  return { projects_found: projects.length, seeded: rows.length };
}

type FolderTodo = InventoryFolder & { next_cursor: string | null; file_count: number; attempts: number };

export async function GET(req: Request) {
  if (!(await authorized(req))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const params = new URL(req.url).searchParams;
  const supabase = createLiveServiceSupabase();
  const startedAt = Date.now();
  const timeLeft = () => TIME_BUDGET_MS - (Date.now() - startedAt);

  try {
    if (params.get("status") === "1") {
      return NextResponse.json({ ok: true, ...(await progress(supabase)) });
    }

    if (params.get("retry_errors") === "1") {
      const { data, error } = await supabase
        .from("frameio_inventory_folders")
        .update({ status: "pending", error: null })
        .eq("status", "error")
        .select("folder_id");
      if (error) throw new Error(error.message);
      return NextResponse.json({ ok: true, requeued: data?.length ?? 0 });
    }

    // Nothing to do? Leave before touching Frame.io (this is the common case
    // once the first full walk has finished).
    const seedParam = params.get("seed");
    if (!seedParam) {
      const { count } = await supabase
        .from("frameio_inventory_folders")
        .select("*", { count: "exact", head: true })
        .eq("status", "pending");
      if (!count) {
        await keepLoginAlive(supabase);
        return NextResponse.json({ ok: true, idle: true, ...(await progress(supabase)) });
      }
    }

    let token = await getFrameioAccessToken(supabase);

    if (seedParam) {
      const seeded = await seed(supabase, token, seedParam);
      return NextResponse.json({ ok: true, ...seeded, ...(await progress(supabase)) });
    }

    const { data: conn } = await supabase.from("frameio_connection").select("account_id").eq("id", 1).maybeSingle();
    if (!conn?.account_id) throw new Error("Frame.io connection has no account saved");

    let calls = 0;
    let foldersFinished = 0;
    let filesSaved = 0;
    let stopped: string | null = null;

    walk: while (timeLeft() > 5_000) {
      const { data: next, error: pickError } = await supabase
        .from("frameio_inventory_folders")
        .select("folder_id, project_id, project_name, path, depth, next_cursor, file_count, attempts")
        .eq("status", "pending")
        .order("depth", { ascending: true })
        .order("first_seen_at", { ascending: true })
        .limit(1)
        .maybeSingle();
      if (pickError) throw new Error(`Could not read the to-do list: ${pickError.message}`);
      if (!next) break;

      const folder = next as FolderTodo;
      let cursor = folder.next_cursor;
      let fileCount = folder.file_count;
      token = await getFrameioAccessToken(supabase); // cheap; refreshes if close to expiry

      // Page through this folder.
      for (;;) {
        if (timeLeft() < 5_000) {
          stopped = "time budget";
          break walk; // folder stays 'pending' with its cursor saved
        }
        if (calls > 0) await sleep(CALL_GAP_MS);
        calls++;

        const path =
          `/accounts/${conn.account_id}/folders/${folder.folder_id}/children` +
          `?page_size=${PAGE_SIZE}&include=metadata` +
          (cursor ? `&after=${encodeURIComponent(cursor)}` : "");
        const r = await frameioCall<ListResponse<FrameioChild>>(token, path);

        if (!r.ok) {
          if (r.status === 429) {
            stopped = "Frame.io rate limit";
            break walk;
          }
          if (r.status === 401) throw new Error(`Frame.io rejected the saved login (401): ${r.detail}`);
          // This folder cannot be read (restricted, deleted, or a Frame.io
          // error). Record why and move on; ?retry_errors=1 puts it back.
          await supabase
            .from("frameio_inventory_folders")
            .update({ status: "error", error: `${r.status}: ${r.detail}`.slice(0, 500), attempts: folder.attempts + 1 })
            .eq("folder_id", folder.folder_id);
          continue walk;
        }

        const { files, folders } = splitChildren(r.body.data ?? [], folder);

        if (files.length) {
          const { error } = await supabase.from("frameio_inventory_files").upsert(files, { onConflict: "file_id" });
          if (error) throw new Error(`Could not save files for "${folder.path}": ${error.message}`);
          filesSaved += files.length;
          fileCount += files.length;
        }
        if (folders.length) {
          const { error } = await supabase
            .from("frameio_inventory_folders")
            .upsert(folders, { onConflict: "folder_id", ignoreDuplicates: true });
          if (error) throw new Error(`Could not save sub-folders of "${folder.path}": ${error.message}`);
        }

        cursor = cursorFromNextLink(r.body.links?.next);
        if (cursor) {
          // More pages: remember where we are so a later run can resume here.
          await supabase
            .from("frameio_inventory_folders")
            .update({ next_cursor: cursor, file_count: fileCount })
            .eq("folder_id", folder.folder_id);
        } else {
          await supabase
            .from("frameio_inventory_folders")
            .update({
              status: "done",
              next_cursor: null,
              file_count: fileCount,
              error: null,
              crawled_at: new Date().toISOString(),
            })
            .eq("folder_id", folder.folder_id);
          foldersFinished++;
          break;
        }
      }
    }

    await noteJob(supabase, stopped === "Frame.io rate limit" ? stopped : null);
    return NextResponse.json({
      ok: true,
      frameio_calls: calls,
      folders_finished: foldersFinished,
      files_saved: filesSaved,
      stopped_because: stopped ?? (timeLeft() <= 5_000 ? "time budget" : "nothing left to do"),
      ...(await progress(supabase)),
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    await noteJob(supabase, message).catch(() => {});
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
