// ============================================================
// Footage notes — the pure helpers.
//
// Step 2 of the footage catalog. Step 1 (frameio-inventory) lists every file.
// This step writes down what each VIDEO shows, so Claude can know the library
// before anyone asks for a clip.
//
// HOW A VIDEO IS "WATCHED" WITHOUT DOWNLOADING IT
// Frame.io already makes a contact sheet for every video: one image holding
// 100 frames spread evenly across the clip, in a 10 x 10 grid. The route
// (/api/cron/footage-notes) fetches that one image, cuts it into its rows
// (ten frames each), labels every row with its frame numbers and times, and
// asks Claude to describe what happens. These helpers do the arithmetic:
// where the grid lines are, which frame is which second, and tidying the
// answer before it is saved.
//
// Nothing here talks to the network or the database, so it is tested with
// `npm test` (see footage-notes.test.ts).
// ============================================================

/** Layout Frame.io reports for a contact sheet (media_links.scrub_sheet.metadata). */
export type SheetMeta = {
  frames?: number | null;
  padding?: number | null;
  thumb_width?: number | null;
  thumb_height?: number | null;
} | null;

export type SheetLayout = {
  frames: number; // how many frames the sheet holds
  cols: number;
  rows: number;
  tileW: number;
  tileH: number;
  pad: number;
};

/**
 * Work out the grid from Frame.io's numbers plus the real image size.
 *
 * Columns and rows are measured from the image rather than trusted from the
 * metadata, because the tile-count fields have been described two different
 * ways. Returns null when the numbers do not describe a usable grid.
 */
export function layoutFrom(meta: SheetMeta, imageWidth: number, imageHeight: number): SheetLayout | null {
  const tileW = Number(meta?.thumb_width ?? 0);
  const tileH = Number(meta?.thumb_height ?? 0);
  const pad = Math.max(0, Number(meta?.padding ?? 0));
  if (!(tileW > 0) || !(tileH > 0) || !(imageWidth > 0) || !(imageHeight > 0)) return null;
  const cols = Math.round((imageWidth + pad) / (tileW + pad));
  const rows = Math.round((imageHeight + pad) / (tileH + pad));
  if (cols < 1 || rows < 1) return null;
  const declared = Number(meta?.frames ?? 0);
  const frames = declared > 0 ? Math.min(declared, cols * rows) : cols * rows;
  return { frames, cols, rows, tileW, tileH, pad };
}

export type SheetPart = {
  /** Pixel band to cut from the sheet. */
  top: number;
  height: number;
  /** 1-based frame numbers this band holds. */
  firstFrame: number;
  lastFrame: number;
  rows: number;
};

/**
 * Split the sheet into one band per row of frames.
 *
 * The first version sent two tall bands of five rows each. The pilot showed
 * Claude describing the right things at the wrong times: rows of near-identical
 * frames are easy to miscount, so a moment that ran to frame 60 was filed as
 * ending at frame 30. One row per picture, each introduced by its own frame
 * numbers (see partCaption), leaves nothing to count but ten frames across.
 * The frames come out the same size as before, because the width is what
 * limits them.
 */
export function splitSheet(layout: SheetLayout): SheetPart[] {
  const usedRows = Math.max(1, Math.min(layout.rows, Math.ceil(layout.frames / layout.cols)));
  const parts: SheetPart[] = [];
  for (let row = 0; row < usedRows; row++) {
    parts.push({
      top: row * (layout.tileH + layout.pad),
      height: layout.tileH,
      firstFrame: row * layout.cols + 1,
      lastFrame: Math.min(layout.frames, (row + 1) * layout.cols),
      rows: 1,
    });
  }
  return parts;
}

