// ============================================================
// Submissions link the athlete's folder on the INTERNAL sheet (2026-12-09).
//
// Fixture mirrors the real Drink Lick "NIL Texas" INTERNAL sheet's Athlete List
// tab: header on row 1, tier label rows mixed in, staff-filled "X's Content"
// cells on some rows, and handles typed with odd capitalisation. Only the
// columns this logic reads are kept (no pay, address or follower data).
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { planInternalSheetLink, normalizeHandle, columnLetter } from "./internal-sheet-plan.ts";

const URL = "https://drive.google.com/drive/folders/FOLDER123";

const ROWS: string[][] = [
  [" FName", " LName", " IG Username", "Content", "IG Feed Link", "IG Reel Link", "Posting Window"],
  ["Tier 1 athletes (Choose 1-2)"],
  ["KJ", "LACEY", "_.thatkidkj._", "KJ's Content", "", "", "Wave 1: Dec 7–18"],
  ["AMANI", "BARTLETT", "mani_dollaz", "", "", "", "Wave 1: Dec 7–18"],
  ["Tier 2-3 athletes (Choose 30-40)"],
  ["JESSE", "NATE", "Jesse.natale", "", "", "", "Wave 2: Jan 2–8"],
  ["AVERY", "BROWN", "averybrown_315"],
  [],
  ["DONOVAN", "BROOKS", "curly_don"],
];

test("writes a link on the athlete's own row, in the Content column", () => {
  const plan = planInternalSheetLink(ROWS, { igHandle: "mani_dollaz", firstName: "amani", folderUrl: URL });
  assert.deepEqual(plan, {
    kind: "write",
    rowNumber: 4,
    column: "D",
    value: `=HYPERLINK("${URL}","Amani's Content")`,
  });
});

test("never overwrites a Content cell staff already filled", () => {
  const plan = planInternalSheetLink(ROWS, { igHandle: "_.thatkidkj._", firstName: "KJ", folderUrl: URL });
  assert.deepEqual(plan, { kind: "skip", reason: "already_filled", rowNumber: 3 });
});

test("matches handles regardless of capitals, @ or a pasted profile URL", () => {
  for (const typed of ["jesse.natale", "@Jesse.Natale", "https://www.instagram.com/jesse.natale/?hl=en"]) {
    const plan = planInternalSheetLink(ROWS, { igHandle: typed, firstName: "Jesse", folderUrl: URL });
    assert.equal(plan.kind, "write", typed);
    assert.equal(plan.kind === "write" && plan.rowNumber, 6, typed);
  }
});

test("fills a short row whose Content cell is missing entirely", () => {
  const plan = planInternalSheetLink(ROWS, { igHandle: "averybrown_315", firstName: "Avery", folderUrl: URL });
  assert.equal(plan.kind, "write");
  assert.equal(plan.kind === "write" && plan.rowNumber, 7);
});

test("never adds a row for someone not on the roster", () => {
  const plan = planInternalSheetLink(ROWS, { igHandle: "not_on_sheet", firstName: "X", folderUrl: URL });
  assert.deepEqual(plan, { kind: "skip", reason: "no_row" });
});

test("does nothing on a sheet without IG Username + Content headers", () => {
  const plan = planInternalSheetLink([["Name", "Handle"], ["A", "a"]], { igHandle: "a", firstName: "A", folderUrl: URL });
  assert.deepEqual(plan, { kind: "skip", reason: "no_header" });
});

test("label rows are never matched as athletes", () => {
  const plan = planInternalSheetLink(ROWS, { igHandle: "Tier 1 athletes (Choose 1-2)", firstName: "x", folderUrl: URL });
  assert.equal(plan.kind, "skip");
});

test("helpers", () => {
  assert.equal(normalizeHandle(" @Foo.Bar/ "), "foo.bar");
  assert.equal(columnLetter(0), "A");
  assert.equal(columnLetter(3), "D");
  assert.equal(columnLetter(26), "AA");
});
