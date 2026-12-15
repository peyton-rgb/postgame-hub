"use client";
// Captions tool — link box, "Add captions" button, and the list of recent runs.
// Polls /api/caption-jobs every 5 s while anything is waiting or adding captions.
// A folder link queues every video in it; they run one at a time.

import { useEffect, useState } from "react";
import Link from "next/link";
import type { CaptionJob } from "@/lib/admin/content/caption-jobs";
import { friendlyCaptionError } from "@/lib/admin/content/caption-jobs";

export function CaptionsTool({ initialJobs }: { initialJobs: CaptionJob[] }) {
  const [jobs, setJobs] = useState<CaptionJob[]>(initialJobs);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const anyPending = jobs.some((j) => j.status === "pending" || j.status === "queued");
  useEffect(() => {
    if (!anyPending) return;
    const t = setInterval(async () => {
      const res = await fetch("/api/caption-jobs", { cache: "no-store" });
      if (res.ok) setJobs((await res.json()).jobs);
    }, 5000);
    return () => clearInterval(t);
  }, [anyPending]);

  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (!link.trim() || busy) return;
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const res = await fetch("/api/caption-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ link }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Something went wrong");
      const added: CaptionJob[] = body.jobs || [];
      setJobs((prev) => [...added, ...prev]);
      setLink("");
      if (added.length > 1 || body.skipped) {
        setMessage(`Added ${added.length} video${added.length === 1 ? "" : "s"}` +
          (body.skipped ? ` (skipped ${body.skipped} already captioned)` : "") + ". They run one at a time.");
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <form onSubmit={start} className="flex flex-wrap gap-2.5">
        <label htmlFor="caption-link" className="sr-only">Drive link</label>
        <input
          id="caption-link"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          placeholder="Link to a video, or to a folder of videos"
          className="h-[52px] min-w-0 flex-[1_1_380px] rounded-[10px] border border-stone-300 bg-white px-4 text-[15px] text-stone-900"
        />
        <button
          type="submit"
          disabled={busy || !link.trim()}
          className="h-[52px] rounded-[10px] bg-[#07070a] px-6 text-[15px] font-semibold text-[#FAF8F5] disabled:opacity-50"
        >
          {busy ? "Starting…" : "Add captions"}
        </button>
      </form>
      {error && <p role="alert" className="mt-3 text-[13px] text-status-bad">{error}</p>}
      {message && <p role="status" className="mt-3 text-[13px] text-stone-600">{message}</p>}

      <ul className="mt-9 flex flex-col gap-2.5">
        {jobs.length === 0 && (
          <li className="text-[13px] text-stone-500">Captioned videos will show up here.</li>
        )}
        {jobs.map((j) => (
          <li key={j.id} className="rounded-[10px] border border-stone-200 bg-white px-4 py-3.5 text-[14px]">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="min-w-0 flex-[1_1_260px] truncate text-stone-900">{j.source_name || "Video"}</span>
              {j.status === "queued" && <span className="text-stone-500">Waiting in line…</span>}
              {j.status === "pending" && <span className="text-stone-500">Adding captions…</span>}
              {j.status === "done" && (
                <>
                  {flagged(j).length ? (
                    <span className="font-semibold text-status-warn">
                      Done — check {flagged(j).length} line{flagged(j).length === 1 ? "" : "s"}
                    </span>
                  ) : (
                    <span className="font-semibold text-status-ok">Done</span>
                  )}
                  {j.result_link && (
                    <a href={j.result_link} target="_blank" rel="noreferrer" className="font-semibold text-[#D73F09] hover:underline">
                      Open in Drive
                    </a>
                  )}
                  {/* Move a line off someone's face, retype a word, leave a note → re-render. */}
                  <Link href={`/admin/content/captions/${j.id}`}
                        className="rounded-lg border-2 border-[#D73F09] px-3 py-1.5 font-bold text-[#D73F09] hover:bg-[#D73F09]/5">
                    Fix captions
                  </Link>
                </>
              )}
              {j.status === "failed" && <span className="font-semibold text-status-bad">Needs a look</span>}
            </div>
            {j.status === "done" && flagged(j).length > 0 && (
              <p className="mt-1.5 text-[13px] text-stone-600">
                Watch {flagged(j).length === 1 ? "this line" : "these lines"} before posting:{" "}
                {flagged(j).map((p) => `"${p.line}"`).join(", ")}
              </p>
            )}
            {j.status === "failed" && j.error && (
              <p className="mt-1.5 text-[13px] text-stone-600" title={j.error}>{friendlyCaptionError(j.error)}</p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Lines the worker saved but couldn't confirm on screen. */
function flagged(j: CaptionJob): { line: string; problem: string }[] {
  const problems = j.checks?.problems;
  return Array.isArray(problems) ? problems : [];
}
