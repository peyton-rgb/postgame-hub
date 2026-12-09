// ============================================================
// Footage notes helpers — the arithmetic that decides which second of a clip a
// description points at. A mistake here would not crash anything; it would
// quietly send an editor to the wrong moment, which is the exact problem the
// catalog exists to fix.
//
// The sheet sizes are real: Frame.io's contact sheets for a vertical clip
// (2709 x 4809, tiles 270 x 480) and a horizontal one (4809 x 2709, tiles
// 480 x 270), both 100 frames with 1 px padding.
//
// Run: npm test
// ============================================================

import { test } from "node:test";
import assert from "node:assert/strict";
import { layoutFrom, splitSheet, frameSpan, cleanNotes, searchText, describeParts, fitSize, MAX_EDGE, MAX_TOKENS } from "./footage-notes.ts";

const VERTICAL = { frames: 100, padding: 1, thumb_width: 270, thumb_height: 480 };
const HORIZONTAL = { frames: 100, padding: 1, thumb_width: 480, thumb_height: 270 };

test("the grid is measured from the real image size", () => {
  assert.deepEqual(layoutFrom(VERTICAL, 2709, 4809), { frames: 100, cols: 10, rows: 10, tileW: 270, tileH: 480, pad: 1 });
  const h = layoutFrom(HORIZONTAL, 4809, 2709);
  assert.equal(h?.cols, 10);
  assert.equal(h?.rows, 10);
});

test("a sheet with missing numbers is refused, not guessed", () => {
  assert.equal(layoutFrom(null, 2709, 4809), null);
  assert.equal(layoutFrom({ frames: 100 }, 2709, 4809), null);
  assert.equal(layoutFrom(VERTICAL, 0, 0), null);
});

test("the sheet is cut into two bands that together hold every frame once", () => {
  const layout = layoutFrom(VERTICAL, 2709, 4809)!;
  const [top, bottom] = splitSheet(layout);
  assert.deepEqual([top.firstFrame, top.lastFrame, top.rows], [1, 50, 5]);
  assert.deepEqual([bottom.firstFrame, bottom.lastFrame, bottom.rows], [51, 100, 5]);
  assert.equal(top.top, 0);
  assert.equal(top.height, 5 * 481 - 1);
  assert.equal(bottom.top, 5 * 481);
  assert.ok(bottom.top + bottom.height <= 4809);
});

test("a short clip with fewer frames than the grid still splits cleanly", () => {
  const layout = layoutFrom({ ...VERTICAL, frames: 23 }, 2709, 4809)!;
  const parts = splitSheet(layout);
  assert.equal(parts.length, 2);
  assert.deepEqual([parts[0].firstFrame, parts[0].lastFrame], [1, 20]);
  assert.deepEqual([parts[1].firstFrame, parts[1].lastFrame], [21, 23]);
  const one = splitSheet(layoutFrom({ ...VERTICAL, frames: 7 }, 2709, 4809)!);
  assert.equal(one.length, 1);
  assert.deepEqual([one[0].firstFrame, one[0].lastFrame], [1, 7]);
});

test("frame numbers turn into the right seconds", () => {
  // 60 s clip, 100 frames: each frame is 0.6 s.
  assert.deepEqual(frameSpan(1, 1, 100, 60), { start: 0, end: 0.6 });
  assert.deepEqual(frameSpan(51, 60, 100, 60), { start: 30, end: 36 });
  assert.deepEqual(frameSpan(100, 100, 100, 60), { start: 59.4, end: 60 });
  assert.deepEqual(frameSpan(1, 100, 100, 19.32), { start: 0, end: 19.32 });
});

test("no length means no timestamps, not zeros", () => {
  assert.deepEqual(frameSpan(1, 10, 100, null), { start: null, end: null });
  assert.deepEqual(frameSpan(1, 10, 100, 0), { start: null, end: null });
});

test("Claude's answer is tidied and bad moments are dropped", () => {
  const notes = cleanNotes(
    {
      summary: "  A player eats at a counter.  ",
      kind: "edit",
      people_count: "small group",
      shot_types: ["wide", "Wide", "close-up", 7, ""],
      moments: [
        { start_frame: 60, end_frame: 51, what: "Out of order, gets flipped" },
        { start_frame: 1, end_frame: 10, what: "Counter pickup" },
        { start_frame: 95, end_frame: 140, what: "Runs past the end, gets clamped" },
        { start_frame: 200, end_frame: 210, what: "Entirely off the sheet" },
        { start_frame: "x", end_frame: 3, what: "Not a number" },
        { start_frame: 5, end_frame: 6, what: "" },
      ],
    },
    100
  )!;
  assert.equal(notes.summary, "A player eats at a counter.");
  assert.deepEqual(notes.shot_types, ["wide", "close-up"]);
  assert.deepEqual(
    notes.moments.map((m) => [m.start_frame, m.end_frame]),
    [
      [1, 10],
      [51, 60],
      [95, 100],
    ]
  );
});

test("an answer with no summary is rejected, and odd values fall back safely", () => {
  assert.equal(cleanNotes({ kind: "raw", moments: [] }, 100), null);
  assert.equal(cleanNotes(null, 100), null);
  const n = cleanNotes({ summary: "x", kind: "documentary", people_count: "many" }, 100)!;
  assert.equal(n.kind, "other");
  assert.equal(n.people_count, null);
  assert.deepEqual(n.moments, []);
});

test("search text carries the summary, tags and every moment", () => {
  const n = cleanNotes(
    { summary: "Team meal.", kind: "edit", products: ["chicken fingers"], moments: [{ start_frame: 1, end_frame: 5, what: "Jug close-up" }] },
    100
  )!;
  const t = searchText(n);
  for (const word of ["Team meal.", "chicken fingers", "Jug close-up", "edit"]) assert.ok(t.includes(word));
});

test("the instructions tell Claude which frames are in which picture", () => {
  const layout = layoutFrom(VERTICAL, 2709, 4809)!;
  const s = describeParts(layout, splitSheet(layout), 60);
  assert.ok(s.includes("Image 1 holds frames 1 to 50"));
  assert.ok(s.includes("Image 2 holds frames 51 to 100"));
  assert.ok(s.includes("0.60 seconds"));
});

test("a band is shrunk to what Claude reads at full detail, and never enlarged", () => {
  const vertical = fitSize(2709, 2404); // top half of a vertical clip's sheet
  assert.ok(vertical.tokens <= MAX_TOKENS);
  assert.ok(Math.max(vertical.width, vertical.height) <= MAX_EDGE);
  assert.ok(vertical.width > 1900); // still large: each frame about 200 px wide

  const horizontal = fitSize(4809, 1354); // top half of a horizontal clip's sheet
  assert.equal(horizontal.width, MAX_EDGE);
  assert.ok(horizontal.tokens <= MAX_TOKENS);

  assert.deepEqual(fitSize(800, 600), { width: 800, height: 600, tokens: 29 * 22 });
});
