// ============================================================
// Public posting-package lookup — shared by /api/deliver/[token]/*
//
// Same shape as /api/submit/[token]: the delivery_token in the URL is the
// only gate, and the lookup runs server-side on the service-role client, so
// posting_packages needs no anon RLS policy at all.
//
// ONE LINK, EVERY POST. A token still identifies exactly one row, but the
// page it opens shows every post that row's athlete has in that campaign —
// the rows sharing (posting_campaign_id, athlete_key). Each athlete kept the
// tokens they were already texted, so either of them opens the same combined
// page. Sibling tokens are NEVER returned: posts are addressed by their
// package id (`postId`), and every write re-checks that the id belongs to the
// token's own athlete before touching it.
//
//   • Only the fields the athlete page renders go back to the browser —
//     never delivery_token, am_notes, or any other internal column.
//   • Writes re-match on the token server-side and touch ONLY the
//     athlete-owned columns: confirmed_at, posted_at, live_url — plus
//     status, and only ever to 'posted'.
//   • No payment or invoice copy reaches the athlete page; invoice_email
//     stays in posting_campaigns for staff, and is not read here.
//
// No-store client (createLiveServiceSupabase) because this read decides
// access: a Data-Cached row would keep serving after staff change it.
//
// Campaign-level copy (tag handle, hashtag, FTC note, which walkthrough to
// show) comes from posting_campaigns (migration 072), joined through
// posting_packages.posting_campaign_id. The deliverable a row is — reel or
// feed — is posting_packages.deliverable_key, looked up in that campaign's
// `deliverables` list, which also gives each post its order and platforms.
//
// Feed posts are carousels: their photos live in posting_package_files
// (migration 074), ordered by `position`. The Reel keeps video_url/cover_url.
//
// EVERY PLATFORM (migration 075). Each post goes up on Instagram, the
// athlete's Story (proved with a screenshot), TikTok and X. The three links
// are rows in posting_package_links; the Story screenshot is a
// posting_package_files row of kind 'story_screenshot' at position 0.
// A post is Posted — the payment trigger — only when every step its campaign
// asks for is in (all four for Cane's; see post-requirements.ts), and
// maybeMarkPosted() below is the ONLY athlete-side code that sets it.
// ============================================================

import { randomUUID } from 'crypto';
import { createLiveServiceSupabase } from '@/lib/supabase-server';
import { CODE_PLATFORMS, PLATFORMS, type CodePlatform, type Platform } from '@/lib/post-link';
import { mirrorCodeToSheet, mirrorLinkToSheet, mirrorStoryToDriveAndSheet } from '@/lib/posting-sheet-sync';
import { allStepsDone, requirementsFor, type PostRequirements } from '@/lib/post-requirements';
import {
  BRAND_LOGO_COLUMNS,
  pickBrandLogo,
  resolveBrandLogo,
  type BrandLogoRow,
} from '@/lib/brand-logo';

const POSTGAME_BRAND_ID = '7a0e28e9-d62f-427d-a207-cd22596fcf50';

// Columns read from posting_packages. am_notes is deliberately absent: it is
// internal and must never reach the athlete, so it is never even selected.
// delivery_token is never selected either — the token comes in from the URL.
const READ_COLUMNS = [
  'id',
  'athlete_name',
  'school',
  'ig_handle',
  'athlete_key',
  'deliverable_key',
  'posting_campaign_id',
  'intended_post_date',
  'post_date_label',
  'date_conditional',
  'video_url',
  'cover_url',
  'video_status',
  'caption_short',
  'caption_medium',
  'caption_long',
  'caption_status',
  'ftc_note',
  'status',
  'confirmed_at',
  'posted_at',
  'live_url',
].join(', ');

type PackageRow = {
  id: string;
  athlete_name: string;
  school: string | null;
  ig_handle: string | null;
  athlete_key: string | null;
  deliverable_key: string | null;
  posting_campaign_id: string | null;
  intended_post_date: string | null;
  post_date_label: string | null;
  date_conditional: boolean | null;
  video_url: string | null;
  cover_url: string | null;
  video_status: string | null;
  caption_short: string | null;
  caption_medium: string | null;
  caption_long: string | null;
  caption_status: string | null;
  ftc_note: string | null;
  status: string | null;
  confirmed_at: string | null;
  posted_at: string | null;
  live_url: string | null;
};

type PhotoRow = {
  package_id: string;
  position: number;
  url: string;
  file_name: string | null;
};

type Deliverable = {
  key: string;
  label: string;
  order?: number;
  files?: string[];
  platforms?: string[];
  walkthrough?: string | null;
  /** Per-campaign steps (see post-requirements.ts). Absent = the Cane's set. */
  ad_codes?: string[] | null;
  collab?: boolean | null;
  tiktok?: string | null;
  story_link?: string | null;
};

