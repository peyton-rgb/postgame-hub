// ============================================================
// Postgame "glass + red fill" karaoke captions (approved 2026-11-30).
//
// Turns word timings ([{start, end, word}] from transcription) into an
// .ass subtitle file that ffmpeg burns into the video.
//
// The look was matched to "CVS-TRAVEL_subtitled_v4_glass-text.mp4":
//   layer 0 "glass" - see-through white letters, thin white outline (whole line)
//   layer 1 "red"   - solid red letters, thick white outline, revealed left to right
//                     by a sliding window that follows each word as it is spoken.
//
// Placement follows Kirsten's "Safe Zone Guide_Instagram_Reels_TikTok_YT Shorts":
// letters end at y=1128 (above the like/comment/share button step), centered,
// lines no wider than 808 px. Size is 75% of the Travel reference (45 px capitals).
//
// Font: Montserrat ExtraBold (SIL Open Font License, see fonts/OFL.txt), renamed
// "Montserrat ExtraBold PG" so libass always picks this exact weight.
// ============================================================

const METRICS = require("./montserrat-extrabold-advances.json");

const DEFAULTS = {
  capScale: 0.75,      // 1.0 = Travel reference size (60 px capitals)
  bottomY: 1128,       // bottom of the letters, px from the top of a 1080x1920 frame
  centerX: 540,
  maxWidth: 808,       // px; keeps every line inside the safe zone
  pauseBreak: 0.35,    // a pause this long (seconds) starts a new line
};

// Where a line may sit (fixes from the Hub's "Fix captions" screen). bottomY is
// the bottom of the letters. The safe zone is an L: full width down to the
// like/comment/share buttons (y 1142), narrower beside them. A line at or above
// the standard spot uses the full width; a line below it is centred in the
// narrower part so it never runs under the buttons.
const POSITION = {
  min: 324,            // highest: letters start just inside the top of the safe zone (y 270)
  standard: 1128,      // the approved spot, just above the buttons
  max: 1452,           // lowest: letters end just inside the bottom of the safe zone (y 1469)
  lowerCenterX: 480,   // centre of the narrower part (x 120-839)
  lowerMaxWidth: 688,
};

function clampBottomY(y, standard = POSITION.standard) {
  const n = Math.round(Number(y));
  if (!Number.isFinite(n)) return standard;
  return Math.min(POSITION.max, Math.max(POSITION.min, n));
}

const FONT_NAME = "Montserrat ExtraBold PG";
const SCALE_X = 93.5;          // letters narrowed to match the reference width and stem
const WIDTH_SCALE = 0.9375;    // libass rendered width / font-table width (measured)
const RED = "&H0012DC&";       // #DC1200 (ASS colors are &HBBGGRR)
const WHITE = "&HFFFFFF&";
const GLASS_FILL_ALPHA = "&HB4&"; // ~30% opaque
const GLASS_EDGE_ALPHA = "&H30&"; // ~80% opaque
// Never end a line on one of these - it moves down to start the next line.
const WEAK = new Set(["FOR", "MY", "TO", "AT", "AND", "THE", "A", "YOUR", "OF", "IN", "SO", "BY", "OR"]);

function round1(x) { return Math.round(x * 10) / 10; }

function makeAdv(fontSize) {
  const avg = 650; // fallback width for a character the table doesn't have
  return (text) => {
    let w = 0;
    for (let i = 0; i < text.length; i++) {
      w += METRICS.advance[text[i]] ?? avg;
      if (i + 1 < text.length) w += METRICS.kern[text[i] + text[i + 1]] ?? 0;
    }
    return (w * fontSize) / METRICS.unitsPerEm * WIDTH_SCALE;
  };
}

// Join split pieces like "year" + "-round" back into one word.
function mergePieces(words) {
  const out = [];
  for (const { start, end, word } of words) {
    const t = String(word).trim();
    if (out.length && t.startsWith("-")) {
      const last = out[out.length - 1];
      out[out.length - 1] = { start: last.start, end, word: last.word + t };
    } else {
      out.push({ start, end, word: t });
    }
  }
  return out;
}

