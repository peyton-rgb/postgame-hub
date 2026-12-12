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
import { layoutFrom, splitSheet, partCaption, clock, spillIndex, scrubNames, captionLine, frameSpan, cleanNotes, searchText, describeParts, fitSize, MAX_EDGE, MAX_TOKENS, SHEET_TOKENS, NOTES_SYSTEM, MAX_MOMENTS } from "./footage-notes.ts";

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

test("the sheet is cut into one band per row, and together they hold every frame once", () => {
  const layout = layoutFrom(VERTICAL, 2709, 4809)!;
  const parts = splitSheet(layout);
  assert.equal(parts.length, 10);
  assert.deepEqual([parts[0].firstFrame, parts[0].lastFrame, parts[0].top, parts[0].height], [1, 10, 0, 480]);
  assert.deepEqual([parts[5].firstFrame, parts[5].lastFrame, parts[5].top], [51, 60, 5 * 481]);
  assert.deepEqual([parts[9].firstFrame, parts[9].lastFrame], [91, 100]);
  // No frame is skipped or sent twice, and no band runs off the image.
  parts.forEach((p, i) => {
    if (i > 0) assert.equal(p.firstFrame, parts[i - 1].lastFrame + 1);
    assert.ok(p.top + p.height <= 4809);
  });
});

test("a short clip with fewer frames than the grid only sends the rows it uses", () => {
  const parts = splitSheet(layoutFrom({ ...VERTICAL, frames: 23 }, 2709, 4809)!);
  assert.equal(parts.length, 3);
  assert.deepEqual([parts[2].firstFrame, parts[2].lastFrame], [21, 23]);
  const one = splitSheet(layoutFrom({ ...VERTICAL, frames: 7 }, 2709, 4809)!);
  assert.equal(one.length, 1);
  assert.deepEqual([one[0].firstFrame, one[0].lastFrame], [1, 7]);
});

