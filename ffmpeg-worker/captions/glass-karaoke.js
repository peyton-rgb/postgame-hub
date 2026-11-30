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

/**
 * @param {{start:number,end:number,word:string}[]} words  word timings in seconds
 * @param {Partial<typeof DEFAULTS>} [options]
 * @returns {{ ass: string, lines: {text:string,start:number,end:number}[] }}
 */
function buildAss(words, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const k0 = o.capScale;
  const fontSize = 84 * k0;              // table size whose capitals are ~60 px at k0 = 1
  const assSize = Math.round(132 * k0);  // libass size that renders the same capitals
  const posY = o.bottomY + Math.round(39 * k0); // \an2 anchors below the letters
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
  const ph = phrases(words, o, adv);
  ph.forEach((p, i) => {
    const text = p.map((w) => w.text).join(" ");
    const start = p[0].start;
    const lastEnd = p[p.length - 1].end;
    const nxt = i + 1 < ph.length ? ph[i + 1][0].start : lastEnd + 0.5;
    const end = nxt - lastEnd < 0.8 ? nxt : lastEnd + 0.4;
    let total = adv(text);
    // One word too wide to break (e.g. NON-NEGOTIABLE): shrink just this line.
    const k = total ? Math.min(1, o.maxWidth / total) : 1;
    total *= k;
    const left = o.centerX - total / 2;
    const pos = `\\an2\\pos(${o.centerX},${posY})` +
      (k < 1 ? `\\fscx${(SCALE_X * k).toFixed(1)}\\fscy${(100 * k).toFixed(1)}` : "");

    ev.push(`Dialogue: 0,${ts(start)},${ts(end)},Cap,,0,0,0,,` +
      `{${pos}\\1c${WHITE}\\1a${GLASS_FILL_ALPHA}\\3c${WHITE}\\3a${GLASS_EDGE_ALPHA}\\bord${glassBord}}${text}`);

    const y1 = o.bottomY - Math.round(220 * k0);
    const y2 = o.bottomY + Math.round(120 * k0);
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
    lines.push({ text, start, end });
  });
  return { ass: head + ev.join("\n") + "\n", lines };
}

module.exports = { buildAss, DEFAULTS, FONT_NAME };