function stripPunct(t) {
  return t.replace(/^[.,!?;:"]+|[.,!?;:"]+$/g, "").toUpperCase();
}

function phrases(words, o, adv) {
  const out = [];
  let cur = [];
  const length = (ws) => adv(ws.map((x) => x.text).join(" "));
  for (const { start, end, word } of mergePieces(words)) {
    const text = stripPunct(word);
    if (!text) continue;
    const item = { start, end, text, stop: /[.!?,]$/.test(word.trimEnd()) };
    const last = cur[cur.length - 1];
    if (cur.length && (length([...cur, item]) > o.maxWidth || start - last.end > o.pauseBreak || last.stop)) {
      const carry = [];
      if (!last.stop && start - last.end <= o.pauseBreak) {
        while (cur.length > 2 && WEAK.has(cur[cur.length - 1].text) &&
               length([cur[cur.length - 1], ...carry, item]) <= o.maxWidth) {
          carry.unshift(cur.pop());
        }
      }
      out.push(cur);
      cur = carry;
    }
    cur.push(item);
  }
  if (cur.length) out.push(cur);
  return out;
}

function ts(x) {
  x = Math.max(0, x);
  const h = Math.floor(x / 3600), m = Math.floor((x % 3600) / 60), s = x % 60;
  return `${h}:${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
}

/** A line's words after Jake retypes it. Same number of words: each keeps its
 *  timing. A different number: the line's time is shared out by word length. */
function retime(words, text) {
  const tokens = String(text || "").split(/\s+/).map(stripPunct).filter(Boolean);
  if (!tokens.length || !words.length) return [];
  if (tokens.length === words.length) return words.map((w, i) => ({ start: w.start, end: w.end, text: tokens[i] }));
  const start = words[0].start, span = Math.max(0.05, words[words.length - 1].end - start);
  const total = tokens.reduce((n, t) => n + t.length, 0);
  let at = start;
  return tokens.map((t) => {
    const w = { start: at, end: at + (span * t.length) / total, text: t };
    at = w.end;
    return w;
  });
}

/** Tidy lines that came back from the Hub: apply retyped words, drop emptied
 *  lines, keep each position inside the safe zone. */
function normalizeLines(lines, o = DEFAULTS) {
  const out = [];
  for (const l of lines || []) {
    const src = (l.words || [])
      .map((w) => ({ start: Number(w.start), end: Number(w.end), text: stripPunct(String(w.text ?? w.word ?? "")) }))
      .filter((w) => w.text && Number.isFinite(w.start) && Number.isFinite(w.end));
    const joined = src.map((w) => w.text).join(" ");
    const wanted = l.text == null ? joined : String(l.text).split(/\s+/).map(stripPunct).filter(Boolean).join(" ");
    const words = wanted === joined ? src : retime(src, wanted);
    if (!words.length) continue;
    out.push({ words, bottomY: l.bottomY == null ? o.bottomY : clampBottomY(l.bottomY, o.bottomY) });
  }
  return out;
}

/**
 * @param {{start:number,end:number,word:string}[]} words  word timings in seconds
 * @param {Partial<typeof DEFAULTS>} [options]
 * @returns {{ ass: string, lines: {text:string,start:number,end:number,bottomY:number,words:{start:number,end:number,text:string}[]}[] }}
 */
function buildAss(words, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const adv = makeAdv(84 * o.capScale);
  const lines = phrases(words, o, adv).map((p) => ({
    words: p.map((w) => ({ start: w.start, end: w.end, text: w.text })), bottomY: o.bottomY,
  }));
  return buildAssFromLines(lines, options);
}

/**
 * Same captions from lines that are already broken up (a re-render after a fix
 * in the Hub). Each line may carry its own bottomY and retyped text.
 * @param {{words:{start:number,end:number,text:string}[], text?:string, bottomY?:number}[]} rawLines
 */
function buildAssFromLines(rawLines, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const k0 = o.capScale;
  const fontSize = 84 * k0;              // table size whose capitals are ~60 px at k0 = 1
  const assSize = Math.round(132 * k0);  // libass size that renders the same capitals
  const glassBord = round1(1.6 * k0);
  const redBord = round1(5 * k0);
  const adv = makeAdv(fontSize);

  const head = `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,${FONT_NAME},${assSize},&H00FFFFFF,&H00FFFFFF,&H00FFFFFF,&H00000000,0,0,0,0,${SCALE_X},100,0,0,1,0,0,2,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const ev = [];
  const lines = [];
  const ph = normalizeLines(rawLines, o);
  ph.forEach((line, i) => {
    const p = line.words;
    const bottomY = line.bottomY;
    const lower = bottomY > o.bottomY;                 // below the standard spot: beside the buttons
    const centerX = lower ? POSITION.lowerCenterX : o.centerX;
    const maxWidth = lower ? Math.min(o.maxWidth, POSITION.lowerMaxWidth) : o.maxWidth;
    const posY = bottomY + Math.round(39 * k0);        // \an2 anchors below the letters
    const text = p.map((w) => w.text).join(" ");
    const start = p[0].start;
    const lastEnd = p[p.length - 1].end;
    const nxt = i + 1 < ph.length ? ph[i + 1].words[0].start : lastEnd + 0.5;
    const end = nxt - lastEnd < 0.8 ? nxt : lastEnd + 0.4;
    let total = adv(text);
    // Too wide for its spot (one long word, or a line moved beside the buttons): shrink just this line.
    const k = total ? Math.min(1, maxWidth / total) : 1;
    total *= k;
    const left = centerX - total / 2;
    const pos = `\\an2\\pos(${centerX},${posY})` +
      (k < 1 ? `\\fscx${(SCALE_X * k).toFixed(1)}\\fscy${(100 * k).toFixed(1)}` : "");

    ev.push(`Dialogue: 0,${ts(start)},${ts(end)},Cap,,0,0,0,,` +
      `{${pos}\\1c${WHITE}\\1a${GLASS_FILL_ALPHA}\\3c${WHITE}\\3a${GLASS_EDGE_ALPHA}\\bord${glassBord}}${text}`);

    const y1 = bottomY - Math.round(220 * k0);
    const y2 = bottomY + Math.round(120 * k0);
    const x = (left - redBord - 2).toFixed(0);
    const tags = [`\\clip(${x},${y1},${x},${y2})`];
    p.forEach((w, j) => {
      const prefix = p.slice(0, j).map((q) => q.text).join(" ");
      let wl = left + (prefix ? adv(prefix + " ") * k : 0);
      let wr = left + adv((prefix ? prefix + " " : "") + w.text) * k;
      if (j === 0) wl = left - redBord - 2;
      if (j === p.length - 1) wr = wr + redBord + 2;
      const t1 = Math.trunc((w.start - start) * 1000);
      const t2 = Math.max(t1 + 40, Math.trunc((w.end - start) * 1000));
      // jump to the word's left edge, then sweep to its right edge while it's spoken
      tags.push(`\\t(${t1},${t1 + 1},\\clip(${x},${y1},${wl.toFixed(0)},${y2}))`);
      tags.push(`\\t(${t1 + 1},${t2},\\clip(${x},${y1},${wr.toFixed(0)},${y2}))`);
    });
    ev.push(`Dialogue: 1,${ts(start)},${ts(end)},Cap,,0,0,0,,` +
      `{${pos}\\1c${RED}\\3c${WHITE}\\bord${redBord}${tags.join("")}}${text}`);
    lines.push({ text, start, end, bottomY, words: p });
  });
  return { ass: head + ev.join("\n") + "\n", lines };
}

module.exports = { buildAss, buildAssFromLines, normalizeLines, clampBottomY, POSITION, DEFAULTS, FONT_NAME };
