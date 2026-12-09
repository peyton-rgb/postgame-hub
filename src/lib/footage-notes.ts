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
// (/api/cron/footage-notes) fetches that one image, cuts it into a top half
// and a bottom half so each frame stays large enough to read, and asks Claude
// to describe what happens. These helpers do the arithmetic around that:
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
 * Split the sheet into a top band and a bottom band (one band if it only has
 * one row). Two bands keep each frame about twice as large as sending the
 * whole sheet as one picture.
 */
export function splitSheet(layout: SheetLayout): SheetPart[] {
  const usedRows = Math.min(layout.rows, Math.ceil(layout.frames / layout.cols));
  const band = (firstRow: number, rowCount: number): SheetPart => ({
    top: firstRow * (layout.tileH + layout.pad),
    height: rowCount * (layout.tileH + layout.pad) - layout.pad,
    firstFrame: firstRow * layout.cols + 1,
    lastFrame: Math.min(layout.frames, (firstRow + rowCount) * layout.cols),
    rows: rowCount,
  });
  if (usedRows <= 1) return [band(0, 1)];
  const topRows = Math.ceil(usedRows / 2);
  return [band(0, topRows), band(topRows, usedRows - topRows)];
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
export function fitSize(width: number, height: number): { width: number; height: number; tokens: number } {
  const tokens = (w: number, h: number) => Math.ceil(w / 28) * Math.ceil(h / 28);
  let scale = Math.min(1, MAX_EDGE / Math.max(width, height), Math.sqrt((MAX_TOKENS * 784) / (width * height)));
  let w = Math.max(1, Math.floor(width * scale));
  let h = Math.max(1, Math.floor(height * scale));
  // Rounding up to whole patches can tip it just over; step down until it fits.
  while (tokens(w, h) > MAX_TOKENS && scale > 0.05) {
    scale *= 0.98;
    w = Math.max(1, Math.floor(width * scale));
    h = Math.max(1, Math.floor(height * scale));
  }
  return { width: w, height: h, tokens: tokens(w, h) };
}

/** The sentence that tells Claude how to read the pictures it is given. */
export function describeParts(layout: SheetLayout, parts: SheetPart[], durationSeconds: number | null): string {
  const lines = parts.map(
    (p, i) =>
      `Image ${i + 1} holds frames ${p.firstFrame} to ${p.lastFrame}: ${p.rows} row${p.rows === 1 ? "" : "s"} of ${layout.cols}, read left to right, then top to bottom.`
  );
  const length =
    durationSeconds && durationSeconds > 0
      ? `The clip is ${durationSeconds.toFixed(1)} seconds long, so each frame is about ${(durationSeconds / layout.frames).toFixed(2)} seconds after the one before it.`
      : "The clip's length is unknown.";
  return [
    `These are ${layout.frames} frames taken at even steps across one video clip, numbered 1 to ${layout.frames} in time order.`,
    ...lines,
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
export const PEOPLE = ["none", "one", "two", "small group", "crowd"] as const;

export type CleanMoment = { start_frame: number; end_frame: number; what: string };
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
};

const text = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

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

  return {
    summary,
    kind,
    setting: text(r.setting, 200) || null,
    people_count: people,
    shot_types: list(r.shot_types, 12, 40),
    visible_brands: list(r.visible_brands, 12, 60),
    products: list(r.products, 12, 60),
    text_on_screen: list(r.text_on_screen, 12, 120),
    usable_for: list(r.usable_for, 8, 60),
    quality_flags: list(r.quality_flags, 8, 40),
    moments,
  };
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
- Never name a person and never guess who someone is. Describe people by what they wear and do (for example "player in a red number 12 jersey").
- List a brand only when its logo or name is readable in a frame.
- "raw" means untouched camera footage: one continuous shot or a few takes, no graphics. "edit" means a finished or partly finished cut: several different scenes, titles, logos or end cards. "graphic" means a title card, animation or screen recording with no live footage.
- A moment is a stretch of frames showing the same thing. Give each one its first and last frame number. Cover the whole clip. A single continuous shot is one moment.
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
