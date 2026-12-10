// ============================================================
// What one post asks of the athlete — per campaign, not hard-wired.
//
// Until now every posting page asked for the Cane's set: an Instagram link
// and ad code, a Story screenshot, a TikTok link and Spark code, and an X
// link. A post only counted as Posted (the payment trigger) once all of them
// were in. Other campaigns ask for less — LICK Energy's athletes post on
// Instagram as a collab with the brand and repost LICK's TikTok, with no X
// post and no ad codes.
//
// So each deliverable in posting_campaigns.deliverables now says what it
// needs, and this file turns that into one answer used by BOTH the athlete
// page (which steps to show) and the server (when a post counts as Posted).
//
//   platforms  (already on every deliverable)
//              instagram_reel / instagram_feed → the Instagram step
//              instagram_story                 → the Story screenshot step
//              tiktok                          → the TikTok step
//              x                               → the X step
//   ad_codes   which platforms also need a code. Left out = Instagram and
//              TikTok, so campaigns set up before this keep their rules.
//   collab     true = the athlete invites the brand as a collaborator on
//              Instagram (instead of the paid-partnership label).
//   tiktok     "post" (default): post your own TikTok.
//              "repost": repost the brand's TikTok once it tags you, the
//              same day, then paste the link to the video you reposted.
//   story_link a link-sticker URL to add on the Story, if the brand has one.
//
// Pure: no server imports, so the page and the server share it.
// ============================================================

export type StepId = 'instagram' | 'story' | 'tiktok' | 'x';

export type DeliverableSteps = {
  platforms?: string[] | null;
  ad_codes?: string[] | null;
  collab?: boolean | null;
  tiktok?: string | null;
  story_link?: string | null;
};

export type PostRequirements = {
  /** The link/screenshot steps this post has, in page order. */
  steps: StepId[];
  /** Platforms whose step also needs an ad / Spark code. */
  codes: { instagram: boolean; tiktok: boolean };
  /** Invite the brand as an Instagram collaborator. */
  collab: boolean;
  tiktokMode: 'post' | 'repost';
  storyLink: string | null;
};

const ORDER: StepId[] = ['instagram', 'story', 'tiktok', 'x'];

function stepFor(platform: string): StepId | null {
  if (platform === 'instagram_reel' || platform === 'instagram_feed' || platform === 'instagram') return 'instagram';
  if (platform === 'instagram_story' || platform === 'story') return 'story';
  if (platform === 'tiktok') return 'tiktok';
  if (platform === 'x' || platform === 'twitter') return 'x';
  return null;
}

/** Only http(s) links may become a link sticker; anything else is dropped. */
function safeLink(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const u = new URL(value.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * The steps one post needs. No deliverable (or no platforms on it) falls back
 * on the full Cane's set, so nothing set up earlier changes.
 */
export function requirementsFor(deliverable: DeliverableSteps | null | undefined): PostRequirements {
  const listed = (deliverable?.platforms ?? [])
    .map((p) => stepFor(String(p)))
    .filter((s): s is StepId => s !== null);
  const steps = listed.length ? ORDER.filter((s) => listed.includes(s)) : [...ORDER];

  const codeList = Array.isArray(deliverable?.ad_codes) ? deliverable!.ad_codes!.map(String) : null;
  const wantsCode = (p: 'instagram' | 'tiktok') => (codeList ? codeList.includes(p) : true);

  const tiktokMode = deliverable?.tiktok === 'repost' ? 'repost' : 'post';
  return {
    steps,
    codes: {
      instagram: steps.includes('instagram') && wantsCode('instagram'),
      // A repost is the brand's video, so there is nothing of the athlete's to code.
      tiktok: steps.includes('tiktok') && tiktokMode === 'post' && wantsCode('tiktok'),
    },
    collab: deliverable?.collab === true,
    tiktokMode,
    storyLink: safeLink(deliverable?.story_link),
  };
}

/** What the athlete has sent for one post so far. */
export type PostProgress = {
  links: Partial<Record<'instagram' | 'tiktok' | 'x', boolean>>;
  codes: Partial<Record<'instagram' | 'tiktok', boolean>>;
  story: boolean;
};

/** Is one step finished? A step that needs a code is done only once the code is in too. */
export function stepDone(req: PostRequirements, step: StepId, have: PostProgress): boolean {
  if (step === 'story') return have.story;
  if (!have.links[step]) return false;
  if (step === 'instagram' && req.codes.instagram) return !!have.codes.instagram;
  if (step === 'tiktok' && req.codes.tiktok) return !!have.codes.tiktok;
  return true;
}

/** Every step this post asks for is in: the post counts as Posted. */
export function allStepsDone(req: PostRequirements, have: PostProgress): boolean {
  return req.steps.length > 0 && req.steps.every((s) => stepDone(req, s, have));
}