/** 75 -> "1:15". Whole seconds are plenty for finding a shot. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The line of text placed directly before a row's picture. */
export function partCaption(part: SheetPart, layout: SheetLayout, durationSeconds: number | null): string {
  const span = frameSpan(part.firstFrame, part.lastFrame, layout.frames, durationSeconds);
  const when = span.start === null || span.end === null ? "" : ` (${clock(span.start)} to ${clock(span.end)})`;
  return `Frames ${part.firstFrame} to ${part.lastFrame}${when}, left to right:`;
}

/**
 * The size to shrink a band to before sending it.
 *
 * Claude bills a picture by its area (one token per 28 x 28 pixel patch) and
 * reads at most MAX_TOKENS patches or MAX_EDGE pixels on the long side; a
 * bigger picture is shrunk on arrival anyway. Shrinking it here keeps the cost
 * per video predictable. Never enlarges.
 */
export const MAX_EDGE = 2576;
export const MAX_TOKENS = 4784;
/**
 * Picture budget for one whole sheet, shared evenly between its rows (the same
 * total the two-band version used). Without it a vertical clip's tall rows
 * would cost about three times a horizontal clip's.
 */
export const SHEET_TOKENS = 2 * MAX_TOKENS;
export function fitSize(
  width: number,
  height: number,
  maxTokens: number = MAX_TOKENS
): { width: number; height: number; tokens: number } {
  const tokens = (w: number, h: number) => Math.ceil(w / 28) * Math.ceil(h / 28);
  const cap = Math.max(1, Math.min(MAX_TOKENS, Math.floor(maxTokens)));
  let scale = Math.min(1, MAX_EDGE / Math.max(width, height), Math.sqrt((cap * 784) / (width * height)));
  let w = Math.max(1, Math.floor(width * scale));
  let h = Math.max(1, Math.floor(height * scale));
  // Rounding up to whole patches can tip it just over; step down until it fits.
  while (tokens(w, h) > cap && scale > 0.05) {
    scale *= 0.98;
    w = Math.max(1, Math.floor(width * scale));
    h = Math.max(1, Math.floor(height * scale));
  }
  return { width: w, height: h, tokens: tokens(w, h) };
}

/** The sentence that tells Claude how to read the pictures it is given. */
export function describeParts(layout: SheetLayout, parts: SheetPart[], durationSeconds: number | null): string {
  const length =
    durationSeconds && durationSeconds > 0
      ? `The clip is ${durationSeconds.toFixed(1)} seconds long, so each frame is about ${(durationSeconds / layout.frames).toFixed(2)} seconds after the one before it.`
      : "The clip's length is unknown.";
  return [
    `These are ${layout.frames} frames taken at even steps across one video clip, numbered 1 to ${layout.frames} in time order.`,
    `They follow as ${parts.length} picture${parts.length === 1 ? "" : "s"}, one row of frames each. A line of text before every picture says which frame numbers it holds. Use those numbers for start_frame and end_frame.`,
    length,
  ].join("\n");
}

/** Seconds covered by a run of frames. Frame 1 starts at 0. */
export function frameSpan(
  startFrame: number,
  endFrame: number,
  frames: number,
  durationSeconds: number | null
): { start: number | null; end: number | null } {
  if (!durationSeconds || durationSeconds <= 0 || frames <= 0) return { start: null, end: null };
  const step = durationSeconds / frames;
  const round = (n: number) => Math.round(n * 100) / 100;
  return { start: round((startFrame - 1) * step), end: round(Math.min(durationSeconds, endFrame * step)) };
}

export const KINDS = ["raw", "edit", "graphic", "other"] as const;
/** Most moments asked for per clip. Fast-cut edits otherwise run out of room mid-answer. */
export const MAX_MOMENTS = 16;
export const PEOPLE = ["none", "one", "two", "small group", "crowd"] as const;

