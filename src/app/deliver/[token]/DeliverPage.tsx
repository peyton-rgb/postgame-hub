'use client';

// ============================================================
// /deliver/[token] — the athlete page: one job per screen
//
// TWO SCREENS behind one link (approved boards 7, 8, 9):
//
//   HOME   a greeting, one headline about the active post, a hero card with
//          ONE orange button, then "Coming up" and "Done" as compact rows.
//   POST   the six steps as a list where only one is open at a time. The
//          open step has exactly one orange button; pressing it does the
//          action and opens the next step (board 10): save the files, copy
//          the caption, then Instagram, the Story (screenshot), TikTok and X.
//          A post is Posted — the payment trigger — only when all four places
//          are in; the server decides that (maybeMarkPosted).
//
// Everything the page did before still works: Web Share into Photos (now for
// the Reel's two files too), the one-file-at-a-time download fallback, Save
// all photos, copy caption, copy tag (kept only where a caption lacks the
// tag), the Instagram / TikTok toggle, the screenshot walkthrough, Send link
// (URL checks, no overwrite — both server-side), the pending "on its way"
// slots, the conditional date, the posted state and the help box.
//
// Steps 1–2 are ticked in the athlete's browser only (localStorage, same keys
// as before: pg-deliver:<token>:<postId>). Steps 3–6 are done when the SERVER
// has the link or screenshot: POST /api/deliver/[token]/link and
// …/story-screenshot answer with the whole view, and the page re-renders
// from it.
//
// DATES. intended_post_date is a plain calendar date. "Today", "in N days"
// and "due today" are worked out in the athlete's browser against their own
// calendar, after the page mounts — never on the server, whose UTC clock is
// already on tomorrow during a Florida evening. A post with no date counts as
// undated even when its label holds placeholder text ("TBD").
// ============================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DeliverPost, DeliverView } from '@/lib/deliver-package';
import { checkAdCode, checkPlatformLink, type CodePlatform, type Platform } from '@/lib/post-link';
import { requirementsFor, stepDone, type PostRequirements, type StepId } from '@/lib/post-requirements';

// --- walkthrough.json (public/posting/walkthroughs/<key>/) -----------------

type Highlight = { tag?: string; x: number; y: number; w: number; h: number; label: string };
type WalkStep = { n: number; image: string; caption_html: string; caption_plain?: string; highlights?: Highlight[] };
type Walkthrough = {
  key: string;
  platform: string;
  phases: { title: string; from_step: number; to_step: number }[];
  steps: WalkStep[];
  quick_steps?: Record<string, string[]>;
  /** A screen recording of the whole walkthrough. When set, "Walk me through it" plays it. */
  video?: string;
  poster?: string;
};

// How-to videos for the ad code boxes. Generic: they name no campaign.
const HOWTO: Record<CodePlatform, { src: string; poster: string; label: string }> = {
  instagram: {
    src: '/posting/howto/instagram-ad-code.mp4',
    poster: '/posting/howto/instagram-ad-code.jpg',
    label: 'How to get your ad code',
  },
  tiktok: {
    src: '/posting/howto/tiktok-spark-code.mp4',
    poster: '/posting/howto/tiktok-spark-code.jpg',
    label: 'How to get your Spark code',
  },
};
const VIDEO_FILE = /^[a-z0-9-]{1,80}\.(mp4|jpg)$/;

const WALKTHROUGH_KEY = /^[a-z0-9-]{1,80}$/;
// The walkthrough was shot on the Cane's campaign; its copy names this handle.
const SHOT_HANDLE = 'raisingcanes';

const TASK_COUNT = 6;

// --- helpers ---------------------------------------------------------------

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

// Fallback quick steps, used only when a platform has none in its
// walkthrough.json (Feed today). `who` is already HTML-escaped.
// WORDING UNCHANGED from the shipped page.
function fallbackQuickSteps(platform: string, who: string): string[] {
  if (platform === 'instagram_feed') {
    return [
      'Tap <b>+</b> → <b>Post</b>.',
      'Tap <b>Select multiple</b>, then tap your photos <b>in the order shown above</b>.',
      'Tap <b>Next</b>, then paste your caption.',
      `Tap <b>Tag people</b> → add <b>${who}</b>.`,
      `<b>More options</b> → <b>Partnership label &amp; ads</b> → switch on → add <b>${who}</b>. It'll say <i>Pending</i> — that's fine.`,
      'Tap <b>Share</b>.',
    ];
  }
  if (platform === 'tiktok') {
    return [
      'Tap <b>+</b> → <b>Upload</b> → pick the video → <b>Next</b>.',
      'Tap <b>Edit cover</b> → <b>Upload</b> → pick the cover photo → <b>Save</b>.',
      `Paste your caption. Type <b>@${who}</b> in it so the tag links.`,
      '<b>More</b> → <b>Content disclosure and ads</b> → switch on <b>Disclose commercial content</b> → check <b>Branded content</b>.',
      'Tap <b>Post</b>.',
    ];
  }
  return [
    'Tap <b>+</b> → <b>Reel</b> → pick the video → <b>Next</b>.',
    'Tap <b>Edit cover</b> → <b>Add from camera roll</b> → pick the cover photo.',
    `Tap <b>Tag people</b> → add <b>${who}</b>. Paste your caption.`,
    `<b>More options</b> → <b>Partnership label &amp; ads</b> → switch on → add <b>${who}</b>. It'll say <i>Pending</i> — that's fine.`,
    'Tap <b>Share</b>.',
  ];
}

// Supabase public objects download (instead of opening) with ?download=name.
function downloadHref(url: string, filename: string): string {
  try {
    const u = new URL(url);
    if (u.pathname.includes('/storage/v1/object/public/')) {
      u.searchParams.set('download', filename);
      return u.toString();
    }
  } catch {
    /* fall through */
  }
  return url;
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'post';
}
function extOf(url: string): string {
  return /\.([a-z0-9]{2,5})(?:$|\?)/i.exec(new URL(url, 'https://x').pathname)?.[1] ?? '';
}
function fileName(athlete: string, kind: string, url: string): string {
  const ext = extOf(url);
  return ext ? `${slugify(athlete)}-${kind}.${ext}` : `${slugify(athlete)}-${kind}`;
}
function photoName(athlete: string, index: number, url: string): string {
  const ext = extOf(url);
  const base = `${slugify(athlete)}-photo-${index + 1}`;
  return ext ? `${base}.${ext}` : base;
}

async function copyText(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    /* fall back below */
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } catch {
    /* nothing else to try */
  }
  document.body.removeChild(ta);
}

function readTicks(key: string): boolean[] {
  try {
    const raw = window.localStorage.getItem(key);
    const arr = raw ? JSON.parse(raw) : null;
    if (Array.isArray(arr)) return Array.from({ length: TASK_COUNT }, (_, i) => arr[i] === true);
  } catch {
    /* private mode or cleared storage */
  }
  return Array(TASK_COUNT).fill(false);
}
function writeTicks(key: string, ticks: boolean[]) {
  try {
    window.localStorage.setItem(key, JSON.stringify(ticks));
  } catch {
    /* not critical */
  }
}

type NamedFile = { url: string; name: string };

/**
 * Save several files at once — a Feed carousel, or a Reel's video + cover.
 *
 * On a phone the Web Share API with files hands them to the share sheet, so
 * iOS can "Save Images" straight into Photos — the only way into the camera
 * roll from a browser. Everywhere else (or if sharing fails) each file
 * downloads on its own, one after another. Never a zip: a phone can't open one.
 */
async function saveFiles(
  files: NamedFile[],
  opts: { downloadFallback: boolean } = { downloadFallback: true }
): Promise<'shared' | 'downloaded' | 'cancelled' | 'unavailable' | 'failed'> {
  if (typeof navigator !== 'undefined' && navigator.canShare && navigator.share) {
    try {
      const blobs = await Promise.all(
        files.map(async ({ url, name }) => {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`fetch ${res.status}`);
          const blob = await res.blob();
          return new File([blob], name, { type: blob.type || 'application/octet-stream' });
        })
      );
      if (navigator.canShare({ files: blobs })) {
        await navigator.share({ files: blobs });
        return 'shared';
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled';
      /* otherwise fall through to downloads */
    }
  }
  // The Reel asks for no automatic fallback: its fallback is the per-file
  // links the athlete taps (see saveStepFiles), which browsers never block.
  if (!opts.downloadFallback) return 'unavailable';
  try {
    files.forEach(({ url, name }, i) => {
      setTimeout(() => {
        const a = document.createElement('a');
        a.href = downloadHref(url, name);
        a.download = name;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }, i * 350);
    });
    return 'downloaded';
  } catch {
    return 'failed';
  }
}