type CampaignRow = {
  brand_id: string;
  title: string | null;
  season_label: string | null;
  tag_handle: string | null;
  hashtag: string | null;
  ftc_note: string | null;
  deliverables: Deliverable[] | null;
};

type BrandRow = {
  id: string;
  name: string | null;
  logo_light_url: string | null;
  logo_dark_url: string | null;
  logo_primary_url: string | null;
  logo_url: string | null;
};

/** One file slot on the page: 'video' | 'cover' | 'photo'. */
export type FileKind = 'video' | 'cover' | 'photo';

/** One photo of a Feed carousel, in the order it should be posted. */
export type DeliverPhoto = { url: string; position: number; fileName: string | null };

/** One of the athlete's posts. `postId` is the package id — never a token. */
export type DeliverPost = {
  postId: string;
  deliverableKey: string | null;
  label: string | null;
  date: string | null;
  dateLabel: string | null;
  dateConditional: boolean;
  status: string;
  caption: { text: string | null; status: string | null };
  files: {
    /** A Reel's two files. Null on a Feed post. */
    video: string | null;
    cover: string | null;
    /** A Feed carousel's photos, in posting order. Empty on a Reel. */
    photos: DeliverPhoto[];
    /** Review state of the video, for the pending chip. */
    videoStatus: string | null;
    /** Which slots to render, in order. Reel: video + cover. Feed: photo. */
    slots: FileKind[];
  };
  walkthrough: string | null;
  platforms: string[];
  /** Which steps this post asks for, and whether they need codes (post-requirements.ts). */
  req: PostRequirements;
  link: { liveUrl: string | null; postedAt: string | null };
  /** Per-platform post links (migration 075). Missing key = not in yet. */
  links: Partial<Record<Platform, string>>;
  /** Instagram ad code / TikTok Spark code per platform (migration 101). Missing key = not in yet. */
  codes: Partial<Record<CodePlatform, string>>;
  /** The Story screenshot, once the athlete has sent it. */
  storyScreenshot?: { url: string };
};

/** Exactly what GET /api/deliver/[token] returns. Nothing internal. */
export type DeliverView = {
  athlete: { name: string; school: string | null; handle: string | null };
  campaign: {
    title: string | null;
    seasonLabel: string | null;
    brandName: string | null;
    tagHandle: string | null;
    hashtag: string | null;
    ftcNote: string | null;
  };
  /** postgameOnLight: the dark-ink Postgame mark, for the white top bar. */
  logos: { postgame: string | null; postgameOnLight: string | null; brand: string | null };
  posts: DeliverPost[];
  /** The post to open on: the first not yet posted, else the last one. */
  activePostId: string;
};

