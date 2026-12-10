// ============================================================
// Per-campaign posting steps. Cane's keeps every step it had; LICK asks for
// Instagram (as a collab), a Story screenshot and a TikTok repost — no X,
// no ad codes.
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { allStepsDone, requirementsFor, stepDone } from "./post-requirements.ts";

const CANES_REEL = {
  key: "reel",
  platforms: ["instagram_reel", "instagram_story", "tiktok", "x"],
};

const LICK_REEL = {
  key: "reel",
  platforms: ["instagram_reel", "instagram_story", "tiktok"],
  ad_codes: [],
  collab: true,
  tiktok: "repost",
  story_link: "https://bit.ly/4uguAqI",
};

const LICK_FEED = {
  key: "feed",
  platforms: ["instagram_feed"],
  ad_codes: [],
  collab: true,
};

test("Cane's keeps all four steps and both codes", () => {
  const r = requirementsFor(CANES_REEL);
  assert.deepEqual(r.steps, ["instagram", "story", "tiktok", "x"]);
  assert.deepEqual(r.codes, { instagram: true, tiktok: true });
  assert.equal(r.collab, false);
  assert.equal(r.tiktokMode, "post");
});

test("no deliverable at all falls back on the full Cane's set", () => {
  const r = requirementsFor(null);
  assert.deepEqual(r.steps, ["instagram", "story", "tiktok", "x"]);
  assert.deepEqual(r.codes, { instagram: true, tiktok: true });
});

test("LICK Reel: Instagram collab, Story, TikTok repost; no X, no codes", () => {
  const r = requirementsFor(LICK_REEL);
  assert.deepEqual(r.steps, ["instagram", "story", "tiktok"]);
  assert.deepEqual(r.codes, { instagram: false, tiktok: false });
  assert.equal(r.collab, true);
  assert.equal(r.tiktokMode, "repost");
  assert.equal(r.storyLink, "https://bit.ly/4uguAqI");
});

test("LICK carousel is Instagram only", () => {
  assert.deepEqual(requirementsFor(LICK_FEED).steps, ["instagram"]);
});

test("a TikTok repost never asks for a Spark code, even if codes are listed", () => {
  const r = requirementsFor({ ...LICK_REEL, ad_codes: ["instagram", "tiktok"] });
  assert.deepEqual(r.codes, { instagram: true, tiktok: false });
});

test("a link sticker must be a web link", () => {
  assert.equal(requirementsFor({ ...LICK_REEL, story_link: "javascript:alert(1)" }).storyLink, null);
});

test("LICK Reel counts as Posted with three things in, Cane's still needs all six", () => {
  const lickHave = { links: { instagram: true, tiktok: true }, codes: {}, story: true };
  assert.equal(allStepsDone(requirementsFor(LICK_REEL), lickHave), true);
  assert.equal(allStepsDone(requirementsFor(CANES_REEL), lickHave), false);

  const canesHave = {
    links: { instagram: true, tiktok: true, x: true },
    codes: { instagram: true, tiktok: true },
    story: true,
  };
  assert.equal(allStepsDone(requirementsFor(CANES_REEL), canesHave), true);
});

test("a Cane's step that needs a code waits for it", () => {
  const r = requirementsFor(CANES_REEL);
  assert.equal(stepDone(r, "instagram", { links: { instagram: true }, codes: {}, story: false }), false);
  assert.equal(stepDone(r, "instagram", { links: { instagram: true }, codes: { instagram: true }, story: false }), true);
});

test("LICK carousel is Posted as soon as its Instagram link is in", () => {
  const r = requirementsFor(LICK_FEED);
  assert.equal(allStepsDone(r, { links: {}, codes: {}, story: false }), false);
  assert.equal(allStepsDone(r, { links: { instagram: true }, codes: {}, story: false }), true);
});