test("each row is introduced by its own frame numbers and times", () => {
  // The pilot clip that was mis-timed: 21.042 s, a throw that really ran to frame 60.
  const layout = layoutFrom({ frames: 100, padding: 1, thumb_width: 496, thumb_height: 262 }, 4969, 2629)!;
  const parts = splitSheet(layout);
  assert.equal(partCaption(parts[0], layout, 21.042), "Frames 1 to 10 (0:00 to 0:02), left to right:");
  assert.equal(partCaption(parts[5], layout, 21.042), "Frames 51 to 60 (0:11 to 0:13), left to right:");
  assert.equal(partCaption(parts[9], layout, 21.042), "Frames 91 to 100 (0:19 to 0:21), left to right:");
  assert.equal(partCaption(parts[0], layout, null), "Frames 1 to 10, left to right:");
  assert.equal(clock(1082.08), "18:02");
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

test("the instructions say how the pictures are laid out and cap the moments", () => {
  const layout = layoutFrom(HORIZONTAL, 4809, 2709)!;
  const s = describeParts(layout, splitSheet(layout), 60);
  assert.ok(s.includes("10 pictures, one row of frames each"));
  assert.ok(s.includes("0.60 seconds"));
  assert.ok(NOTES_SYSTEM.includes(`at most ${MAX_MOMENTS} moments`));
});

test("a row is shrunk to its share of the sheet's budget, and never enlarged", () => {
  const share = SHEET_TOKENS / 10;
  const vertical = fitSize(2709, 480, share); // one row of a vertical clip's sheet
  assert.ok(vertical.tokens <= share);
  assert.ok(vertical.width > 1900); // each frame still about 200 px wide

  const horizontal = fitSize(4809, 270, share); // one row of a horizontal clip's sheet
  assert.equal(horizontal.width, MAX_EDGE);
  assert.ok(horizontal.tokens <= share);

  // Ten rows never cost more than the old two bands did.
  assert.ok(vertical.tokens * 10 <= SHEET_TOKENS);
  assert.ok(horizontal.tokens * 10 <= SHEET_TOKENS);

  // With no share given it is the single-picture limit, as before.
  assert.ok(fitSize(2709, 2404).tokens <= MAX_TOKENS);
  assert.deepEqual(fitSize(800, 600), { width: 800, height: 600, tokens: 29 * 22 });
});

test("form markup that spills into a sentence is cut off, and the spilled field is recovered", () => {
  // Word for word what came back for MPA_CANES_V5.mp4 in the pilot.
  const notes = cleanNotes(
    {
      summary:
        'Closing shots of people in 30th Anniversary MPA shirts at a Cane\'s stand.</summary>\n<parameter name="setting">football stadium field, stadium stands, Cane\'s event booth',
      kind: "edit",
      moments: [{ start_frame: 1, end_frame: 3, what: "Quarterback throws.</what>" }],
    },
    100
  )!;
  assert.equal(notes.summary, "Closing shots of people in 30th Anniversary MPA shirts at a Cane's stand.");
  assert.equal(notes.setting, "football stadium field, stadium stands, Cane's event booth");
  assert.equal(notes.moments[0].what, "Quarterback throws.");
});

test("ordinary text with a less-than sign is left alone", () => {
  assert.equal(spillIndex("Score reads 3 < 5 on the board"), -1);
  assert.equal(spillIndex("Player in a red <12> jersey"), -1);
});

test("a setting the model did supply is not overwritten by a spilled one", () => {
  const notes = cleanNotes({ summary: 'A gym.</summary><parameter name="setting">wrong', kind: "raw", setting: "indoor gym", moments: [] }, 100)!;
  assert.equal(notes.setting, "indoor gym");
});

test("the instructions keep names out of sentences and send captions to their own list", () => {
  assert.ok(NOTES_SYSTEM.includes("Never write a person's name in summary, setting, usable_for or moments"));
  assert.ok(NOTES_SYSTEM.includes("go in captions instead"));
});

// The sentences below are word for word what the job wrote for the pilot edits.
const PILOT_NAMES = ["Arch Manning", "Peyton Manning", "Eli Manning", "Trinidad Chambliss", "Drew Mestemaker", "Gunner Stockton", "Cole Ballard", "Kamario Taylor"];

test("a name carried forward to frames with no caption is removed", () => {
  assert.equal(
    scrubNames("Peyton speaks to camera on a stadium field, then a player in a navy shirt throws a football.", PILOT_NAMES),
    "A captioned person speaks to camera on a stadium field, then a player in a navy shirt throws a football."
  );
  assert.equal(scrubNames("then a shot of Eli in a blue cap with arms crossed.", PILOT_NAMES), "then a shot of a captioned person in a blue cap with arms crossed.");
  assert.equal(
    scrubNames("Captioned Drew Mestemaker throws footballs at night; Trinidad-style player in navy shirt throws.", PILOT_NAMES),
    "A captioned person throws footballs at night; a captioned person player in navy shirt throws."
  );
  assert.equal(scrubNames("Kamario Taylor holds a red helmet", PILOT_NAMES), "A captioned person holds a red helmet");
});

test("a name word that is part of something else is left alone", () => {
  const s = "Edit promoting Raising Cane's MPA (Manning Passing Academy) 30th anniversary event.";
  assert.equal(scrubNames(s, PILOT_NAMES), s);
  assert.equal(scrubNames("A large cheque reading TWENTY FIVE THOUSAND to MANNING PASSING ACADEMY.", PILOT_NAMES), "A large cheque reading TWENTY FIVE THOUSAND to MANNING PASSING ACADEMY.");
  assert.equal(scrubNames("Player in a red jersey throws.", []), "Player in a red jersey throws.");
});

test("captions keep the name with the frames it is printed on, and nowhere else", () => {
  const notes = cleanNotes(
    {
      summary: "Promo edit. Peyton Manning talks to players, then Julian Sayin throws.",
      kind: "edit",
      usable_for: ["Julian Sayin throw", "check presentation"],
      text_on_screen: ["AIR-IT-OUT"],
      captions: [
        { name: "Julian Sayin", text: "Julian Sayin QB, Columbus OH", start_frame: 70, end_frame: 68 },
        { name: "Peyton Manning", text: "Peyton Manning Pro Football Legend", start_frame: 4, end_frame: 7 },
        { name: "", text: "no name, dropped", start_frame: 1, end_frame: 2 },
        { name: "Off Sheet", text: "Off Sheet", start_frame: 300, end_frame: 310 },
      ],
      moments: [
        { start_frame: 4, end_frame: 7, what: "Peyton Manning in a white cap smiles." },
        { start_frame: 71, end_frame: 80, what: "Peyton holds a football and talks to players." },
      ],
    },
    100
  )!;
  assert.deepEqual(notes.captions, [
    { name: "Peyton Manning", text: "Peyton Manning Pro Football Legend", start_frame: 4, end_frame: 7 },
    { name: "Julian Sayin", text: "Julian Sayin QB, Columbus OH", start_frame: 68, end_frame: 70 },
  ]);
  assert.equal(notes.summary, "Promo edit. A captioned person talks to players, then a captioned person throws.");
  assert.deepEqual(notes.moments.map((m) => m.what), ["A captioned person in a white cap smiles.", "A captioned person holds a football and talks to players."]);
  assert.deepEqual(notes.usable_for, ["check presentation"]);
  // The caption text itself stays searchable.
  assert.deepEqual(notes.text_on_screen, ["AIR-IT-OUT", "Peyton Manning Pro Football Legend", "Julian Sayin QB, Columbus OH"]);
  assert.ok(searchText(notes).includes("Julian Sayin QB, Columbus OH"));
  assert.equal(captionLine(notes.captions[1]), 'Caption on screen: "Julian Sayin QB, Columbus OH"');
});
