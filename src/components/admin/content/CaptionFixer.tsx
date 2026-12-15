"use client";
// Fix captions — one finished run, line by line.
//
// Left: a caption-free still of the video while the chosen line is on screen,
// with the Reels safe zone drawn as a dotted line and the caption laid over it
// (same font file the worker burns in, so the size and spot match the render).
// Drag the caption, or use the buttons, to move it up or down; it stops at the
// edge of the safe zone. Right: every line, the chosen one's words and position,
// and a note. Saving sends the changes to /api/caption-jobs/<id>, which puts the
// video back in line; the worker re-renders it and replaces the copy in Drive.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CAPTION_CANVAS as C, CAPTION_POSITION as P, CAPTION_SAFE_ZONE as Z,
  captionClock, clampCaptionY, usableCaptionLines, type CaptionJobDetail,
} from "@/lib/admin/content/caption-jobs";

const STEP = 80;          // px on the 1080x1920 canvas per "Move up / down" press
const SCALE_X = 0.935;    // the worker narrows the letters by this much
const ZONE_POINTS = `${Z.left},${Z.top} ${Z.right},${Z.top} ${Z.right},${Z.stepY} ${Z.rightBelowStep},${Z.stepY} ${Z.rightBelowStep},${Z.bottom} ${Z.left},${Z.bottom}`;

// The exact font file the worker burns in (ffmpeg-worker/captions/fonts), served from /public.
const FONT_FACE = `@font-face{font-family:"PG Caption";src:url("/fonts/captions/Montserrat-ExtraBold-PG.ttf") format("truetype");font-display:swap}`;

type Edit = { text: string; bottomY: number };

