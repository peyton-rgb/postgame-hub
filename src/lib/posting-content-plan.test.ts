// Approved content fills an athlete's posting page on its own (2026-12-15).
// File names mirror what the Hub submission form writes for Drink Lick.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  pickContent,
  newestVersions,
  versionOf,
  isChecked,
  isSkippedFolder,
  folderIdFromLink,
  parseSheetDate,
  type FolderFile,
} from "./posting-content-plan.ts";

const f = (name: string, mimeType: string, modifiedTime = "2026-12-14T18:00:00Z"): FolderFile => ({
  id: name,
  name,
  mimeType,
  modifiedTime,
});
const photo = (n: string, v = 0) => f(`Arlette Hernandez Photo ${n} - Drink Lick NIL Texas 2026 - v${v}.jpeg`, "image/jpeg");
const reel = (n: string, v = 0) => f(`Arlette Hernandez Reel ${n} - Drink Lick NIL Texas 2026 - v${v}.mov`, "video/quicktime");

test("one video and four photos: all attach, cover is photo 2 (never slide 1)", () => {
  const pick = pickContent([photo("04"), photo("02"), reel("01"), photo("01"), photo("03")]);
  assert.equal(pick.video?.name, reel("01").name);
  assert.deepEqual(pick.photos.map((p) => p.name), [photo("01"), photo("02"), photo("03"), photo("04")].map((p) => p.name));
  assert.equal(pick.cover?.name, photo("02").name);
  assert.notEqual(pick.cover?.name, pick.photos[0].name);
  assert.equal(pick.extraPhotos, 0);
});

test("a video with no photos attaches the video and leaves the cover empty", () => {
  const pick = pickContent([reel("01")]);
  assert.ok(pick.video);
  assert.equal(pick.cover, null);
  assert.deepEqual(pick.photos, []);
});

test("two different videos: no video is picked, a person decides", () => {
  const pick = pickContent([reel("01"), reel("02")]);
  assert.equal(pick.video, null);
  assert.equal(pick.videoProblem, "more_than_one");
});

test("a re-edit replaces its older version instead of counting as a second video", () => {
  const pick = pickContent([reel("01", 0), reel("01", 2), reel("01", 1)]);
  assert.equal(pick.video?.name, reel("01", 2).name);
});

test("more than five photos: first five by name, the rest are counted", () => {
  const pick = pickContent(["01", "02", "03", "04", "05", "06", "07"].map((n) => photo(n)));
  assert.equal(pick.photos.length, 5);
  assert.equal(pick.extraPhotos, 2);
});

test("no video at all is reported", () => {
  assert.equal(pickContent([photo("01")]).videoProblem, "none_found");
});

test("versionOf reads the trailing version and ignores files without one", () => {
  assert.deepEqual(versionOf("KJ Lacey Reel 01 - LICK - v3.mp4"), { key: "kj lacey reel 01 - lick", version: 3 });
  assert.deepEqual(versionOf("IMG_2233.jpeg"), { key: "img_2233", version: 0 });
});

test("newestVersions breaks a version tie on the most recent change", () => {
  const a = f("Clip - v1.mov", "video/quicktime", "2026-12-10T00:00:00Z");
  const b = { ...f("Clip - v1.mov", "video/quicktime", "2026-12-12T00:00:00Z"), id: "newer" };
  assert.equal(newestVersions([a, b])[0].id, "newer");
});

test("checkbox and folder-link readers", () => {
  assert.equal(isChecked("TRUE"), true);
  assert.equal(isChecked("FALSE"), false);
  assert.equal(isChecked(""), false);
  assert.equal(folderIdFromLink("https://drive.google.com/drive/folders/18sYgGQmjscsbflySpVnYHH393m7zYli3?usp=sharing"), "18sYgGQmjscsbflySpVnYHH393m7zYli3");
  assert.equal(folderIdFromLink("Arlette's Content"), null);
});

test("sheet dates, written the way Dom writes them", () => {
  const today = new Date("2026-12-15T16:00:00Z");
  assert.deepEqual(parseSheetDate("12/27 @ 11 am CST", today), { date: "2026-12-27", label: "Sun, Dec 27 · 11am CST" });
  assert.deepEqual(parseSheetDate("12/13 @ 11am CST", today), { date: "2026-12-13", label: "Sun, Dec 13 · 11am CST" });
  assert.deepEqual(parseSheetDate("12/28", today), { date: "2026-12-28", label: "Mon, Dec 28" });
  assert.deepEqual(parseSheetDate("1/5", today), { date: "2027-01-05", label: "Tue, Jan 5" });
  assert.equal(parseSheetDate("", today), null);
  assert.equal(parseSheetDate("TBD", today), null);
  assert.equal(parseSheetDate("2/30", today), null);
});

test("folders of old cuts are skipped; normal folders are not", () => {
  for (const n of ["Old - Do NOT Use", "old", "OLD CUTS", "Archive", "Archived", "Unused", "Do not use", "Don't use"]) {
    assert.equal(isSkippedFolder(n), true, n);
  }
  for (const n of ["Video", "Photos", "Golden hour", "Bold shots", "Reels"]) {
    assert.equal(isSkippedFolder(n), false, n);
  }
});