// The athlete no longer writes most of `status` (it belongs to staff), so the
// page's sent → confirmed → posted flow is derived from the timestamps the
// athlete DOES own. A status staff set directly still wins when further along.
export function athleteStage(row: Pick<PackageRow, 'status' | 'confirmed_at' | 'posted_at'>): string {
  const status = row.status ?? 'draft';
  if (row.posted_at || ['posted', 'metrics_due', 'complete'].includes(status)) return 'posted';
  if (row.confirmed_at || status === 'confirmed') return 'confirmed';
  return status;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'June', 'July', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// intended_post_date is a plain `date` ('2026-09-26'). Read it as a calendar
// day in UTC so no server timezone can shift it to the 25th.
export function formatPostDate(isoDate: string | null): string | null {
  if (!isoDate) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (Number.isNaN(d.getTime())) return null;
  return `${DAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

function slotsFor(deliverable: Deliverable | undefined, key: string | null): FileKind[] {
  const known = (deliverable?.files ?? []).filter(
    (f): f is FileKind => f === 'video' || f === 'cover' || f === 'photo'
  );
  if (known.length) return known;
  // No campaign row yet: fall back on the deliverable key alone.
  return key === 'feed' ? ['photo'] : ['video', 'cover'];
}

function stripAt(handle: string | null | undefined): string | null {
  const h = (handle ?? '').trim().replace(/^@+/, '');
  return h || null;
}

async function loadLogos(
  supabase: ReturnType<typeof createLiveServiceSupabase>,
  brandId: string | null
): Promise<{ postgame: string | null; postgameOnLight: string | null; brand: string | null; brandName: string | null }> {
  const ids = brandId ? [POSTGAME_BRAND_ID, brandId] : [POSTGAME_BRAND_ID];
  const [{ data: brands }, { data: logoRows }] = await Promise.all([
    supabase
      .from('brands')
      .select('id, name, logo_light_url, logo_dark_url, logo_primary_url, logo_url')
      .in('id', ids),
    supabase.from('brand_logos').select(BRAND_LOGO_COLUMNS).in('brand_id', ids),
  ]);

  const byId = new Map(((brands ?? []) as BrandRow[]).map((b) => [b.id, b]));
  const rows = (logoRows ?? []) as BrandLogoRow[];
  const rowsFor = (id: string) => rows.filter((r) => r.brand_id === id);

  // Postgame sits on the dark page: its on_black lockup, else the light-ink
  // column. The brand sits on an off-white plate: its on_white lockup, else
  // the dark-ink column. Never the opposite ink (see brand-logo.ts).
  const postgame =
    resolveBrandLogo(rowsFor(POSTGAME_BRAND_ID), { surface: 'dark', prefer: 'lockup' })?.url ??
    pickBrandLogo(byId.get(POSTGAME_BRAND_ID), 'dark')?.url ??
    null;
  const brand = brandId ? plateLogo(brandId, byId.get(brandId), rowsFor(brandId)) : null;

  // The white top bar needs the opposite: Postgame's dark-ink file.
  const postgameOnLight = byId.get(POSTGAME_BRAND_ID)?.logo_dark_url || null;

  return { postgame, postgameOnLight, brand, brandName: brandId ? byId.get(brandId)?.name?.trim() || null : null };
}

// True when a logo's measured ink is light enough to vanish on the off-white
// plate (#FAF8F5). sRGB relative luminance; anything above 0.6 is light ink.
function isLightInk(hex: string | null | undefined): boolean {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex?.trim() ?? '');
  if (!m) return false;
  const lin = (c: string) => {
    const v = parseInt(c, 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const L = 0.2126 * lin(m[1]) + 0.7152 * lin(m[2]) + 0.0722 * lin(m[3]);
  return L > 0.6;
}

// The brand logo for the off-white plate.
//
// brand_logos' variant is not always right: Postgame's on_white lockup is
// measured at ink #FAE9E3 — white on white. So the plate never trusts the
// label alone. For Postgame, or when the chosen file's measured ink is light,
// it uses the brand's dark-ink column (logo_dark_url = dark ink, for light
// grounds). No dark-ink file → no logo, never an invisible one.
function plateLogo(brandId: string, brand: BrandRow | undefined, rows: BrandLogoRow[]): string | null {
  const resolved = resolveBrandLogo(rows, { surface: 'light', prefer: 'lockup' });
  if (brandId === POSTGAME_BRAND_ID || (resolved && isLightInk(resolved.inkHex))) {
    return brand?.logo_dark_url || null;
  }
  return resolved?.url ?? pickBrandLogo(brand, 'light')?.url ?? null;
}

// Tokens exist in three shapes: crypto.randomUUID() / the column default
// (36 chars), randomBytes(24).toString('hex') (48), and the 12-hex tokens on
// every row loaded 2026-09-01/02. All hex-and-dash, so reject anything else
// before a query is ever made — but do not tighten the length floor without
// checking the live rows, or real links 404.
const TOKEN_RE = /^[0-9a-f-]{12,64}$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPlausibleToken(token: unknown): token is string {
  return typeof token === 'string' && TOKEN_RE.test(token);
}

/** A postId from the browser is only ever a uuid. Checked before any query. */
export function isPlausiblePostId(id: unknown): id is string {
  return typeof id === 'string' && UUID_RE.test(id);
}

async function loadRow(token: string): Promise<PackageRow | null> {
  if (!isPlausibleToken(token)) return null;
  const supabase = createLiveServiceSupabase();
  const { data, error } = await supabase
    .from('posting_packages')
    .select(READ_COLUMNS)
    .eq('delivery_token', token)
    .maybeSingle();
  if (error) {
    console.error('deliver: package lookup failed', error);
    return null;
  }
  return (data as PackageRow | null) ?? null;
}

/**
 * Every post belonging to the token's athlete, the token's own row included.
 *
 * Grouped on (posting_campaign_id, athlete_key). A row with no athlete_key —
 * only possible before migration 074's backfill runs — degrades to just that
 * row rather than guessing at a grouping, so the page stays correct.
 */
async function loadAthletePosts(row: PackageRow): Promise<PackageRow[]> {
  if (!row.athlete_key || !row.posting_campaign_id) return [row];

  const supabase = createLiveServiceSupabase();
  const { data, error } = await supabase
    .from('posting_packages')
    .select(READ_COLUMNS)
    .eq('posting_campaign_id', row.posting_campaign_id)
    .eq('athlete_key', row.athlete_key);
  if (error) {
    console.error('deliver: sibling lookup failed', error);
    return [row];
  }
  // Cast through unknown: the generated types don't narrow a multi-row select
  // built from a joined column string, the way they do for maybeSingle().
  const rows = (data as unknown as PackageRow[] | null) ?? [];
  // Never lose the token's own row to a race or a filter.
  return rows.some((r) => r.id === row.id) ? rows : [...rows, row];
}

async function loadPhotos(packageIds: string[]): Promise<Map<string, DeliverPhoto[]>> {
  const byPackage = new Map<string, DeliverPhoto[]>();
  if (!packageIds.length) return byPackage;

  const supabase = createLiveServiceSupabase();
  const { data, error } = await supabase
    .from('posting_package_files')
    .select('package_id, position, url, file_name')
    .in('package_id', packageIds)
    .eq('kind', 'photo')
    .order('position', { ascending: true });
  if (error) {
    // A missing table (before migration 074) must not take the page down:
    // the Feed post simply renders its pending state.
    console.error('deliver: photo lookup failed', error);
    return byPackage;
  }
  for (const p of (data as PhotoRow[] | null) ?? []) {
    const list = byPackage.get(p.package_id) ?? [];
    list.push({ url: p.url, position: p.position, fileName: p.file_name });
    byPackage.set(p.package_id, list);
  }
  return byPackage;
}

/**
 * Per-platform links for these posts. Before migration 075 the table does not
 * exist; that is logged and treated as "no links yet" so the page still works.
 */
type LinkMaps = {
  links: Map<string, Partial<Record<Platform, string>>>;
  codes: Map<string, Partial<Record<CodePlatform, string>>>;
};

async function loadLinks(packageIds: string[]): Promise<LinkMaps> {
  const out: LinkMaps = { links: new Map(), codes: new Map() };
  if (!packageIds.length) return out;
  const supabase = createLiveServiceSupabase();
  type LinkRow = { package_id: string; platform: Platform; url: string; ad_code?: string | null };
  const first = await supabase
    .from('posting_package_links')
    .select('package_id, platform, url, ad_code')
    .in('package_id', packageIds);
  let data = first.data as LinkRow[] | null;
  let error = first.error;
  if (error?.code === UNDEFINED_COLUMN) {
    // Before migration 101: links still load, just without codes.
    const retry = await supabase
      .from('posting_package_links')
      .select('package_id, platform, url')
      .in('package_id', packageIds);
    data = retry.data as LinkRow[] | null;
    error = retry.error;
  }
  if (error) {
    console.error('deliver: link lookup failed', error);
    return out;
  }
  const rows = data ?? [];
  for (const r of rows) {
    const cur = out.links.get(r.package_id) ?? {};
    cur[r.platform] = r.url;
    out.links.set(r.package_id, cur);
    if (r.ad_code && (CODE_PLATFORMS as string[]).includes(r.platform)) {
      const c = out.codes.get(r.package_id) ?? {};
      c[r.platform as CodePlatform] = r.ad_code;
      out.codes.set(r.package_id, c);
    }
  }
  return out;
}

/** The Story screenshot per post (kind 'story_screenshot'), if any. */
async function loadStories(packageIds: string[]): Promise<Map<string, { url: string }>> {
  const byPackage = new Map<string, { url: string }>();
  if (!packageIds.length) return byPackage;
  const { data, error } = await createLiveServiceSupabase()
    .from('posting_package_files')
    .select('package_id, url')
    .in('package_id', packageIds)
    .eq('kind', 'story_screenshot');
  if (error) {
    console.error('deliver: story lookup failed', error);
    return byPackage;
  }
  for (const r of (data as { package_id: string; url: string }[] | null) ?? []) {
    byPackage.set(r.package_id, { url: r.url });
  }
  return byPackage;
}

export async function loadDeliverView(token: string): Promise<DeliverView | null> {
  const row = await loadRow(token);
  if (!row) return null;

  const supabase = createLiveServiceSupabase();
  let campaign: CampaignRow | null = null;
  if (row.posting_campaign_id) {
    const { data, error } = await supabase
      .from('posting_campaigns')
      .select('brand_id, title, season_label, tag_handle, hashtag, ftc_note, deliverables')
      .eq('id', row.posting_campaign_id)
      .maybeSingle();
    if (error) console.error('deliver: campaign lookup failed', error);
    campaign = (data as CampaignRow | null) ?? null;
  }

  const deliverables = campaign?.deliverables ?? [];
  const rows = await loadAthletePosts(row);
  const ids = rows.map((r) => r.id);
  const [photos, logos, { links, codes }, stories] = await Promise.all([
    loadPhotos(ids),
    loadLogos(supabase, campaign?.brand_id ?? null),
    loadLinks(ids),
    loadStories(ids),
  ]);

  // Date first (undated posts last), then campaign order (reel = 1, feed = 2)
  // to break ties, so posts come out in the order the athlete posts them.
  const orderOf = (key: string | null) => {
    const i = deliverables.findIndex((d) => d.key === key);
    if (i < 0) return Number.MAX_SAFE_INTEGER;
    return deliverables[i].order ?? i + 1;
  };
  const sorted = rows.slice().sort((a, b) => {
    const byDate = (a.intended_post_date ?? '9999-12-31').localeCompare(b.intended_post_date ?? '9999-12-31');
    if (byDate !== 0) return byDate;
    return orderOf(a.deliverable_key) - orderOf(b.deliverable_key);
  });

  const posts: DeliverPost[] = sorted.map((r) => {
    const deliverable = deliverables.find((d) => d.key === r.deliverable_key);
    return {
      postId: r.id,
      deliverableKey: r.deliverable_key,
      label: deliverable?.label ?? null,
      date: r.intended_post_date,
      dateLabel: r.post_date_label?.trim() || formatPostDate(r.intended_post_date),
      dateConditional: !!r.date_conditional,
      status: athleteStage(r),
      caption: {
        text: r.caption_medium?.trim() || r.caption_short?.trim() || r.caption_long?.trim() || null,
        status: r.caption_status,
      },
      files: {
        video: r.video_url,
        cover: r.cover_url,
        photos: photos.get(r.id) ?? [],
        videoStatus: r.video_status,
        slots: slotsFor(deliverable, r.deliverable_key),
      },
      walkthrough: deliverable?.walkthrough ?? null,
      platforms: deliverable?.platforms ?? [],
      req: requirementsFor(deliverable),
      link: { liveUrl: r.live_url, postedAt: r.posted_at },
      links: {
        // live_url has always held the Instagram link; keep reading it for
        // any row written before the links table existed.
        ...(r.live_url ? { instagram: r.live_url } : {}),
        ...(links.get(r.id) ?? {}),
      },
      codes: codes.get(r.id) ?? {},
      ...(stories.get(r.id) ? { storyScreenshot: stories.get(r.id) } : {}),
    };
  });

  const activePostId = (posts.find((p) => p.status !== 'posted') ?? posts[posts.length - 1]).postId;

  return {
    athlete: {
      name: row.athlete_name,
      school: row.school?.trim() || null,
      handle: stripAt(row.ig_handle),
    },
    campaign: {
      title: campaign?.title ?? null,
      seasonLabel: campaign?.season_label ?? null,
      brandName: logos.brandName,
      tagHandle: stripAt(campaign?.tag_handle),
      hashtag: campaign?.hashtag ?? null,
      ftcNote: campaign?.ftc_note ?? row.ftc_note,
    },
    logos: { postgame: logos.postgame, postgameOnLight: logos.postgameOnLight, brand: logos.brand },
    posts,
    activePostId,
  };
}

/**
 * The state one post is in, for the write routes.
 *
 * `postId` must name a post belonging to the SAME athlete as `token` — same
 * posting_campaign_id and athlete_key. Anything else returns null and the
 * route answers 404, so a token can never move another athlete's post. Left
 * out, it means the token's own row.
 */
export async function loadPackageState(
  token: string,
  postId?: string | null
): Promise<
  | (Pick<PackageRow, 'id' | 'status' | 'confirmed_at' | 'posted_at' | 'live_url'> & { stage: string })
  | null
> {
  const row = await loadRow(token);
  if (!row) return null;

  let target: PackageRow = row;
  if (postId && postId !== row.id) {
    if (!isPlausiblePostId(postId)) return null;
    const sibling = (await loadAthletePosts(row)).find((r) => r.id === postId);
    if (!sibling) return null;
    target = sibling;
  }

  return {
    id: target.id,
    status: target.status,
    confirmed_at: target.confirmed_at,
    posted_at: target.posted_at,
    live_url: target.live_url,
    stage: athleteStage(target),
  };
}

// The only columns an athlete may write. Anything else in a caller's object
// is dropped here, so a route cannot widen the write by accident.
// posted_at / status are NOT here: since migration 075 only maybeMarkPosted()
// sets them, once every step the post's campaign asks for is in.
type AthleteWrite = Partial<Pick<PackageRow, 'confirmed_at' | 'live_url'>>;

/**
 * Write the athlete-owned columns of ONE post.
 *
 * The post is re-resolved from the token here — the caller's postId is never
 * trusted straight into the WHERE clause — so the write can only ever land on
 * a row belonging to this token's athlete.
 */
export async function writeAthleteFields(
  token: string,
  postId: string | null | undefined,
  fields: AthleteWrite
): Promise<{ ok: true } | { ok: false; error: string }> {
  const state = await loadPackageState(token, postId);
  if (!state) return { ok: false, error: 'Package not found' };

  const patch: AthleteWrite = {};
  if ('confirmed_at' in fields) patch.confirmed_at = fields.confirmed_at;
  if ('live_url' in fields) patch.live_url = fields.live_url;
  if (Object.keys(patch).length === 0) return { ok: true };

  const supabase = createLiveServiceSupabase();
  const { error } = await supabase
    .from('posting_packages')
    .update(patch)
    .eq('id', state.id);
  if (error) {
    console.error('deliver: athlete write failed', error);
    return { ok: false, error: 'Could not save. Please try again.' };
  }
  return { ok: true };
}

/** Postgame's logo for the dark page, for the invalid-link screen. */
export async function loadPostgameLogo(): Promise<string | null> {
  return (await loadLogos(createLiveServiceSupabase(), null)).postgame;
}

/**
 * Postgame's logo (for a dark ground) and a brand's logo (for its off-white
 * plate), plus the brand's name. Same lookup as the athlete page, reused by
 * the staff editor (/api/posting-campaigns).
 */
export async function loadBrandLockup(
  brandId: string | null
): Promise<{ postgame: string | null; postgameOnLight: string | null; brand: string | null; brandName: string | null }> {
  return loadLogos(createLiveServiceSupabase(), brandId);
}

// ============================================================
// Every platform (migration 075)
// ============================================================

export type AthleteSubmitResult =
  | { ok: true }
  | { ok: false; status: 400 | 404 | 409 | 413 | 500 | 503; error: string };

/** Already-have messages, shown as-is on the athlete page. */
export const ALREADY_HAVE_LINK = "We already have this link. Text us if it's wrong.";
export const ALREADY_HAVE_STORY = "We already have your Story screenshot. Text us if it's wrong.";

const UNIQUE_VIOLATION = '23505';
const UNDEFINED_TABLE = '42P01';
const UNDEFINED_COLUMN = '42703';

/**
 * THE payment trigger. Marks one post Posted — status 'posted', posted_at
 * now — only when every step the post's campaign asks for is in. For Cane's
 * that is all four (Instagram, TikTok and X link rows with their ad codes,
 * and a Story screenshot); other campaigns list fewer in
 * posting_campaigns.deliverables (see post-requirements.ts). Runs after every
 * athlete link / screenshot write.
 *
 * Once only: the update is conditioned on posted_at still being null, so two
 * writes landing together can't both stamp it, and a post already marked
 * (by staff, or earlier) is never re-stamped.
 */
/** The steps one post asks for, from its campaign's deliverables list. */
async function loadRequirements(packageId: string): Promise<PostRequirements> {
  const supabase = createLiveServiceSupabase();
  const { data: pkg, error } = await supabase
    .from('posting_packages')
    .select('deliverable_key, posting_campaign_id')
    .eq('id', packageId)
    .maybeSingle();
  const row = pkg as { deliverable_key: string | null; posting_campaign_id: string | null } | null;
  if (error || !row?.posting_campaign_id) {
    if (error) console.error('deliver: requirements lookup failed', error);
    return requirementsFor(null);
  }
  const { data: campaign, error: campaignError } = await supabase
    .from('posting_campaigns')
    .select('deliverables')
    .eq('id', row.posting_campaign_id)
    .maybeSingle();
  if (campaignError) console.error('deliver: requirements lookup failed', campaignError);
  const list = ((campaign as { deliverables: Deliverable[] | null } | null)?.deliverables ?? []) as Deliverable[];
  return requirementsFor(list.find((d) => d.key === row.deliverable_key) ?? null);
}

export async function maybeMarkPosted(packageId: string): Promise<boolean> {
  const supabase = createLiveServiceSupabase();
  const [{ data: links, error: linkError }, { count: stories, error: storyError }] = await Promise.all([
    supabase.from('posting_package_links').select('platform, ad_code').eq('package_id', packageId),
    supabase
      .from('posting_package_files')
      .select('id', { count: 'exact', head: true })
      .eq('package_id', packageId)
      .eq('kind', 'story_screenshot'),
  ]);
  if (linkError || storyError) {
    console.error('deliver: posted check failed', linkError ?? storyError);
    return false;
  }
  const rows = (links as { platform: string; ad_code: string | null }[] | null) ?? [];
  const have = new Set(rows.map((l) => l.platform));
  const coded = new Set(rows.filter((l) => !!l.ad_code?.trim()).map((l) => l.platform));

  // Which steps this post's campaign asks for. If the campaign can't be read,
  // fall back on the full Cane's set: never mark Posted on less than intended.
  const req = await loadRequirements(packageId);
  const complete = allStepsDone(req, {
    links: Object.fromEntries(PLATFORMS.map((p) => [p, have.has(p)])),
    codes: Object.fromEntries(CODE_PLATFORMS.map((p) => [p, coded.has(p)])),
    story: (stories ?? 0) > 0,
  });
  if (!complete) return false;

  const { data, error } = await supabase
    .from('posting_packages')
    .update({ status: 'posted', posted_at: new Date().toISOString() })
    .eq('id', packageId)
    .is('posted_at', null)
    .select('id');
  if (error) {
    console.error('deliver: marking posted failed', error);
    return false;
  }
  return ((data as unknown[] | null) ?? []).length > 0;
}

/**
 * Save one platform's link for one of the token's athlete's posts.
 * The URL must already be checked (checkPlatformLink). Never overwrites: an
 * existing row for that platform is a 409. The Instagram link is also written
 * to live_url, which everything that predates 075 reads.
 */
export async function writeLink(
  token: string,
  postId: string | null | undefined,
  platform: Platform,
  url: string
): Promise<AthleteSubmitResult> {
  const state = await loadPackageState(token, postId);
  if (!state) return { ok: false, status: 404, error: 'Package not found' };

  const supabase = createLiveServiceSupabase();
  const { data: existing, error: readError } = await supabase
    .from('posting_package_links')
    .select('id')
    .eq('package_id', state.id)
    .eq('platform', platform)
    .maybeSingle();
  if (readError) {
    console.error('deliver: link read failed', readError);
    return readError.code === UNDEFINED_TABLE
      ? { ok: false, status: 503, error: 'Saving links opens soon. Text us your link for now.' }
      : { ok: false, status: 500, error: 'Could not save. Please try again.' };
  }
  // The legacy column counts as "already have it" for Instagram too.
  if (existing || (platform === 'instagram' && state.live_url)) {
    return { ok: false, status: 409, error: ALREADY_HAVE_LINK };
  }

  const { error: insertError } = await supabase
    .from('posting_package_links')
    .insert({ package_id: state.id, platform, url });
  if (insertError) {
    if (insertError.code === UNIQUE_VIOLATION) return { ok: false, status: 409, error: ALREADY_HAVE_LINK };
    console.error('deliver: link write failed', insertError);
    return { ok: false, status: 500, error: 'Could not save. Please try again.' };
  }

  if (platform === 'instagram') {
    const { error } = await supabase
      .from('posting_packages')
      .update({ live_url: url })
      .eq('id', state.id)
      .is('live_url', null);
    if (error) console.error('deliver: live_url mirror failed', error);
  }

  // Copy the link into the campaign's tracking sheet, if it has one.
  // Best effort — never fails the athlete's save.
  await mirrorLinkToSheet(state.id, platform, url);

  await maybeMarkPosted(state.id);
  return { ok: true };
}

// ---- ad codes (migration 101) -------------------------------------------------

export const ALREADY_HAVE_CODE = "We already have your code. Text us if it's wrong.";

/**
 * Save the Instagram ad code or TikTok Spark code for one of the token's
 * athlete's posts. The code must already be checked (checkAdCode). It goes on
 * that platform's link row, so the link has to be in first (409 otherwise).
 * Never overwrites: a row that already has a code is a 409.
 */
export async function writeCode(
  token: string,
  postId: string | null | undefined,
  platform: CodePlatform,
  code: string
): Promise<AthleteSubmitResult> {
  const state = await loadPackageState(token, postId);
  if (!state) return { ok: false, status: 404, error: 'Package not found' };

  const supabase = createLiveServiceSupabase();
  const { data: row, error: readError } = await supabase
    .from('posting_package_links')
    .select('id, ad_code')
    .eq('package_id', state.id)
    .eq('platform', platform)
    .maybeSingle();
  if (readError) {
    console.error('deliver: code read failed', readError);
    return readError.code === UNDEFINED_COLUMN || readError.code === UNDEFINED_TABLE
      ? { ok: false, status: 503, error: 'Saving codes opens soon. Text us your code for now.' }
      : { ok: false, status: 500, error: 'Could not save. Please try again.' };
  }

  let linkRowId = (row as { id: string; ad_code: string | null } | null)?.id ?? null;
  if ((row as { ad_code: string | null } | null)?.ad_code) {
    return { ok: false, status: 409, error: ALREADY_HAVE_CODE };
  }

  // An Instagram link saved before migration 075 lives only in live_url:
  // give it its link row now so the code has somewhere to go.
  if (!linkRowId && platform === 'instagram' && state.live_url) {
    const { data: made, error: makeError } = await supabase
      .from('posting_package_links')
      .insert({ package_id: state.id, platform, url: state.live_url })
      .select('id')
      .maybeSingle();
    if (makeError) {
      console.error('deliver: legacy link row failed', makeError);
      return { ok: false, status: 500, error: 'Could not save. Please try again.' };
    }
    linkRowId = (made as { id: string } | null)?.id ?? null;
  }
  if (!linkRowId) {
    return { ok: false, status: 409, error: 'Save the link to your post first, then paste your code.' };
  }

  const { data: updated, error: writeError } = await supabase
    .from('posting_package_links')
    .update({ ad_code: code, ad_code_submitted_at: new Date().toISOString() })
    .eq('id', linkRowId)
    .is('ad_code', null)
    .select('id');
  if (writeError) {
    console.error('deliver: code write failed', writeError);
    return { ok: false, status: 500, error: 'Could not save. Please try again.' };
  }
  if (!((updated as unknown[] | null) ?? []).length) {
    return { ok: false, status: 409, error: ALREADY_HAVE_CODE };
  }

  // Copy the code into the campaign's tracking sheet, next to the link.
  // Best effort — never fails the athlete's save.
  await mirrorCodeToSheet(state.id, platform, code);

  await maybeMarkPosted(state.id);
  return { ok: true };
}

// ---- Story screenshot -------------------------------------------------------

export const STORY_MAX_BYTES = 10 * 1024 * 1024;
const STORY_BUCKET = 'campaign-media';
const STORY_TYPES: Record<string, { ext: string; mime: string }> = {
  jpeg: { ext: 'jpg', mime: 'image/jpeg' },
  png: { ext: 'png', mime: 'image/png' },
  webp: { ext: 'webp', mime: 'image/webp' },
  heic: { ext: 'heic', mime: 'image/heic' },
  heif: { ext: 'heif', mime: 'image/heif' },
};
const DECLARED_OK = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', '', 'application/octet-stream']);

/** What the file's first bytes say it is — never what it claims to be. */
export function sniffImage(bytes: Uint8Array): keyof typeof STORY_TYPES | null {
  const b = bytes;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'png';
  const ascii = (from: number, to: number) => String.fromCharCode(...Array.from(b.subarray(from, to)));
  if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (b.length >= 12 && ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'].includes(brand)) return 'heic';
    if (['mif1', 'msf1', 'heif'].includes(brand)) return 'heif';
  }
  return null;
}

/**
 * Store the Story screenshot for one of the token's athlete's posts.
 * Checked by magic bytes, 10 MB max, uploaded server-side with the service
 * role to campaign-media at posting/story-screenshots/<package>/<uuid>.<ext>.
 * Never overwrites (409). A failed row insert removes the upload again.
 */
export async function writeStoryScreenshot(
  token: string,
  postId: string | null | undefined,
  file: { bytes: Uint8Array; declaredType: string; name: string }
): Promise<AthleteSubmitResult> {
  const state = await loadPackageState(token, postId);
  if (!state) return { ok: false, status: 404, error: 'Package not found' };

  const tooBig = "That didn't upload. Try a smaller screenshot.";
  if (file.bytes.byteLength === 0 || file.bytes.byteLength > STORY_MAX_BYTES) {
    return { ok: false, status: file.bytes.byteLength ? 413 : 400, error: tooBig };
  }
  const kind = sniffImage(file.bytes);
  if (!kind || !DECLARED_OK.has(file.declaredType.toLowerCase())) {
    return { ok: false, status: 400, error: 'That needs to be a screenshot (a JPG, PNG, WEBP or HEIC image).' };
  }

  const supabase = createLiveServiceSupabase();
  const { data: existing, error: readError } = await supabase
    .from('posting_package_files')
    .select('id')
    .eq('package_id', state.id)
    .eq('kind', 'story_screenshot')
    .maybeSingle();
  if (readError) {
    console.error('deliver: story read failed', readError);
    return { ok: false, status: 500, error: tooBig };
  }
  if (existing) return { ok: false, status: 409, error: ALREADY_HAVE_STORY };

  const { ext, mime } = STORY_TYPES[kind];
  const storagePath = `posting/story-screenshots/${state.id}/${randomUUID()}.${ext}`;
  const { error: uploadError } = await supabase.storage
    .from(STORY_BUCKET)
    .upload(storagePath, file.bytes, { contentType: mime, cacheControl: '3600', upsert: false });
  if (uploadError) {
    console.error('deliver: story upload failed', uploadError);
    return { ok: false, status: 500, error: tooBig };
  }
  const { data: pub } = supabase.storage.from(STORY_BUCKET).getPublicUrl(storagePath);

  const { error: insertError } = await supabase.from('posting_package_files').insert({
    package_id: state.id,
    kind: 'story_screenshot',
    position: 0,
    url: pub.publicUrl,
    storage_path: storagePath,
    file_name: file.name.slice(0, 200) || `story.${ext}`,
  });
  if (insertError) {
    await supabase.storage.from(STORY_BUCKET).remove([storagePath]);
    if (insertError.code === UNIQUE_VIOLATION) return { ok: false, status: 409, error: ALREADY_HAVE_STORY };
    console.error('deliver: story row failed', insertError);
    // Before 075 the kind check rejects 'story_screenshot' (23514).
    return insertError.code === '23514'
      ? { ok: false, status: 503, error: 'Screenshot upload opens soon. Text us your screenshot for now.' }
      : { ok: false, status: 500, error: tooBig };
  }

  // Copy it into the athlete's Drive folder and put that link in the
  // campaign's sheet, if it has one. Best effort — never fails the save.
  await mirrorStoryToDriveAndSheet(state.id, { bytes: file.bytes, mime, ext });

  await maybeMarkPosted(state.id);
  return { ok: true };
}