export function CaptionFixer({ job }: { job: CaptionJobDetail }) {
  const router = useRouter();
  const lines = usableCaptionLines(job.lines);
  const [edits, setEdits] = useState<Edit[]>(() => (lines || []).map((l) => ({ text: l.text, bottomY: l.bottomY })));
  const [note, setNote] = useState(job.note || "");
  const [picked, setPicked] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fit, setFit] = useState(1);
  const frameRef = useRef<HTMLDivElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const working = job.status === "queued" || job.status === "pending";
  const line = lines?.[picked];
  const edit = edits[picked];
  const changed = !!lines && edits.some((e, i) => e.text.trim().toUpperCase() !== lines[i].text || e.bottomY !== lines[i].bottomY);
  const lower = !!edit && edit.bottomY > P.standard;

  // Shrink a line that is too wide for its spot, the way the worker does.
  useLayoutEffect(() => {
    const measure = () => {
      const frame = frameRef.current, cap = captionRef.current;
      if (!frame || !cap) return;
      const room = ((lower ? P.lowerMaxWidth : P.maxWidth) / C.w) * frame.clientWidth;
      const natural = cap.offsetWidth * SCALE_X;
      setFit(natural > 0 ? Math.min(1, room / natural) : 1);
    };
    measure();
    document.fonts?.ready.then(measure).catch(() => {});
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [edit?.text, lower, picked]);

  function change(patch: Partial<Edit>) {
    setEdits((prev) => prev.map((e, i) => (i === picked ? { ...e, ...patch } : e)));
  }

  function dragTo(clientY: number) {
    const frame = frameRef.current;
    if (!frame) return;
    const r = frame.getBoundingClientRect();
    // The pointer holds the middle of the letters (they are about 45 px tall).
    change({ bottomY: clampCaptionY(((clientY - r.top) / r.height) * C.h + 22) });
  }

  async function save() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/caption-jobs/${job.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note, ...(changed ? { lines: edits } : {}) }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Something went wrong");
      router.push("/admin/content/captions");
      router.refresh();
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  }

  async function rerun() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/caption-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ link: `https://drive.google.com/file/d/${job.drive_file_id}/view` }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Something went wrong");
      router.push("/admin/content/captions");
      router.refresh();
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  }

  // Captioned before lines were saved: one re-run turns fixes on for this video.
  if (!lines || !line || !edit) {
    return (
      <div className="max-w-xl rounded-[10px] border border-stone-200 bg-white p-5 text-[14px] text-stone-700">
        <p>
          This video was captioned before fixes were added, so its caption lines weren&apos;t saved.
          Run it once more (about a minute) and you&apos;ll be able to fix lines here.
        </p>
        <button
          type="button" onClick={rerun} disabled={busy || working}
          className="mt-4 h-[46px] rounded-[10px] bg-[#07070a] px-5 text-[15px] font-semibold text-[#FAF8F5] disabled:opacity-50"
        >
          {busy ? "Starting…" : working ? "Being captioned now…" : "Run captions again"}
        </button>
        {error && <p role="alert" className="mt-3 text-[13px] text-status-bad">{error}</p>}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-start gap-8">
      <style dangerouslySetInnerHTML={{ __html: FONT_FACE }} />

      {/* The video frame */}
      <div className="w-full max-w-[324px] flex-none">
        <div
          ref={frameRef}
          className="relative aspect-[9/16] w-full touch-none select-none overflow-hidden rounded-[10px] bg-[#07070a]"
          style={{ containerType: "inline-size", cursor: working ? "default" : "ns-resize" }}
          onPointerDown={(e) => { if (working) return; dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); dragTo(e.clientY); }}
          onPointerMove={(e) => { if (dragging.current) dragTo(e.clientY); }}
          onPointerUp={() => { dragging.current = false; }}
          onPointerCancel={() => { dragging.current = false; }}
        >
          {line.still ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={line.still} alt={`The video at ${captionClock(line.stillT ?? line.start)}`} draggable={false}
                 className="absolute inset-0 h-full w-full object-cover" />
          ) : (
            <p className="absolute inset-x-6 top-1/3 text-center text-[13px] text-stone-300">No picture for this line.</p>
          )}
          <svg viewBox={`0 0 ${C.w} ${C.h}`} aria-hidden="true" className="absolute inset-0 h-full w-full">
            <polygon points={ZONE_POINTS} fill="none" stroke="#fff" strokeWidth="5" strokeDasharray="22 16" opacity="0.85" />
          </svg>
          <span className="absolute rounded bg-[#07070a]/70 px-2 py-0.5 text-[12px] font-semibold text-white"
                style={{ left: `${(Z.left / C.w) * 100}%`, bottom: `${((C.h - Z.top + 14) / C.h) * 100}%` }}>
            Reels safe zone
          </span>
          <div
            ref={captionRef}
            className="absolute whitespace-nowrap"
            style={{
              left: `${((lower ? P.lowerCenterX : P.centerX) / C.w) * 100}%`,
              bottom: `${((C.h - edit.bottomY) / C.h) * 100}%`,
              transform: `translateX(-50%) scale(${SCALE_X * fit}, ${fit})`,
              transformOrigin: "50% 100%",
              fontFamily: '"PG Caption", Arimo, Arial, sans-serif',
              fontWeight: 800,
              fontSize: "5.95cqw",       // 45 px capitals on the 1080 canvas
              lineHeight: 0.7,
              color: "#DC1200",
              WebkitTextStroke: "0.7cqw #fff",
              paintOrder: "stroke fill",
            }}
          >
            {edit.text.trim().toUpperCase() || " "}
          </div>
        </div>
        <div className="mt-2.5 flex justify-between text-[13px] text-stone-600">
          <span>Showing {captionClock(line.stillT ?? line.start)}</span>
          <span>Drag the caption up or down</span>
        </div>
      </div>

      {/* Lines, the chosen line's controls, note, save */}
      <div className="min-w-0 flex-[999_1_420px]">
        <h2 className="text-[13px] font-bold uppercase tracking-wide text-stone-600">Caption lines</h2>
        <ul className="mt-2.5 flex flex-col gap-2.5">
          {lines.map((l, i) => {
            const e = edits[i];
            const moved = e.bottomY !== l.bottomY || e.text.trim().toUpperCase() !== l.text;
            if (i !== picked) {
              return (
                <li key={i}>
                  <button type="button" onClick={() => setPicked(i)}
                          className="flex min-h-[46px] w-full items-center gap-3.5 rounded-[10px] border border-stone-200 bg-white px-4 py-3 text-left text-[14px] hover:border-stone-400">
                    <span className="w-9 flex-none text-[13px] text-stone-600">{captionClock(l.start)}</span>
                    <span className="min-w-0 flex-1 truncate text-stone-900">{e.text.trim().toUpperCase() || "(removed)"}</span>
                    {moved && <span className="flex-none text-[12px] font-semibold text-[#D73F09]">Changed</span>}
                  </button>
                </li>
              );
            }
            return (
              <li key={i} className="flex flex-col gap-4 rounded-[10px] border-2 border-[#07070a] bg-white p-4">
                <div className="flex items-center gap-3.5 text-[15px] font-bold text-[#07070a]">
                  <span className="w-9 flex-none text-[13px]">{captionClock(l.start)}</span>
                  <span className="min-w-0 flex-1 truncate">{l.text}</span>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="caption-words" className="text-[13px] font-semibold text-stone-700">Words</label>
                  <input
                    id="caption-words" value={e.text} disabled={working} maxLength={200}
                    onChange={(ev) => change({ text: ev.target.value })}
                    className="h-[46px] w-full rounded-[10px] border border-stone-400 bg-white px-3.5 text-[15px] uppercase text-stone-900"
                  />
                  {!e.text.trim() && <p className="text-[13px] text-stone-600">Empty: this line will be removed from the video.</p>}
                </div>
                <div className="flex flex-col gap-1.5">
                  <span className="text-[13px] font-semibold text-stone-700">Where it sits</span>
                  <div className="flex flex-wrap gap-2">
                    {([["Move up", clampCaptionY(e.bottomY - STEP)], ["Standard", P.standard], ["Move down", clampCaptionY(e.bottomY + STEP)]] as const).map(([label, y]) => (
                      <button key={label} type="button" disabled={working || y === e.bottomY} onClick={() => change({ bottomY: y })}
                              className="h-[46px] rounded-[10px] border border-stone-400 bg-white px-4 text-[15px] font-semibold text-stone-900 disabled:opacity-40">
                        {label}
                      </button>
                    ))}
                  </div>
                  <p className="text-[13px] font-semibold text-status-ok-ink">
                    Inside the Reels safe zone. It can&apos;t go past the dotted line.
                    {lower && " Below the standard spot it sits beside the like and share buttons, so long lines get smaller."}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>

        <div className="mt-6 flex flex-col gap-1.5">
          <label htmlFor="caption-note" className="text-[13px] font-semibold text-stone-700">Note on this video (optional)</label>
          <textarea
            id="caption-note" rows={3} value={note} maxLength={2000} onChange={(ev) => setNote(ev.target.value)}
            placeholder="What you changed and why"
            className="w-full rounded-[10px] border border-stone-400 bg-white px-3.5 py-3 text-[15px] text-stone-900"
          />
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3.5">
          <button
            type="button" onClick={save} disabled={busy || (working && changed) || (!changed && note === (job.note || ""))}
            className="h-[52px] rounded-[10px] bg-[#07070a] px-6 text-[15px] font-semibold text-[#FAF8F5] disabled:opacity-50"
          >
            {busy ? "Saving…" : changed ? "Save and re-render" : "Save note"}
          </button>
          <span className="text-[13px] text-stone-600">
            {working ? "This video is being captioned right now. Changes can be saved when it's done."
              : changed ? "Takes a minute or two. Replaces the captioned copy in Drive."
              : "Change a line to re-render the video."}
          </span>
        </div>
        {error && <p role="alert" className="mt-3 text-[13px] text-status-bad">{error}</p>}
      </div>
    </div>
  );
}
