// ============================================================
// Submission file names follow the Drive naming standard (2026-12-09):
//   {Athlete} {Photo|Reel} {NN} - {Brand} {Campaign} {Year} - v0.ext
// Example campaign: Drink Lick "NIL Texas", created 2026.
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { athleteFullName, assetKindFor, campaignContext, contentFileName, highestIndex, nameCase } from "./content-file-names.ts";

test("the full name for a LICK submission", () => {
  const name = contentFileName({
    athlete: athleteFullName("amani", "BARTLETT"),
    asset: "Reel",
    index: 1,
    context: campaignContext("Drink Lick", "NIL Texas", 2026),
    ext: ".mov",
  });
  assert.equal(name, "Amani Bartlett Reel 01 - Drink Lick NIL Texas 2026 - v0.mov");
});

test("name casing keeps initials and mixed case, fixes all-lower and shouted names", () => {
  assert.equal(nameCase("kj"), "Kj");
  assert.equal(nameCase("KJ"), "KJ");
  assert.equal(nameCase("PEYTON"), "Peyton");
  assert.equal(nameCase("McDonald"), "McDonald");
  assert.equal(nameCase("o'brien"), "O'Brien");
  assert.equal(nameCase("mary-jane"), "Mary-Jane");
  assert.equal(athleteFullName("  ", ""), "Athlete");
});

test("brand and year aren't repeated when the campaign name already has them", () => {
  assert.equal(campaignContext("Raising Cane's", "Holiday Bikes 2026", 2026), "Raising Cane's Holiday Bikes 2026");
  assert.equal(campaignContext("Drink Lick", "Drink Lick Texas", 2026), "Drink Lick Texas 2026");
  assert.equal(campaignContext(null, "NIL Texas", null), "NIL Texas");
});

test("characters that would break a file name are dropped", () => {
  assert.equal(campaignContext("Brand/Co", 'Fall: "Launch"', 2026), "Brand Co Fall Launch 2026");
});

test("photos and videos are told apart by type, then by extension", () => {
  assert.equal(assetKindFor("video/quicktime", "IMG_1.MOV"), "Reel");
  assert.equal(assetKindFor("", "clip.mp4"), "Reel");
  assert.equal(assetKindFor("image/heic", "IMG_2.HEIC"), "Photo");
});

test("numbering continues per asset, ignoring old-style names and other athletes", () => {
  const existing = [
    "Peyton_Jula_01.jpeg",
    "Peyton Jula Photo 01 - Drink Lick NIL Texas 2026 - v0.jpeg",
    "Peyton Jula Photo 02 - Drink Lick NIL Texas 2026 - v1.jpeg",
    "Peyton Jula Reel 01 - Drink Lick NIL Texas 2026 - v0.mov",
    "Amani Bartlett Photo 07 - Drink Lick NIL Texas 2026 - v0.jpg",
  ];
  assert.equal(highestIndex(existing, "Peyton Jula", "Photo"), 2);
  assert.equal(highestIndex(existing, "peyton jula", "Reel"), 1);
  assert.equal(highestIndex(existing, "KJ Lacey", "Photo"), 0);
});

test("a HEIC v0 converts to a .jpg name the same way the route does it", () => {
  const heic = contentFileName({ athlete: "KJ Lacey", asset: "Photo", index: 3, context: "Drink Lick NIL Texas 2026", ext: ".heic" });
  assert.equal(heic.replace(/\.(heic|heif)$/i, "") + ".jpg", "KJ Lacey Photo 03 - Drink Lick NIL Texas 2026 - v0.jpg");
});