export type CleanMoment = { start_frame: number; end_frame: number; what: string };
/** A name caption, tied to the frames where it is actually printed. */
export type CleanCaption = { name: string; text: string; start_frame: number; end_frame: number };
export type CleanNotes = {
  summary: string;
  kind: (typeof KINDS)[number];
  setting: string | null;
  people_count: (typeof PEOPLE)[number] | null;
  shot_types: string[];
  visible_brands: string[];
  products: string[];
  text_on_screen: string[];
  usable_for: string[];
  quality_flags: string[];
  moments: CleanMoment[];
  captions: CleanCaption[];
};

/**
 * Where stray form markup starts in a string, or -1.
 *
 * Now and then the model fumbles the form and spills the next field into the
 * one it is writing: a pilot summary ended '...at a Cane's stand.</summary>
 * <parameter name="setting">football stadium field...'. Everything from the
 * first such tag onward is not part of the sentence.
 */
const SPILL = /<\/[a-z_:]+>|<(?:parameter|invoke|function)\b[^>]*>?/i;
export function spillIndex(s: string): number {
  const m = SPILL.exec(s);
  return m ? m.index : -1;
}

/** A field that spilled into another one ('<parameter name="setting">indoor gym'), recovered. */
export function spilled(s: string, field: string): string {
  const m = new RegExp(`<parameter name="${field}">([^<]*)`, "i").exec(s);
  return m ? m[1].trim() : "";
}

const text = (v: unknown, max: number): string => {
  if (typeof v !== "string") return "";
  const cut = spillIndex(v);
  return (cut < 0 ? v : v.slice(0, cut)).trim().slice(0, max);
};