// --- dates (always the athlete's own calendar) ------------------------------

/** Today as 'YYYY-MM-DD' in the browser's local time. */
function localToday(): string {
  const n = new Date();
  const p = (x: number) => String(x).padStart(2, '0');
  return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
}

/** Whole days from `today` to a plain calendar date. Both are Y-M-D strings. */
function daysBetween(today: string, iso: string | null): number | null {
  const a = /^(\d{4})-(\d{2})-(\d{2})/.exec(today);
  const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!a || !b) return null;
  return Math.round((Date.UTC(+b[1], +b[2] - 1, +b[3]) - Date.UTC(+a[1], +a[2] - 1, +a[3])) / 86400000);
}

// --- post facts ------------------------------------------------------------

// Posted = every place this post's campaign asks for is in (the server sets status 'posted' then).
// An Instagram link alone is not Posted any more.
const isPosted = (p: DeliverPost) => p.status === 'posted';
const isFeed = (p: DeliverPost) => p.deliverableKey === 'feed';
/** "Reel" / "Feed post" — for "Your Reel", "Your Feed post's link". */
const shortLabel = (p: DeliverPost) => (isFeed(p) ? p.label ?? 'Feed post' : 'Reel');
/** "Reel + cover" / "Feed post" — the post's title on cards. */
const cardLabel = (p: DeliverPost) => (isFeed(p) ? p.label ?? 'Feed post' : 'Reel + cover');
/** A post is undated when it has no date — whatever placeholder its label holds. */
const hasDate = (p: DeliverPost) => !!p.date;


// --- icons -----------------------------------------------------------------

const CHECK = (
  <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3 8.5l3.2 3.2L13 5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const CHEVRON = (
  <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M6 3l5 5-5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const BACK = (
  <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M10 3L5 8l5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const DOWNLOAD = (
  <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M8 2.5v8M4.5 7.5L8 11l3.5-3.5M3 13.5h10" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const COPY = (
  <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="5" y="5" width="8.5" height="8.5" rx="2" stroke="currentColor" strokeWidth="1.6" />
    <path d="M3 10.5V4a1.5 1.5 0 011.5-1.5H11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);


// Highlight boxes are positioned in % of the image, so until the image has
// loaded they would collapse into thin lines across a zero-height box.
// Boxes only: the floating tag labels overflowed the image and got clipped
// on a phone, so their words are shown under the image instead (ShotViewer).
function Shot({ step, base, eager }: { step: WalkStep; base: string; eager: boolean }) {
  const [ready, setReady] = useState(false);
  const imgRef = useCallback((img: HTMLImageElement | null) => {
    if (img?.complete && img.naturalWidth > 0) setReady(true);
  }, []);
  return (
    <div className="shot">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={imgRef}
        src={`${base}/${step.image}`}
        alt=""
        loading={eager ? 'eager' : 'lazy'}
        onLoad={() => setReady(true)}
      />
      {ready &&
        (step.highlights ?? []).map((h, i) => (
          <span
            key={i}
            className="hl"
            aria-hidden="true"
            style={{ left: `${h.x}%`, top: `${h.y}%`, width: `${h.w}%`, height: `${h.h}%` }}
          />
        ))}
    </div>
  );
}

// A highlight label is worth showing under the caption only if it says
// something the caption doesn't: "Your video", "Pending is fine" — not
// "Tap Share" under "Check it over, then tap Share."
function extraLabels(step: WalkStep): string[] {
  const plain = (step.caption_plain ?? step.caption_html.replace(/<[^>]+>/g, '')).toLowerCase();
  return (step.highlights ?? [])
    .map((h) => h.label.trim())
    .filter((label) => {
      const core = label.toLowerCase().replace(/^tap\s+/, '').replace(/[.!]$/, '');
      return core && !plain.includes(core);
    });
}

/**
 * A screen-recorded how-to. Starts playing when it opens (the recordings have
 * no sound), with the normal controls so an athlete can pause or scrub back.
 */
function HowToVideo({ src, poster, title }: { src: string; poster?: string; title: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    ref.current?.play().catch(() => {
      /* autoplay refused: the controls are there */
    });
  }, []);
  return (
    <video
      ref={ref}
      className="howto"
      src={src}
      poster={poster}
      controls
      playsInline
      muted
      preload="metadata"
      aria-label={title}
    />
  );
}

/** "Watch how" toggle for an ad code box. */
function HowToToggle({ platform }: { platform: CodePlatform }) {
  const [open, setOpen] = useState(false);
  const h = HOWTO[platform];
  return (
    <>
      <button type="button" className="howto-card" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="howto-tplay" aria-hidden="true">
          <svg width="14" height="16" viewBox="0 0 10 12"><path d="M1.5 1l7.5 5-7.5 5z" fill="currentColor" /></svg>
        </span>
        <span className="howto-t">
          <span className="howto-h">{h.label}</span>
          <span className="howto-s">{open ? 'Hide video' : 'Watch now'}</span>
        </span>
      </button>
      {open && <HowToVideo src={h.src} poster={h.poster} title={h.label} />}
    </>
  );
}

/**
 * The walkthrough, one screenshot at a time.
 *
 * A scroll-snap strip (so a swipe works natively) driven by Back / Next.
 * The step being looked at is remembered per post in localStorage, so
 * switching platforms and back — which unmounts this — returns to it.
 * The current and next images load eagerly; the rest stay lazy.
 */
function ShotViewer({
  walk,
  base,
  personalise,
  storageKey,
  onClose,
}: {
  walk: Walkthrough;
  base: string;
  personalise: (html: string) => string;
  storageKey: string;
  onClose: () => void;
}) {
  const steps = useMemo(() => walk.steps.slice().sort((a, b) => a.n - b.n), [walk.steps]);
  const phaseOf = (n: number) => walk.phases.find((p) => n >= p.from_step && n <= p.to_step)?.title ?? '';
  const total = steps.length;
  const trackRef = useRef<HTMLDivElement>(null);

  const [idx, setIdx] = useState(() => {
    try {
      const v = Number(window.localStorage.getItem(storageKey));
      return Number.isInteger(v) && v >= 0 && v < total ? v : 0;
    } catch {
      return 0;
    }
  });

  // Jump (no animation) to the remembered step once the strip has a width.
  useEffect(() => {
    const t = trackRef.current;
    if (t) t.scrollLeft = idx * t.clientWidth;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey, String(idx));
    } catch {
      /* not critical */
    }
  }, [idx, storageKey]);

  // Back / Next scroll the strip smoothly; while that runs, the scroll
  // events pass through every in-between position, so they are ignored until
  // the strip arrives. A swipe updates idx only once scrolling has settled —
  // reading it mid-flight would drag idx back and make a quick second tap
  // land on the wrong step.
  const targetRef = useRef<number | null>(null);
  const settleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (settleRef.current) clearTimeout(settleRef.current);
  }, []);

  const onScroll = () => {
    const t = trackRef.current;
    if (!t || !t.clientWidth) return;
    if (targetRef.current !== null) {
      if (Math.abs(t.scrollLeft - targetRef.current * t.clientWidth) > 2) return;
      targetRef.current = null; // arrived
      return;
    }
    if (settleRef.current) clearTimeout(settleRef.current);
    settleRef.current = setTimeout(() => {
      const i = Math.round(t.scrollLeft / t.clientWidth);
      if (i >= 0 && i < total) setIdx(i);
    }, 90);
  };

  const go = (i: number) => {
    const t = trackRef.current;
    if (i < 0 || i >= total) return;
    setIdx(i);
    if (!t) return;
    targetRef.current = i;
    t.scrollTo({ left: i * t.clientWidth, behavior: 'smooth' });
    // If a swipe interrupts the animation it never "arrives"; stop ignoring.
    setTimeout(() => {
      if (targetRef.current === i) targetRef.current = null;
    }, 900);
  };

  // The strip is only as tall as the screenshot on show — otherwise every
  // short step would sit above the tallest image's worth of empty space.
  const [trackH, setTrackH] = useState<number | null>(null);
  useEffect(() => {
    const t = trackRef.current;
    const slide = t?.children[idx] as HTMLElement | undefined;
    if (!slide) return;
    const measure = () => setTrackH(slide.offsetHeight || null);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure); // fires again once the image loads
    ro.observe(slide);
    return () => ro.disconnect();
  }, [idx]);

  const step = steps[idx];
  const extras = step ? extraLabels(step) : [];

  return (
    <div className="viewer" role="region" aria-label="Screenshots, one step at a time">
      <div className="vhead" aria-live="polite">
        Step {step?.n ?? idx + 1} of {total}
        {step && phaseOf(step.n) ? ` · ${phaseOf(step.n)}` : ''}
      </div>
      <div
        className="vtrack"
        ref={trackRef}
        onScroll={onScroll}
        style={trackH ? { height: trackH } : undefined}
      >
        {steps.map((s, i) => (
          <div className="vslide" key={s.n} aria-hidden={i !== idx}>
            <Shot step={s} base={base} eager={i === idx || i === idx + 1} />
          </div>
        ))}
      </div>
      {step && (
        <div className="vcap">
          <p dangerouslySetInnerHTML={{ __html: personalise(step.caption_html) }} />
          {extras.map((label, i) => (
            <p className="vlabel" key={i}>
              <span className="swatch" aria-hidden="true" />
              {label}
            </p>
          ))}
        </div>
      )}
      <div className="vnav">
        <button type="button" className="btn ghost" onClick={() => go(idx - 1)} disabled={idx === 0}>
          ‹ Back
        </button>
        <button type="button" className="btn ghost" onClick={() => (idx >= total - 1 ? onClose() : go(idx + 1))}>
          Next ›
        </button>
      </div>
      <p className="note">Screenshots are from the Postgame account. Your app may look slightly different.</p>
    </div>
  );
}