const list = (v: unknown, maxItems: number, maxLen: number): string[] => {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of v) {
    const s = text(item, maxLen);
    const key = s.toLowerCase();
    if (!s || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Take people's names out of a description.
 *
 * WHY THIS EXISTS. Finished edits have name captions burned in. Asked nicely
 * not to, the model still wrote things like "Peyton speaks to camera" 48
 * seconds after the caption, on frames where nothing is printed, and pinned a
 * captioned name on the shot next to the right one. That is guessing who
 * someone is from how they look. A prompt reduced it; it did not stop it. So
 * the rule is enforced here instead: a name lives only in `captions`, tied to
 * the frames where it is printed, and never in a sentence.
 *
 * Removes each full name, and each single word of a name when it stands alone
 * ("Peyton speaks", "Trinidad-style player"). A name word followed by another
 * capitalised word is left, so "Manning Passing Academy" survives a caption
 * reading "Eli Manning".
 */
export function scrubNames(input: string, names: string[]): string {
  const fulls = Array.from(new Set(names.map((n) => n.trim()).filter((n) => n.length >= 3))).sort((a, b) => b.length - a.length);
  if (!fulls.length || !input) return input;
  const tail = "(?:'s|\u2019s)?(?:-(?:style|like|type|esque))?";
  const WHO = "a captioned person";
  let out = input;
  for (const full of fulls) {
    out = out.replace(new RegExp(`(?<![\\w-])${escapeRe(full)}${tail}(?![\\w-])`, "gi"), WHO);
  }
  const words = new Set<string>();
  for (const full of fulls) for (const w of full.split(/\s+/)) if (w.length >= 3 && /^[A-Z]/.test(w)) words.add(w);
  for (const w of Array.from(words)) {
    out = out.replace(new RegExp(`(?<![\\w-])${escapeRe(w)}${tail}(?![\\w-])(?!\\s+[A-Z])`, "g"), WHO);
  }
  out = out
    .replace(/\bcaptioned\s+a captioned person\b/gi, WHO)
    .replace(/a captioned person(?:\s+captioned\b)/gi, WHO)
    .replace(/\s{2,}/g, " ")
    .trim();
  // Keep sentences starting with a capital.
  out = out.replace(/([.!?]\s+)a captioned person/g, "$1A captioned person");
  return out.startsWith(WHO) ? "A" + out.slice(1) : out;
}

/**
 * Tidy Claude's answer before it is saved. Anything malformed is dropped
 * rather than guessed at: a moment with no frame numbers, a frame number
 * outside the sheet, a list that is not a list. Returns null when there is no
 * usable summary, which the caller records as an error to retry.
 */
export function cleanNotes(raw: unknown, frames: number): CleanNotes | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const summary = text(r.summary, 1200);
  if (!summary) return null;

  const kind = (KINDS as readonly string[]).includes(String(r.kind)) ? (r.kind as CleanNotes["kind"]) : "other";
  const people = (PEOPLE as readonly string[]).includes(String(r.people_count))
    ? (r.people_count as CleanNotes["people_count"])
    : null;

  const moments: CleanMoment[] = [];
  if (Array.isArray(r.moments)) {
    for (const m of r.moments) {
      if (!m || typeof m !== "object") continue;
      const mm = m as Record<string, unknown>;
      const what = text(mm.what, 400);
      let start = Math.round(Number(mm.start_frame));
      let end = Math.round(Number(mm.end_frame));
      if (!what || !Number.isFinite(start) || !Number.isFinite(end)) continue;
      if (end < start) [start, end] = [end, start];
      if (end < 1 || start > frames) continue;
      moments.push({ start_frame: Math.max(1, start), end_frame: Math.min(frames, end), what });
      if (moments.length >= 40) break;
    }
  }
  moments.sort((a, b) => a.start_frame - b.start_frame);

  const captions: CleanCaption[] = [];
  if (Array.isArray(r.captions)) {
    for (const c of r.captions) {
      if (!c || typeof c !== "object") continue;
      const cc = c as Record<string, unknown>;
      const name = text(cc.name, 80);
      const shown = text(cc.text, 160) || name;
      let start = Math.round(Number(cc.start_frame));
      let end = Math.round(Number(cc.end_frame));
      if (!name || !Number.isFinite(start) || !Number.isFinite(end)) continue;
      if (end < start) [start, end] = [end, start];
      if (end < 1 || start > frames) continue;
      captions.push({ name, text: shown, start_frame: Math.max(1, start), end_frame: Math.min(frames, end) });
      if (captions.length >= 60) break;
    }
  }
  captions.sort((a, b) => a.start_frame - b.start_frame);
  // Names come out of every sentence; they stay only in `captions` and text_on_screen.
  const names = captions.map((c) => c.name);
  const clean = (v: string) => scrubNames(v, names);
  for (const m of moments) m.what = clean(m.what);

  return {
    summary: clean(summary),
    kind,
    setting: clean(text(r.setting, 200) || text(spilled(typeof r.summary === "string" ? r.summary : "", "setting"), 200)) || null,
    people_count: people,
    shot_types: list(r.shot_types, 12, 40),
    visible_brands: list(r.visible_brands, 12, 60),
    products: list(r.products, 12, 60),
    // Room for every caption: the pilot edit with 15 name captions lost three to a limit of 12.
    text_on_screen: list([...(Array.isArray(r.text_on_screen) ? r.text_on_screen : []), ...captions.map((c) => c.text)], 40, 160),
    // A search tag with a name in it is dropped whole: the name is already in captions.
    usable_for: list(r.usable_for, 8, 60).filter((tag) => clean(tag) === tag),
    quality_flags: list(r.quality_flags, 8, 40),
    moments,
    captions,
  };
}

/** How a name caption reads in the list of moments. */
export const CAPTION_PREFIX = "Caption on screen: ";
export function captionLine(c: CleanCaption): string {
  return `${CAPTION_PREFIX}"${c.text}"`;
}

/** One block of plain text per clip, for word search. */
export function searchText(n: CleanNotes): string {
  return [
    n.summary,
    n.setting ?? "",
    n.kind,
    n.people_count ?? "",
    ...n.shot_types,
    ...n.visible_brands,
    ...n.products,
    ...n.text_on_screen,
    ...n.usable_for,
    ...n.moments.map((m) => m.what),
  ]
    .filter(Boolean)
    .join(" \n")
    .slice(0, 20000);
}

/** What Claude is asked to do with the frames. */
export const NOTES_SYSTEM = `You are cataloguing video footage for Postgame, a sports marketing agency that films college and pro athletes for brand campaigns. An editor will later search your notes to find clips, so write what is actually visible, plainly.

Rules:
- Describe only what you can see in the frames. Never guess.
- Never guess who someone is. Describe every person by what they wear and do (for example "player in a red number 12 jersey").
- Never write a person's name in summary, setting, usable_for or moments, not even when a caption shows it. When a name caption is over someone, say "captioned": "captioned man in a white cap smiles".
- Name captions and lower thirds go in captions instead, one entry each time one appears: the person's name, the full caption exactly as printed, and the first and last frame where it is visible. Other printed words (signs, titles, jersey text) go in text_on_screen.
- List a brand only when you can actually read its logo or name in a frame. If you are not sure, leave it out. Do not compare an object to a brand that is not readable on it.
- "raw" means untouched camera footage: one continuous shot or a few takes, no graphics. "edit" means a finished or partly finished cut: several different scenes, titles, logos or end cards. "graphic" means a title card, animation or screen recording with no live footage.
- A moment is a stretch of frames showing the same thing. Give each one its first and last frame number. Cover the whole clip. A single continuous shot is one moment.
- Write at most ${MAX_MOMENTS} moments. In a fast-cut edit, group neighbouring shots into sections rather than listing every cut.
- Fill in the short fields (kind, setting, people_count and the lists) before the moments.
- Keep every description short and concrete: who is in frame (by appearance), what they are doing, how the shot is framed.`;

/** The form Claude fills in. Passed to the API as a tool so the answer is always structured. */
export const NOTES_TOOL = {
  name: "save_footage_notes",
  description: "Save the notes for this clip.",
  input_schema: {
    type: "object" as const,
    properties: {
      summary: { type: "string", description: "Two or three plain sentences on what this clip shows, start to finish." },
      kind: { type: "string", enum: [...KINDS] },
      setting: { type: "string", description: "Where it is, in a few words: for example 'indoor gym', 'football field at dusk', 'restaurant counter'." },
      people_count: { type: "string", enum: [...PEOPLE] },
      shot_types: {
        type: "array",
        items: { type: "string" },
        description: "Any that apply: wide, medium, close-up, product close-up, interview, talking to camera, action, slow motion, b-roll, behind the scenes, drone, title card, end card.",
      },
      visible_brands: { type: "array", items: { type: "string" }, description: "Brands whose logo or name is readable." },
      products: { type: "array", items: { type: "string" }, description: "Products clearly shown." },
      text_on_screen: { type: "array", items: { type: "string" }, description: "Readable words: titles, captions, signs, jersey names." },
      usable_for: { type: "array", items: { type: "string" }, description: "Short tags an editor might search: for example 'smiling to camera', 'team celebration', 'food close-up'." },
      quality_flags: { type: "array", items: { type: "string" }, description: "Only real problems visible in the frames: dark, overexposed, out of focus, motion blur, obstructed." },
      captions: {
        type: "array",
        description: "Name captions and lower thirds only. Empty when there are none.",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "The person's name alone, as printed: 'Sam Lee'." },
            text: { type: "string", description: "The whole caption as printed: 'Sam Lee QB, Austin TX'." },
            start_frame: { type: "integer" },
            end_frame: { type: "integer" },
          },
          required: ["name", "text", "start_frame", "end_frame"],
        },
      },
      moments: {
        type: "array",
        items: {
          type: "object",
          properties: {
            start_frame: { type: "integer" },
            end_frame: { type: "integer" },
            what: { type: "string", description: "One short sentence." },
          },
          required: ["start_frame", "end_frame", "what"],
        },
      },
    },
    required: ["summary", "kind", "moments"],
  },
};