// ============================================================
// HOME — board 7
// ============================================================

/** "FRI, DEC 4" from the plain date; falls back to the label. */
function ticketDate(p: DeliverPost): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(p.date ?? '');
  if (m) {
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d
      .toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
      .toUpperCase();
  }
  return (p.dateLabel ?? 'Date coming soon').toUpperCase();
}

/** The places this post goes (all four for Cane's), and whether each is already in. */
function ticketPlatforms(p: DeliverPost): { name: string; done: boolean }[] {
  const req = p.req ?? requirementsFor(null);
  const have = {
    links: { instagram: !!p.links.instagram, tiktok: !!p.links.tiktok, x: !!p.links.x },
    codes: { instagram: !!p.codes?.instagram, tiktok: !!p.codes?.tiktok },
    story: !!p.storyScreenshot,
  };
  const NAME: Record<StepId, string> = {
    instagram: isFeed(p) ? 'IG Feed' : 'IG Reel',
    story: 'Story Repost',
    tiktok: req.tiktokMode === 'repost' ? 'TikTok Repost' : 'TikTok',
    x: 'X',
  };
  return req.steps.map((st) => ({ name: NAME[st], done: stepDone(req, st, have) }));
}

function Home({
  view,
  activeId,
  onOpen,
}: {
  view: DeliverView;
  activeId: string;
  onOpen: (postId: string) => void;
}) {
  const { athlete, campaign, posts, logos } = view;
  const allDone = posts.length > 0 && posts.every(isPosted);
  const active = allDone ? null : posts.find((p) => p.postId === activeId) ?? null;
  const hero = active ?? posts[posts.length - 1] ?? null;
  const photo = hero ? hero.files.cover ?? hero.files.photos[0]?.url ?? null : null;
  const next = posts.find((p) => !isPosted(p) && p.postId !== active?.postId) ?? null;
  const done = posts.filter(isPosted);
  const started = active ? ticketPlatforms(active).some((x) => x.done) : false;

  const when = (p: DeliverPost) =>
    !hasDate(p)
      ? "We'll text you the date"
      : p.dateConditional
        ? `only if ${athlete.school ?? 'your team'} wins`
        : 'any time that day';

  return (
    <div className="tk">
      <header className="tk-bar">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {logos.postgameOnLight && <img className="tk-pg" src={logos.postgameOnLight} alt="Postgame" />}
        {logos.postgameOnLight && logos.brand && <span className="tk-x">×</span>}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {logos.brand && <img className="tk-brand" src={logos.brand} alt={campaign.brandName ?? ''} />}
      </header>

      <div className="tk-photo">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {photo && <img src={photo} alt="" />}
        <div className="tk-fade" />
        <h1 className="tk-name">{athlete.name}</h1>
      </div>

      {active ? (
        <>
          <section className="tk-ticket">
            <div className="tk-main">
              <div className="tk-date">{ticketDate(active)}</div>
              <div className="tk-sub">
                {cardLabel(active)} · {when(active)}
              </div>
            </div>
            <div className="tk-stub">
              {ticketPlatforms(active).map((x) => (
                <span key={x.name} className={x.done ? 'done' : ''}>
                  {x.done && CHECK}
                  {x.name}
                </span>
              ))}
            </div>
          </section>

          <div className="tk-actions">
            <button type="button" className="tk-go" onClick={() => onOpen(active.postId)}>
              {started ? 'Keep going' : 'Start posting'}
            </button>
            <div className="tk-foot">
              {next ? (
                <button type="button" className="tk-next" onClick={() => onOpen(next.postId)}>
                  Next: {shortLabel(next)} · {next.dateLabel ?? 'date TBD'}
                </button>
              ) : (
                <span />
              )}
              <span>Stuck? Reply to the text</span>
            </div>
          </div>
        </>
      ) : (
        <section className="tk-ticket">
          <div className="tk-main">
            <div className="tk-date">You&apos;re all done</div>
            <div className="tk-sub">Every post is up. Thank you!</div>
          </div>
        </section>
      )}

      {done.length > 0 && (
        <section className="group tk-done">
          <h2 className="gtitle">Done</h2>
          {done.map((p) => (
            <button type="button" className="prow done" key={p.postId} onClick={() => onOpen(p.postId)}>
              <span className="tick">{CHECK}</span>
              <span className="prow-text">
                <span className="prow-t">{cardLabel(p)}</span>
                <span className="prow-s ok">All 4 are up</span>
              </span>
              <span className="chev">{CHEVRON}</span>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}

// ============================================================
// POST — boards 8 and 9
// ============================================================



// ---- one platform's link (steps 3, 5, 6) -----------------------------------

/**
 * A labelled link input with Paste and one orange button. Checks the link for
 * its platform before enabling the button (the server checks again), posts it
 * to /api/deliver/[token]/link, and hands the server's fresh view back up.
 * Once a link is in, it just shows it.
 */
function LinkField({
  token,
  postId,
  platform,
  label,
  placeholder,
  helper,
  buttonLabel,
  saved,
  onSaved,
}: {
  token: string;
  postId: string;
  platform: Platform;
  label: string;
  placeholder: string;
  helper: React.ReactNode;
  buttonLabel: string;
  saved: string | undefined;
  onSaved: (view: DeliverView) => void;
}) {
  const id = `link-${platform}`;
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pasted, setPasted] = useState(false);
  const check = checkPlatformLink(platform, draft);
  useEffect(() => {
    if (!pasted) return;
    const t = setTimeout(() => setPasted(false), 1400);
    return () => clearTimeout(t);
  }, [pasted]);

  if (saved) {
    return (
      <p className="note">
        We have it:{' '}
        <a href={saved} target="_blank" rel="noopener noreferrer">
          {saved}
        </a>
      </p>
    );
  }

  async function paste() {
    try {
      const t = await navigator.clipboard?.readText?.();
      if (t) {
        setDraft(t.trim());
        setError(null);
        setPasted(true);
        return;
      }
    } catch {
      /* permission denied: let them paste by hand */
    }
    document.getElementById(id)?.focus();
  }

  async function send() {
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setSending(true);
    setError(null);
    try {
      const res = await fetch(`/api/deliver/${encodeURIComponent(token)}/link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ postId, platform, url: check.url }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(
          res.status === 409
            ? "We already have this link. Text us if it's wrong."
            : body?.error ?? 'Something went wrong. Please try again.'
        );
        return;
      }
      if (body?.posts) onSaved(body as DeliverView);
    } catch {
      setError('Could not reach us. Check your connection and try again.');
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <label className="flabel" htmlFor={id}>
        {label}
      </label>
      <div className="linkfield">
        <input
          type="url"
          id={id}
          inputMode="url"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={placeholder}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && check.ok && !sending) send();
          }}
        />
        <button type="button" className="btn ghost small" onClick={paste}>
          {pasted ? 'Pasted' : 'Paste'}
        </button>
      </div>
      <p className="note">{helper}</p>
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="btn primary" disabled={!check.ok || sending} onClick={send}>
        {sending ? 'Saving…' : buttonLabel}
      </button>
    </>
  );
}

// ---- one platform's ad code (steps 2 and 4, after the link) -----------------

/**
 * The Instagram ad code / TikTok Spark code box. Shown once that platform's
 * link is saved. Same shape as LinkField: Paste, one orange button, posts to
 * /api/deliver/[token]/code and hands the server's fresh view back up. Once a
 * code is in, it just says so.
 */
function CodeField({
  token,
  postId,
  platform,
  label,
  helper,
  saved,
  onSaved,
}: {
  token: string;
  postId: string;
  platform: CodePlatform;
  label: string;
  helper: React.ReactNode;
  saved: string | undefined;
  onSaved: (view: DeliverView) => void;
}) {
  const id = `code-${platform}`;
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pasted, setPasted] = useState(false);
  const check = checkAdCode(platform, draft);
  useEffect(() => {
    if (!pasted) return;
    const t = setTimeout(() => setPasted(false), 1400);
    return () => clearTimeout(t);
  }, [pasted]);

  if (saved) {
    return (
      <p className="note" style={{ marginTop: 14 }}>
        We have your {platform === 'tiktok' ? 'Spark code' : 'ad code'} ✓
      </p>
    );
  }

  async function paste() {
    try {
      const t = await navigator.clipboard?.readText?.();
      if (t) {
        setDraft(t.trim());
        setError(null);
        setPasted(true);
        return;
      }
    } catch {
      /* permission denied: let them paste by hand */
    }
    document.getElementById(id)?.focus();
  }

  async function send() {
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setSending(true);
    setError(null);
    try {
      const res = await fetch(`/api/deliver/${encodeURIComponent(token)}/code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ postId, platform, code: check.code }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(body?.error ?? 'Something went wrong. Please try again.');
        return;
      }
      if (body?.posts) onSaved(body as DeliverView);
    } catch {
      setError('Could not reach us. Check your connection and try again.');
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="codefield">
      <label className="flabel" htmlFor={id}>
        {label}
      </label>
      <div className="linkfield">
        <input
          type="text"
          id={id}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={platform === 'tiktok' ? '#…' : 'Your ad code'}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && check.ok && !sending) send();
          }}
        />
        <button type="button" className="btn ghost small" onClick={paste}>
          {pasted ? 'Pasted' : 'Paste'}
        </button>
      </div>
      <p className="note">{helper}</p>
      <HowToToggle platform={platform} />
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="btn primary" disabled={!check.ok || sending} onClick={send}>
        {sending ? 'Saving…' : `Save ${platform === 'tiktok' ? 'Spark code' : 'ad code'} · Next`}
      </button>
    </div>
  );
}

// ---- the Story screenshot (step 4) -----------------------------------------

/**
 * Shrink a screenshot before sending it. Vercel refuses request bodies over
 * ~4.5 MB and a phone screenshot can be bigger, so anything the browser can
 * decode is redrawn as a JPEG, longest side 2000px. If it can't be decoded
 * here (e.g. HEIC on a desktop browser) the original goes as-is and the
 * server decides.
 */
async function shrinkScreenshot(file: File): Promise<File> {
  if (file.size < 900 * 1024 && /^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  try {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = url;
      });
      const scale = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
      if (!blob) return file;
      return new File([blob], (file.name || 'story').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return file;
  }
}

function StoryUpload({
  token,
  postId,
  saved,
  onSaved,
}: {
  token: string;
  postId: string;
  saved: string | undefined;
  onSaved: (view: DeliverView) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  if (saved) {
    return (
      <div className="storysaved">
        <a href={saved} target="_blank" rel="noopener noreferrer" className="storythumb">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={saved} alt="Your Story screenshot" />
        </a>
        <p className="note">We have your Story screenshot.</p>
      </div>
    );
  }

  async function send() {
    if (!file) return;
    setSending(true);
    setError(null);
    try {
      const small = await shrinkScreenshot(file);
      const form = new FormData();
      form.append('postId', postId);
      form.append('file', small, small.name);
      const res = await fetch(`/api/deliver/${encodeURIComponent(token)}/story-screenshot`, {
        method: 'POST',
        body: form,
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setError(
          res.status === 409
            ? "We already have your Story screenshot. Text us if it's wrong."
            : res.status === 400 && body?.error
              ? body.error
              : "That didn't upload. Try a smaller screenshot."
        );
        return;
      }
      if (body?.posts) onSaved(body as DeliverView);
    } catch {
      setError("That didn't upload. Try a smaller screenshot.");
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <div className="flabel">Your Story screenshot</div>
      <div className={`storypick${preview ? ' has' : ''}`}>
        {preview ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={preview} alt="The screenshot you picked" />
        ) : (
          <span className="note">No screenshot yet</span>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          setError(null);
          setFile(f);
          setPreview((old) => {
            if (old) URL.revokeObjectURL(old);
            return f ? URL.createObjectURL(f) : null;
          });
        }}
      />
      <button type="button" className="btn ghost" onClick={() => inputRef.current?.click()}>
        {file ? 'Choose a different screenshot' : 'Choose screenshot'}
      </button>
      {error && (
        <p className="err" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="btn primary" disabled={!file || sending} onClick={send}>
        {sending ? 'Sending…' : 'Send screenshot'}
      </button>
    </>
  );
}

// ---- taps for the new platforms --------------------------------------------
// Instagram keeps today's taps word for word (walkthrough.json / fallback).
// `who` is already HTML-escaped.

function storyTaps(feed: boolean, who: string, link: string | null = null, adText = false): string[] {
  return [
    feed ? 'Open the post you just put up.' : 'Open the Reel you just posted.',
    'Tap the <b>paper-plane</b> icon → <b>Add to story</b>.',
    `Add a <b>mention</b> sticker → <b>@${who}</b>.`,
    ...(link ? [`Add a <b>link</b> sticker → paste <b>${esc(link)}</b>.`] : []),
    // No paid-partnership label on a collab post, so the Story says #ad itself.
    ...(adText ? ['Add <b>#ad</b> as text, big enough to read.'] : []),
    'Tap <b>Your story</b>.',
    'Open your Story and take a screenshot of it.',
  ];
}

// Collab campaigns: the brand is invited as a collaborator on the post itself,
// so it shows on the brand's profile too. `who` is already HTML-escaped.
function collabTaps(feed: boolean, who: string): string[] {
  return feed
    ? [
        'Tap <b>+</b> → <b>Post</b>.',
        'Tap <b>Select multiple</b>, then tap your photos <b>in the order shown above</b>.',
        'Tap <b>Next</b>, then paste your caption.',
        `Tap <b>Tag people</b> → <b>Invite collaborator</b> → add <b>${who}</b>.`,
        'Tap <b>Share</b>. The collab shows once the brand accepts.',
      ]
    : [
        'Tap <b>+</b> → <b>Reel</b> → pick the video → <b>Next</b>.',
        'Tap <b>Edit cover</b> → <b>Add from camera roll</b> → pick the cover photo.',
        'Paste your caption.',
        `Tap <b>Tag people</b> → <b>Invite collaborator</b> → add <b>${who}</b>.`,
        'Tap <b>Share</b>. The collab shows once the brand accepts.',
      ];
}

// Repost campaigns: the brand posts the video on its own TikTok and tags the
// athlete; the athlete reposts it the same day.
function tiktokRepostTaps(who: string): string[] {
  return [
    `Wait for <b>@${who}</b> to post your video on TikTok and tag you. You'll get a notification.`,
    'Open their post the <b>same day</b> it goes up.',
    'Tap the <b>Share</b> arrow → <b>Repost</b>.',
  ];
}

function tiktokTaps(feed: boolean, who: string, photoCount: number): string[] {
  return feed
    ? [
        'Tap <b>+</b> → <b>Upload</b> → <b>Photos</b>.',
        `Pick all ${photoCount || 'your'} photos <b>in the order shown above</b> → <b>Next</b>.`,
        `Paste your caption. Type <b>@${who}</b> in it so the tag links.`,
        '<b>More</b> → <b>Content disclosure and ads</b> → switch on <b>Disclose commercial content</b> → check <b>Branded content</b>.',
        'Tap <b>Post</b>.',
      ]
    : [
        'Tap <b>+</b> → <b>Upload</b> → pick the video → <b>Next</b>.',
        'Tap <b>Edit cover</b> → <b>Upload</b> → pick the cover photo → <b>Save</b>.',
        `Paste your caption. Type <b>@${who}</b> in it so the tag links.`,
        '<b>More</b> → <b>Content disclosure and ads</b> → switch on <b>Disclose commercial content</b> → check <b>Branded content</b>.',
        'Tap <b>Post</b>.',
      ];
}

function xTaps(feed: boolean): string[] {
  return feed
    ? ['Tap <b>+</b> → attach photos <b>1–4</b>, in order.', 'Paste your caption.', 'Tap <b>Post</b>.']
    : ['Tap <b>+</b> → attach the video.', 'Paste your caption.', 'Tap <b>Post</b>.'];
}

// Posting walkthrough videos for TikTok and X (video posts). Generic: no campaign names on screen.
const POST_WALK: Record<'tiktok' | 'x', { src: string; poster: string; title: string }> = {
  tiktok: { src: '/posting/howto/tiktok-post.mp4', poster: '/posting/howto/tiktok-post.jpg', title: 'How to post your TikTok, every tap' },
  x: { src: '/posting/howto/x-post.mp4', poster: '/posting/howto/x-post.jpg', title: 'How to post on X, every tap' },
};

function PostWalk({ platform }: { platform: 'tiktok' | 'x' }) {
  const [open, setOpen] = useState(false);
  const w = POST_WALK[platform];
  return (
    <>
      <button type="button" className="tk-walk" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="tk-play" aria-hidden="true">
          <svg width="12" height="14" viewBox="0 0 10 12"><path d="M1.5 1l7.5 5-7.5 5z" fill="currentColor" /></svg>
        </span>
        <span className="tk-walk-t">
          <span className="tk-walk-h">{open ? 'Hide the walkthrough' : 'Walk me through it'}</span>
          <span className="tk-walk-s">Stuck on a step? See every tap on screen.</span>
        </span>
        <span className="tk-walk-c">{CHEVRON}</span>
      </button>
      {open && <HowToVideo src={w.src} poster={w.poster} title={w.title} />}
    </>
  );
}

function Taps({ items }: { items: string[] }) {
  return (
    <ol className="quick">
      {items.map((html, i) => (
        <li key={i}>
          <span className="n">{String(i + 1).padStart(2, '0')}</span>
          <span dangerouslySetInnerHTML={{ __html: html }} />
        </li>
      ))}
    </ol>
  );
}

function PostScreen({
  view,
  post,
  token,
  today,
  ticks,
  setTick,
  onBack,
  onServerView,
}: {
  view: DeliverView;
  post: DeliverPost;
  token: string;
  today: string | null;
  ticks: boolean[];
  setTick: (i: number, v: boolean) => void;
  onBack: () => void;
  onServerView: (view: DeliverView) => void;
}) {
  const { athlete, campaign, logos, posts } = view;
  const feed = isFeed(post);
  const photos = post.files.photos;
  const firstName = athlete.name.trim().split(/\s+/)[0];
  const undated = !hasDate(post);
  const days = today ? daysBetween(today, post.date) : null;
  const brand = campaign.brandName ?? 'the brand';

  // ---- walkthrough (Instagram only) ----
  const [walk, setWalk] = useState<Walkthrough | null>(null);
  const walkKey = post.walkthrough && WALKTHROUGH_KEY.test(post.walkthrough) ? post.walkthrough : null;
  const walkBase = walkKey ? `/posting/walkthroughs/${walkKey}` : '';
  useEffect(() => {
    setWalk(null);
    if (!walkKey) return;
    let live = true;
    fetch(`/posting/walkthroughs/${walkKey}/walkthrough.json`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (live && j && Array.isArray(j.steps)) setWalk(j as Walkthrough);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [walkKey]);

  const tagHtml = campaign.tagHandle ? esc(campaign.tagHandle) : null;
  const personalise = useCallback(
    (html: string) => (tagHtml ? html.split(SHOT_HANDLE).join(tagHtml) : html),
    [tagHtml]
  );
  const [showShots, setShowShots] = useState(false);
  useEffect(() => setShowShots(false), [post.postId]);

  const who = tagHtml ?? esc(brand);
  const igKey = feed ? 'instagram_feed' : 'instagram_reel';
  // A collab post has its own taps: the Cane's walkthrough shows the
  // paid-partnership label instead of the collaborator invite.
  const igTaps = (post.req ?? requirementsFor(null)).collab
    ? collabTaps(feed, who)
    : (walk?.quick_steps?.[igKey] ?? fallbackQuickSteps(igKey, who)).map(personalise);
  const shots = walk && walk.platform === igKey ? walk : null;
  const walkVideo = shots?.video && VIDEO_FILE.test(shots.video) ? `${walkBase}/${shots.video}` : null;
  const walkPoster = shots?.poster && VIDEO_FILE.test(shots.poster) ? `${walkBase}/${shots.poster}` : undefined;

  // ---- step state: five screens, one at a time ----
  // 0 Grab your post (save + caption: this browser's ticks), then one screen
  // per place, done when the SERVER has the link or screenshot.
  const links = post.links ?? {};
  const codes = post.codes ?? {};
  const story = post.storyScreenshot?.url;
  // Which steps this post's campaign asks for (post-requirements.ts). Cane's
  // posts ask for all four, with ad codes; others ask for fewer.
  const req: PostRequirements = post.req ?? requirementsFor(null);
  const progress = (l: DeliverPost['links'], c: DeliverPost['codes'], s: boolean) => ({
    links: { instagram: !!l.instagram, tiktok: !!l.tiktok, x: !!l.x },
    codes: { instagram: !!c.instagram, tiktok: !!c.tiktok },
    story: s,
  });
  const have = progress(links, codes, !!story);
  // Instagram and TikTok are done once the link — and its code, where the
  // campaign asks for one — are in.
  const igDone = stepDone(req, 'instagram', have);
  const ttDone = stepDone(req, 'tiktok', have);
  // Screens are numbered by slot: 0 grab, 1 Instagram, 2 Story, 3 TikTok, 4 X.
  // `active` is the slots this post actually has, in order.
  const SLOT_OF: Record<StepId, number> = { instagram: 1, story: 2, tiktok: 3, x: 4 };
  const active = [0, ...req.steps.map((st) => SLOT_OF[st])];
  const allIn = req.steps.every((st) => stepDone(req, st, have));
  const posted = post.status === 'posted' || allIn;
  const igName = feed ? 'IG Feed' : 'IG Reel';
  const NAMES = ['Grab your post', igName, 'Story Repost', req.tiktokMode === 'repost' ? 'TikTok Repost' : 'TikTok', 'X'];
  const SUBS = [
    feed ? 'Photos + caption' : 'Video + cover + caption',
    req.collab ? 'Post as a collab + paste link' : req.codes.instagram ? 'Post + paste link + ad code' : 'Post + paste link',
    'Share + screenshot',
    req.tiktokMode === 'repost'
      ? 'Repost + paste link'
      : req.codes.tiktok
        ? 'Post + paste link + Spark code'
        : 'Post + paste link',
    'Post + paste link',
  ];
  const sDone = [(ticks[0] && ticks[1]) || posted, igDone, !!story, ttDone, !!links.x];
  const sLocked = [false, undated, undated, undated, undated];
  const current = active.find((i) => !sDone[i] && !sLocked[i]) ?? -1;
  const STEPS = active.length;
  /** 1-based position of a slot among this post's steps. */
  const stepNo = (i: number) => active.indexOf(i) + 1;

  // 'auto' follows the first step still to do (ticks load after mount).
  const [sel, setSel] = useState<number | null | 'auto'>('auto');
  useEffect(() => setSel('auto'), [post.postId]);
  const shown = sel === 'auto' ? (current >= 0 ? current : allIn ? null : 0) : sel;
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [shown]);

  /** After step i, go to the next step still to do (or the finished card). */
  const goAfter = (i: number, doneNow: boolean[]) => {
    const nxt = active.find((j) => j > i && !doneNow[j] && !sLocked[j]);
    const any = nxt ?? active.find((j) => !doneNow[j] && !sLocked[j]);
    setSel(any !== undefined ? any : active.every((j) => doneNow[j]) ? null : 'auto');
  };
  /** Steps after "Grab your post": the server answered; take its view, then move on. */
  const serverSaved = (i: number) => (next: DeliverView) => {
    onServerView(next);
    const p = next.posts.find((x) => x.postId === post.postId);
    const h = progress(p?.links ?? {}, p?.codes ?? {}, !!p?.storyScreenshot);
    const doneNow = [
      sDone[0],
      stepDone(req, 'instagram', h),
      h.story,
      stepDone(req, 'tiktok', h),
      !!h.links.x,
    ];
    // A step whose link just went in still waits for its code: stay on it.
    if (doneNow[i] === false && (i === 1 || i === 3)) return;
    doneNow[i] = true;
    goAfter(i, doneNow);
  };
  const open = (i: number) => {
    if (sLocked[i] && !sDone[i]) return;
    setSel(i);
  };

  // ---- step 1: save ----
  const videoSlot = post.files.video;
  const coverSlot = post.files.cover;
  const filesReady = feed ? photos.length > 0 : !!videoSlot && !!coverSlot;
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  // Reel fallback: today's one-file-at-a-time links, shown when the share
  // sheet can't take both files (e.g. desktop, or a video too big to hand over).
  const [showSingles, setShowSingles] = useState(false);
  const [savedVideo, setSavedVideo] = useState(false);
  const [savedCover, setSavedCover] = useState(false);
  useEffect(() => {
    setShowSingles(false);
    setSavedVideo(false);
    setSavedCover(false);
  }, [post.postId]);
  useEffect(() => {
    if (!saveNote) return;
    const t = setTimeout(() => setSaveNote(null), 3200);
    return () => clearTimeout(t);
  }, [saveNote]);

  async function saveStepFiles() {
    const files: NamedFile[] = feed
      ? photos.map((p, i) => ({ url: p.url, name: photoName(athlete.name, i, p.url) }))
      : [
          ...(videoSlot ? [{ url: videoSlot, name: fileName(athlete.name, 'video', videoSlot) }] : []),
          ...(coverSlot ? [{ url: coverSlot, name: fileName(athlete.name, 'cover', coverSlot) }] : []),
        ];
    if (!files.length) return;
    setSaving(true);
    const how = await saveFiles(files, { downloadFallback: feed });
    setSaving(false);
    if (how === 'shared') setSaveNote('Sent to your share sheet. Choose Save to keep them in Photos.');
    else if (how === 'downloaded') setSaveNote(`Saving ${files.length} photos…`);
    else if (how === 'unavailable') {
      setShowSingles(true);
      setSaveNote('Save them one at a time with the two buttons below.');
    } else if (how === 'failed') setSaveNote('Couldn’t save them together. Tap and hold each one to save it.');
    if (how === 'shared' || how === 'downloaded') setTick(0, true);
  }

  /** One file saved from the per-file links; both saved ticks the step. */
  function savedOne(which: 'video' | 'cover') {
    const v = which === 'video' ? true : savedVideo || !videoSlot;
    const c = which === 'cover' ? true : savedCover || !coverSlot;
    if (which === 'video') setSavedVideo(true);
    else setSavedCover(true);
    if (v && c) setTick(0, true);
  }

  // ---- step 2: caption ----
  const caption = post.caption.text;
  const [copied, setCopied] = useState(false);
  const [tagCopied, setTagCopied] = useState(false);
  // Keep the tag row only where this caption doesn't already carry the tag.
  const captionHasTag =
    !!caption && !!campaign.tagHandle && caption.toLowerCase().includes(`@${campaign.tagHandle.toLowerCase()}`);
  async function copyCaption() {
    if (!caption) return;
    await copyText(caption);
    setCopied(true);
    setTick(1, true);
    setTimeout(() => setCopied(false), 1400);
  }
  useEffect(() => {
    if (!tagCopied) return;
    const t = setTimeout(() => setTagCopied(false), 1400);
    return () => clearTimeout(t);
  }, [tagCopied]);

  // ---- the next post, for the finished card ----
  const nextPost = posts.find((p) => p.postId !== post.postId && !isPosted(p)) ?? null;
  const nextLine = nextPost
    ? hasDate(nextPost)
      ? `Next up: your ${shortLabel(nextPost)}. It goes up ${nextPost.dateLabel}.`
      : `Next up: your ${shortLabel(nextPost)}. We'll text you its date.`
    : "That's everything for now.";
  const xPhotos = photos.slice(0, 4);

  const walkButton = (
    <button
      type="button"
      className="tk-walk"
      aria-expanded={showShots}
      onClick={() => setShowShots((v) => !v)}
    >
      <span className="tk-play" aria-hidden="true">
        <svg width="12" height="14" viewBox="0 0 10 12"><path d="M1.5 1l7.5 5-7.5 5z" fill="currentColor" /></svg>
      </span>
      <span className="tk-walk-t">
        <span className="tk-walk-h">{showShots ? 'Hide the walkthrough' : 'Walk me through it'}</span>
        <span className="tk-walk-s">Stuck on a step? See every tap on screen.</span>
      </span>
      <span className="tk-walk-c">{CHEVRON}</span>
    </button>
  );

  const doneRow = (i: number) => (
    <button type="button" key={i} className="tk-donerow" onClick={() => open(i)}>
      <span className="tk-dtick">{CHECK}</span>
      <span className="tk-dname">{NAMES[i]}</span>
      <span className="tk-dlabel">Done</span>
    </button>
  );

  return (
    <div className="tk">
      <header className="tk-bar">
        <button type="button" className="tk-back" onClick={onBack} aria-label="Back to all posts">
          {BACK}
        </button>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {logos.postgameOnLight && <img className="tk-pg" src={logos.postgameOnLight} alt="Postgame" />}
        {logos.postgameOnLight && logos.brand && <span className="tk-x">×</span>}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {logos.brand && <img className="tk-brand" src={logos.brand} alt={campaign.brandName ?? ''} />}
      </header>

      <div className="tk-head">
        <div className="tk-titlerow">
          <h1 className="tk-title">Your {shortLabel(post)}</h1>
          <span className="tk-when">{undated ? 'Date TBD' : days === 0 ? 'Today' : ticketDate(post)}</span>
        </div>
        <div className="tk-bars" aria-hidden="true">
          {active.map((i) => (
            <span key={i} className={sDone[i] || i === shown ? 'on' : ''} />
          ))}
        </div>
        <div className="tk-steplabel">
          {shown === null ? `All ${STEPS} done` : `Step ${stepNo(shown)} of ${STEPS}`}
        </div>
        {undated && (
          <p className="tk-note">
            Date coming soon. We&apos;ll text you when it&apos;s set. Don&apos;t post yet, but you can grab your{' '}
            {feed ? 'photos' : 'files'} now.
          </p>
        )}
        {!undated && post.dateConditional && (
          <p className="tk-note">Only post if {athlete.school ?? 'your team'} wins that day. Any time after the win works.</p>
        )}
      </div>

      {/* steps before the open one, collapsed */}
      {shown !== null && shown > 0 && (
        <div className="tk-donelist">{active.filter((i) => i < shown).map((i) => (sDone[i] ? doneRow(i) : (
          <button type="button" key={i} className="tk-donerow todo" onClick={() => open(i)}>
            <span className="tk-dnum">{stepNo(i)}</span>
            <span className="tk-dname">{NAMES[i]}</span>
            <span className="tk-dlabel">Not yet</span>
          </button>
        )))}</div>
      )}

      {shown === null && (
        <>
          <div className="tk-donelist">{active.map((i) => doneRow(i))}</div>
          <section className="tk-card tk-finished" role="status">
            <div className="tk-chead">
              <h2>All {STEPS} are up</h2>
              <p>Thanks, {firstName}. We got everything for this post. {nextLine}</p>
            </div>
            <div className="tk-cpad">
              <button type="button" className="tk-go" onClick={onBack}>
                Back to your posts
              </button>
            </div>
          </section>
        </>
      )}

      {/* ---- 1 · grab your post ---- */}
      {shown === 0 && (
        <section className="tk-card">
          <div className="tk-chead">
            <h2>Grab your post</h2>
            <p>{feed ? 'Save your photos, then copy the caption.' : 'Save the video and cover, then copy the caption.'}</p>
          </div>
          <div className="tk-cpad">
            {feed ? (
              photos.length ? (
                <>
                  <div className="pgrid">
                    {photos.map((ph, i) => (
                      <figure className="pcell" key={`${ph.position}-${ph.url}`}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={ph.url} alt={`Photo ${i + 1}`} />
                        <span className="pnumber">{i + 1}</span>
                      </figure>
                    ))}
                  </div>
                  <p className="tk-small">A carousel: post them together, in this order.</p>
                </>
              ) : (
                <div className="onway">
                  <b>Your photos are on their way.</b>
                  <span>Waiting on {brand}&apos;s approval. They appear here on their own.</span>
                </div>
              )
            ) : (
              <div className="tk-media">
                <div className="tk-mtile">
                  {videoSlot ? (
                    <video
                      src={videoSlot}
                      poster={coverSlot ?? undefined}
                      autoPlay
                      muted
                      loop
                      playsInline
                      preload="metadata"
                    />
                  ) : (
                    <div className="onway">
                      <b>On its way.</b>
                      <span>Waiting on {brand}&apos;s approval.</span>
                    </div>
                  )}
                  <span className="tk-mlabel">Video</span>
                </div>
                <div className="tk-mtile">
                  {coverSlot ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={coverSlot} alt="" />
                  ) : (
                    <div className="onway">
                      <b>On its way.</b>
                      <span>Waiting on {brand}&apos;s approval.</span>
                    </div>
                  )}
                  <span className="tk-mlabel">Cover</span>
                </div>
              </div>
            )}
            <button
              type="button"
              className={`tk-ghost${ticks[0] ? ' done' : ''}`}
              disabled={!filesReady || saving}
              onClick={saveStepFiles}
            >
              {DOWNLOAD}
              {saving
                ? 'Preparing…'
                : ticks[0]
                  ? 'Saved ✓ · Save again'
                  : feed
                    ? photos.length
                      ? `Save all ${photos.length} photos`
                      : 'Save all photos'
                    : 'Save both'}
            </button>
            {saveNote && <p className="tk-small" role="status">{saveNote}</p>}
            {!feed && showSingles && (
              <div className="singles">
                {videoSlot && (
                  <a
                    className={`tk-ghost${savedVideo ? ' done' : ''}`}
                    href={downloadHref(videoSlot, fileName(athlete.name, 'video', videoSlot))}
                    target="_blank"
                    rel="noopener noreferrer"
                    download
                    onClick={() => savedOne('video')}
                  >
                    {savedVideo ? 'Video saved ✓' : 'Save video'}
                  </a>
                )}
                {coverSlot && (
                  <a
                    className={`tk-ghost${savedCover ? ' done' : ''}`}
                    href={downloadHref(coverSlot, fileName(athlete.name, 'cover', coverSlot))}
                    target="_blank"
                    rel="noopener noreferrer"
                    download
                    onClick={() => savedOne('cover')}
                  >
                    {savedCover ? 'Cover saved ✓' : 'Save cover'}
                  </a>
                )}
              </div>
            )}
            {!feed && <p className="tk-small">The photo is the Reel&apos;s cover, not a separate post.</p>}
          </div>

          <div className="tk-tear">
            <div className="tk-flabel">Your caption</div>
            {caption ? (
              <p className="tk-caption">{caption}</p>
            ) : (
              <p className="tk-caption pending">Your caption is on its way. It&apos;ll appear here once it&apos;s approved.</p>
            )}
            <button
              type="button"
              className={`tk-ghost${copied || ticks[1] ? ' done' : ''}`}
              disabled={!caption}
              onClick={copyCaption}
            >
              {COPY}
              {copied ? 'Copied ✓' : 'Copy caption'}
            </button>
            {caption && (
              <p className="tk-small">
                {(post.req ?? requirementsFor(null)).steps.includes('x')
                  ? 'Use this same caption on Instagram, TikTok and X.'
                  : 'Use this same caption on your Instagram posts.'}
                {captionHasTag ? ' The tag and hashtag are already in it.' : ''}
              </p>
            )}
            {caption && !captionHasTag && campaign.tagHandle && (
              <div className="tagrow">
                <div>
                  <div className="tl">Tag this account too</div>
                  <div className="tv">@{campaign.tagHandle}</div>
                </div>
                <button
                  type="button"
                  className={`tk-ghost small${tagCopied ? ' done' : ''}`}
                  onClick={async () => {
                    await copyText(`@${campaign.tagHandle}`);
                    setTagCopied(true);
                  }}
                >
                  {tagCopied ? 'Copied ✓' : 'Copy'}
                </button>
              </div>
            )}
            <button
              type="button"
              className="tk-go"
              onClick={() => {
                setTick(0, true);
                setTick(1, true);
                if (undated) onBack();
                else goAfter(0, [true, sDone[1], sDone[2], sDone[3], sDone[4]]);
              }}
            >
              {undated ? 'Done for now' : `Next · ${igName}`}
            </button>
          </div>
        </section>
      )}

      {/* ---- 2 · Instagram ---- */}
      {shown === 1 && (
        <section className="tk-card">
          <div className="tk-chead">
            <h2>Post your {feed ? 'IG Feed post' : 'IG Reel'}</h2>
            <p>
              About 3 minutes in the Instagram app.
              {req.collab && <> Invite <b>@{campaign.tagHandle ?? brand}</b> as a collaborator.</>}
            </p>
          </div>
          <div className="tk-cpad">
            <Taps items={igTaps} />
            {campaign.ftcNote && (
              <div className="tk-callout">
                <b>Don&apos;t skip this.</b> {campaign.ftcNote}
              </div>
            )}
            {shots && walkButton}
            {shots && showShots && walkVideo && (
              <HowToVideo src={walkVideo} poster={walkPoster} title="How to post your Reel, every tap" />
            )}
            {shots && showShots && !walkVideo && (
              <ShotViewer
                walk={shots}
                base={walkBase}
                personalise={personalise}
                storageKey={`pg-deliver:${token}:${post.postId}:shot`}
                onClose={() => setShowShots(false)}
              />
            )}
          </div>
          <div className="tk-tear">
            <LinkField
              token={token}
              postId={post.postId}
              platform="instagram"
              label={`Paste your ${shortLabel(post)}'s link`}
              placeholder={feed ? 'instagram.com/p/…' : 'instagram.com/reel/…'}
              helper={
                <>
                  On your {feed ? 'post' : 'Reel'}: tap <b>Share</b> → <b>Copy link</b>.
                </>
              }
              buttonLabel="Save link"
              saved={links.instagram}
              onSaved={serverSaved(1)}
            />
            {links.instagram && req.codes.instagram && (
              <CodeField
                token={token}
                postId={post.postId}
                platform="instagram"
                label="Paste your ad code"
                helper={
                  <>
                    On your {feed ? 'post' : 'Reel'}: tap <b>···</b> → <b>Content &amp; ad labels</b> → switch on{' '}
                    <b>Get partnership ad code</b> → <b>Copy</b>.
                  </>
                }
                saved={codes.instagram}
                onSaved={serverSaved(1)}
              />
            )}
            {igDone && (
              <button type="button" className="tk-go" onClick={() => goAfter(1, sDone)}>
                Next
              </button>
            )}
          </div>
        </section>
      )}

      {/* ---- 3 · Story ---- */}
      {shown === 2 && (
        <section className="tk-card">
          <div className="tk-chead">
            <h2>Share it to your Story</h2>
            <p>About 1 minute. Same {feed ? 'post' : 'Reel'}, on your Story.</p>
          </div>
          <div className="tk-cpad">
            <Taps items={storyTaps(feed, who, req.storyLink, req.collab)} />
            <div className="tk-callout">
              <b>Why a screenshot?</b> Stories disappear after 24 hours, so the screenshot is how we show {brand} it
              went up.
            </div>
          </div>
          <div className="tk-tear">
            <StoryUpload token={token} postId={post.postId} saved={story} onSaved={serverSaved(2)} />
            {story && (
              <button type="button" className="tk-go" onClick={() => goAfter(2, sDone)}>
                Next
              </button>
            )}
          </div>
        </section>
      )}

      {/* ---- 4 · TikTok ---- */}
      {shown === 3 && (
        <section className="tk-card">
          <div className="tk-chead">
            <h2>{req.tiktokMode === 'repost' ? `Repost ${brand}'s TikTok` : 'Post it on TikTok'}</h2>
            <p>
              {req.tiktokMode === 'repost'
                ? `${brand} posts your ${feed ? 'photos' : 'video'} on TikTok and tags you. Repost it the same day.`
                : `About 3 minutes. Same ${feed ? 'photos' : 'video'}, same caption.`}
            </p>
          </div>
          <div className="tk-cpad">
            {req.tiktokMode === 'repost' ? (
              <Taps items={tiktokRepostTaps(who)} />
            ) : (
              <>
                <Taps items={tiktokTaps(feed, who, photos.length)} />
                <div className="tk-callout">
                  <b>Don&apos;t skip 04.</b> TikTok requires the branded content label on paid posts.
                </div>
                {!feed && <PostWalk key={post.postId} platform="tiktok" />}
              </>
            )}
          </div>
          <div className="tk-tear">
            <LinkField
              token={token}
              postId={post.postId}
              platform="tiktok"
              label={req.tiktokMode === 'repost' ? 'Paste the link to the TikTok you reposted' : "Paste your TikTok's link"}
              placeholder="tiktok.com/t/…"
              helper={
                req.tiktokMode === 'repost' ? (
                  <>
                    On {brand}&apos;s post: tap the <b>Share</b> arrow → <b>Copy link</b>.
                  </>
                ) : (
                  <>
                    On your TikTok: tap <b>···</b> → <b>Copy link</b>.
                  </>
                )
              }
              buttonLabel="Save link"
              saved={links.tiktok}
              onSaved={serverSaved(3)}
            />
            {links.tiktok && req.codes.tiktok && (
              <CodeField
                token={token}
                postId={post.postId}
                platform="tiktok"
                label="Paste your Spark code"
                helper={
                  <>
                    On your TikTok: tap <b>···</b> → <b>Ad settings</b> → switch on <b>Ad authorization</b> →{' '}
                    <b>Authorize</b> → <b>Save</b> → <b>Manage</b> → <b>Copy code</b>.
                  </>
                }
                saved={codes.tiktok}
                onSaved={serverSaved(3)}
              />
            )}
            {ttDone && (
              <button type="button" className="tk-go" onClick={() => goAfter(3, sDone)}>
                Next
              </button>
            )}
          </div>
        </section>
      )}

      {/* ---- 5 · X ---- */}
      {shown === 4 && (
        <section className="tk-card">
          <div className="tk-chead">
            <h2>Post it on X</h2>
            <p>About 1 minute. Same {feed ? 'photos' : 'video'}, same caption.</p>
          </div>
          <div className="tk-cpad">
            <Taps items={xTaps(feed)} />
            {!feed && <PostWalk key={post.postId} platform="x" />}
            {feed && xPhotos.length > 0 && (
              <>
                <div className="xrow">
                  {xPhotos.map((ph, i) => (
                    <figure className="pcell" key={`x-${ph.position}-${ph.url}`}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={ph.url} alt={`Photo ${i + 1}`} />
                      <span className="pnumber">{i + 1}</span>
                    </figure>
                  ))}
                </div>
                {photos.length >= 5 && <p className="tk-small">X allows 4 photos. Use photos 1–4.</p>}
              </>
            )}
          </div>
          <div className="tk-tear">
            <LinkField
              token={token}
              postId={post.postId}
              platform="x"
              label="Paste your X post's link"
              placeholder="x.com/you/status/…"
              helper={
                <>
                  On your post: tap <b>Share</b> → <b>Copy link</b>.
                </>
              }
              buttonLabel="Save link · Finish"
              saved={links.x}
              onSaved={serverSaved(4)}
            />
            {links.x && (
              <button type="button" className="tk-go" onClick={() => goAfter(4, sDone)}>
                Next
              </button>
            )}
          </div>
        </section>
      )}

      {/* steps after the open one */}
      {shown !== null && active.some((i) => i > shown) && (
        <div className="tk-later">
          <div className="tk-flabel">Still to go</div>
          <div className="tk-laterlist">
            {active.filter((i) => i > shown).map((i) => (
              <button
                type="button"
                key={i}
                className={`tk-laterrow${sDone[i] ? ' done' : ''}`}
                onClick={() => open(i)}
                disabled={sLocked[i] && !sDone[i]}
              >
                <span className="tk-lnum">{sDone[i] ? CHECK : stepNo(i)}</span>
                <span className="tk-lname">{NAMES[i]}</span>
                <span className="tk-lsub">{sDone[i] ? 'Done' : sLocked[i] ? 'Once your date is set' : SUBS[i]}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <p className="tk-stuck">Stuck? Reply to the text this link came in.</p>
    </div>
  );
}

// ============================================================
// The page
// ============================================================

export default function DeliverPage({ token, view: initialView }: { token: string; view: DeliverView }) {
  // The server's view. Every link / screenshot save answers with a fresh one,
  // so steps 3–6 always show what the server actually has.
  const [view, setView] = useState<DeliverView>(initialView);
  const { logos, campaign } = view;
  const [openId, setOpenId] = useState<string | null>(null);
  const [allTicks, setAllTicks] = useState<Record<string, boolean[]>>({});
  // The athlete's own calendar day — only known in the browser.
  const [today, setToday] = useState<string | null>(null);
  useEffect(() => setToday(localToday()), []);

  // Ticks are per post and live only in this browser. Keys unchanged; only
  // steps 1–2 read them now (3–6 come from the server).
  const keyFor = useCallback((postId: string) => `pg-deliver:${token}:${postId}`, [token]);
  useEffect(() => {
    const next: Record<string, boolean[]> = {};
    for (const p of initialView.posts) next[p.postId] = readTicks(keyFor(p.postId));
    setAllTicks(next);
  }, [initialView.posts, keyFor]);

  const ticksFor = useCallback(
    (postId: string) => allTicks[postId] ?? Array(TASK_COUNT).fill(false),
    [allTicks]
  );
  const setTick = useCallback(
    (postId: string, i: number, v: boolean) => {
      setAllTicks((prev) => {
        const cur = prev[postId] ?? Array(TASK_COUNT).fill(false);
        const next = cur.slice();
        next[i] = v;
        writeTicks(keyFor(postId), next);
        return { ...prev, [postId]: next };
      });
    },
    [keyFor]
  );

  const posts = view.posts;
  // Same rule as the API's activePostId, re-run so a post completed on this
  // page moves the home screen on to the next one.
  const activeId = (posts.find((p) => !isPosted(p)) ?? posts[posts.length - 1])?.postId ?? view.activePostId;
  const post = openId ? posts.find((p) => p.postId === openId) ?? null : null;

  // Back to the top whenever the screen changes — a phone keeps its scroll.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [openId]);

  return (
    <div className="dv">
      <main className="wrap tk-wrap">
        {post ? (
          <PostScreen
            view={view}
            post={post}
            token={token}
            today={today}
            ticks={ticksFor(post.postId)}
            setTick={(i, v) => setTick(post.postId, i, v)}
            onBack={() => setOpenId(null)}
            onServerView={setView}
          />
        ) : (
          <Home view={view} activeId={activeId} onOpen={setOpenId} />
        )}
      </main>
    </div>
  );
}
