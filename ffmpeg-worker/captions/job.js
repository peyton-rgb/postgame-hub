// ============================================================
// Caption job — the work behind the Hub's Captions page.
//
// Big videos (4K, iPhone HEVC) go through a "funnel" so they don't run the
// worker out of memory:
//
//   1. transcribe()    speech → words with start/end times (OpenAI Whisper).
//                      Only the audio is read, so this is quick even for 4K.
//   2. preview + check ONE pass over the original makes a small 1080x1920
//                      working copy AND the same copy with captions; every line
//                      is checked on those (inside Kirsten's safe-zone guide,
//                      filled red by its last word). A failure stops here, early.
//   3. final render    the SAME caption file is painted onto the ORIGINAL video,
//                      once, with fast, memory-lean encoder settings (and a leaner
//                      retry if the machine still runs out of memory). The
//                      caption file is laid out on a 1080x1920 canvas, so it
//                      scales to any resolution and lands in the same place.
//   4. spot check      a few lines are checked again on the full-quality output.
//
// A re-render after a fix in the Hub ("Fix captions": a line moved or retyped)
// passes the saved lines in, skips step 1 and runs the same checks. Every job
// also saves one caption-free still per line for that screen (lineStills).
//
// index.js handles Drive (download, "Captions" folder, upload) and only uploads
// when every check passes.
// ============================================================

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { buildAss, buildAssFromLines } = require("./glass-karaoke");

const FONTS_DIR = path.join(__dirname, "fonts");
const W = 1080, H = 1920; // the caption canvas, the working copy and check frames are all this size

function run(cmd, args, { capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args);
    const chunks = [];
    let stderr = "";
    if (capture) proc.stdout.on("data", (d) => chunks.push(d));
    proc.stderr.on("data", (d) => { stderr = (stderr + d.toString()).slice(-3000); });
    proc.on("error", reject);
    proc.on("close", (code, signal) => {
      if (code === 0) return resolve(Buffer.concat(chunks));
      // A process killed from outside (signal, no exit code) on this worker
      // almost always means the machine ran out of memory.
      const err = new Error(signal
        ? `${cmd} was stopped (${signal}) — most likely out of memory`
        : `${cmd} exited ${code}: ${stderr.slice(-500)}`);
      err.killed = Boolean(signal);
      reject(err);
    });
  });
}

async function probe(videoPath) {
  const out = await run("ffprobe", ["-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=width,height,duration:stream_side_data=rotation:format=duration", "-of", "json", videoPath], { capture: true });
  const j = JSON.parse(out.toString());
  const s = j.streams[0];
  let { width, height } = s;
  const rot = Math.abs(Number(s.side_data_list?.find((d) => d.rotation != null)?.rotation || 0));
  if (rot === 90 || rot === 270) [width, height] = [height, width];
  // The PICTURE's length, not the file's: the audio track often runs a few
  // frames (or seconds) past the last video frame.
  const duration = Number(s.duration) || Number(j.format.duration);
  return { width, height, duration };
}

/** Words timed past the last frame can never be shown. Drop words that start
 *  in the last 0.1 s and end the rest on screen, so the last line is visible. */
function fitWordsToVideo(words, duration) {
  if (!(duration > 0)) return words;
  const lastShown = duration - 0.04;
  return words
    .filter((w) => w.start < duration - 0.1)
    .map((w) => (w.end > lastShown ? { ...w, end: Math.max(w.start + 0.05, lastShown) } : w));
}

// -- Small working copy + captioned preview (one pass) --------------------------

/** Reads the big original ONCE and writes two 1080x1920 files: a plain working
 *  copy and the same copy with captions. They're only used for the checks, so
 *  they use the quickest settings. */
async function makeProxyAndPreview(srcPath, assPath, workDir) {
  const proxy = path.join(workDir, "proxy.mp4");
  const preview = path.join(workDir, "preview.mp4");
  await run("ffmpeg", ["-y", "-nostats", "-v", "error", "-i", srcPath,
    "-filter_complex",
    `[0:v]scale=${W}:${H}:flags=bicubic,format=yuv420p,split[plain][tocap];` +
    `[tocap]subtitles=${assPath}:fontsdir=${FONTS_DIR}[cap]`,
    "-map", "[plain]", "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", proxy,
    "-map", "[cap]", "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", preview]);
  return { proxy, preview };
}

// -- 1. Transcription ---------------------------------------------------------

/** Whisper's word list has no punctuation; copy it back from the full text so
 *  lines can break at the ends of sentences like the approved style does. */
function restorePunctuation(words, text) {
  const tokens = String(text || "").split(/\s+/).filter(Boolean);
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9']/g, "");
  let ti = 0;
  return words.map((w) => {
    const target = norm(w.word);
    for (let k = ti; k < Math.min(tokens.length, ti + 4); k++) {
      if (norm(tokens[k]) === target) { ti = k + 1; return { ...w, word: tokens[k] }; }
    }
    return w;
  });
}

/** Returns [{start, end, word}] in seconds. */
async function transcribe(videoPath, workDir, apiKey) {
  if (!apiKey) throw new Error("OPENAI_API_KEY is not set on the worker");
  const audio = path.join(workDir, "audio.mp3");
  await run("ffmpeg", ["-y", "-nostats", "-v", "error", "-i", videoPath, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", audio]);
  const form = new FormData();
  form.append("file", new Blob([fs.readFileSync(audio)], { type: "audio/mpeg" }), "audio.mp3");
  form.append("model", "whisper-1");
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "word");
  form.append("language", "en");
  const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form,
  });
  if (!res.ok) throw new Error(`transcription failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
  const j = await res.json();
  const words = (j.words || []).map((w) => ({ start: w.start, end: w.end, word: w.word }));
  return restorePunctuation(words, j.text);
}

// -- Checks ------------------------------------------------------------------

async function grabFrame(videoPath, t) {
  return run("ffmpeg", ["-v", "error", "-ss", t.toFixed(3), "-i", videoPath, "-frames:v", "1",
    "-vf", `scale=${W}:${H}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { capture: true });
}

// Kirsten's guide: y 270-1141 → x 120-959; y 1142-1469 → x 120-839.
function insideSafeZone(x1, y1, x2, y2) {
  if (x1 < 120 || y1 < 270 || y2 > 1469) return false;
  const rightLimit = y2 >= 1142 ? 839 : 959;
  return x2 <= rightLimit;
}

/** Compare each line's last moment in the original vs the captioned video:
 *  the pixels that changed are the caption. */
async function checkLines(originalPath, captionedPath, lines, duration = Infinity) {
  const problems = [];
  for (const line of lines) {
    // Last moment the line is fully on screen, never past the final frame.
    const t = Math.max(line.start, Math.min(line.end - 0.05, duration - 0.1), 0);
    const [a, b] = await Promise.all([grabFrame(captionedPath, t), grabFrame(originalPath, t)]);
    let x1 = W, y1 = H, x2 = -1, y2 = -1, changed = 0, red = 0;
    for (let i = 0, p = 0; i < a.length; i += 3, p++) {
      const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
      if (d <= 60) continue;
      const x = p % W, y = (p / W) | 0;
      if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y;
      changed++;
      if (a[i] > 170 && a[i + 1] < 80 && a[i + 2] < 80) red++;
    }
    if (x2 < 0) { problems.push({ line: line.text, problem: "caption not found" }); continue; }
    if (red < 0.15 * changed) problems.push({ line: line.text, problem: "not filled red" });
    else if (!insideSafeZone(x1, y1, x2, y2)) problems.push({ line: line.text, problem: "outside safe zone", box: [x1, y1, x2, y2] });
  }
  return { total: lines.length, passed: lines.length - problems.length, problems };
}

// -- Stills for the Hub's "Fix captions" screen -----------------------------------

/** One small still of the video WITHOUT captions per line, taken while the line
 *  is on screen, so the Hub can show where a caption sits and let it be moved.
 *  Returns [{ path, t }] in line order (a failed still is just left out). */
async function lineStills(videoPath, lines, workDir, duration = Infinity) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const t = Math.max(0, Math.min((l.start + l.end) / 2, duration - 0.1));
    const file = path.join(workDir, `still-${i}.jpg`);
    try {
      await run("ffmpeg", ["-y", "-v", "error", "-ss", t.toFixed(3), "-i", videoPath, "-frames:v", "1",
        "-vf", "scale=540:960", "-q:v", "5", file]);
      out[i] = { path: file, t: Math.round(t * 100) / 100 };
    } catch { /* the Hub shows the line without a picture */ }
  }
  return out;
}

// -- Rendering ---------------------------------------------------------------

function subtitlesFilter(assPath) {
  return `format=yuv420p,subtitles=${assPath}:fontsdir=${FONTS_DIR}`;
}

/** Full-quality render settings. Picture quality is set by crf 16 in every
 *  try. "veryfast" is ~2.2x quicker than "medium" with a 99.6% matching
 *  picture (SSIM) and the same memory. The second try only holds fewer frames
 *  in memory at once. Measured on a 10-bit HEVC 4K file: old live settings
 *  ~1.45 GB, "lean" ~0.97 GB, "leanest" ~0.6 GB. */
const FINAL_TRIES = [
  // All cores ("0" = let ffmpeg pick). Needs ~1.5 GB on 4K; the worker has 8 GB.
  { name: "full speed", decodeThreads: "0", encodeThreads: "0", x264: "rc-lookahead=10:sync-lookahead=0" },
  { name: "lean", decodeThreads: "2", encodeThreads: "2", x264: "rc-lookahead=10:sync-lookahead=0" },
  { name: "leanest", decodeThreads: "1", encodeThreads: "1", x264: "rc-lookahead=5:sync-lookahead=0:ref=1:bframes=1" },
];

async function renderFinal(srcPath, assPath, outPath, log) {
  for (let i = 0; i < FINAL_TRIES.length; i++) {
    const t = FINAL_TRIES[i];
    try {
      await run("ffmpeg", ["-y", "-nostats", "-v", "error", "-threads", t.decodeThreads, "-i", srcPath,
        "-filter_threads", "1", "-vf", subtitlesFilter(assPath),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-threads", t.encodeThreads,
        "-x264-params", t.x264,
        "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", outPath]);
      return t.name;
    } catch (err) {
      if (!err.killed || i === FINAL_TRIES.length - 1) {
        if (err.killed) err.message = "The full-quality render ran out of memory even on the leanest settings. Nothing was saved.";
        throw err;
      }
      log(`full-quality render ran out of memory on "${t.name}" settings — retrying leaner`);
    }
  }
}

/** A few odd lines shouldn't cost Jake the whole video: save it and flag them.
 *  Only block the save when more than a quarter of the lines fail (or every line
 *  of a 1-line video) — that means something is badly wrong. */
function isBlocking(check) {
  return check.problems.length > Math.max(0, Math.floor(check.total * 0.25));
}

/** Up to 3 lines (first, middle, last) for the final spot check. */
function sampleLines(lines) {
  if (lines.length <= 3) return lines;
  return [lines[0], lines[Math.floor(lines.length / 2)], lines[lines.length - 1]];
}

/**
 * The whole job for one downloaded video. Returns
 * { outPath, lines, check, timings, source }. Does not touch Drive.
 * Throws if the video isn't vertical 9:16, has no speech, or fails a check.
 */
async function captionJob(srcPath, workDir, { apiKey, log = () => {}, lines: fixedLines = null } = {}) {
  const timings = {};
  const clock = async (label, fn) => {
    const t0 = Date.now();
    const out = await fn();
    timings[label] = Math.round((Date.now() - t0) / 1000);
    log(`${label} done in ${timings[label]}s`);
    return out;
  };

  const source = await probe(srcPath);
  if (Math.abs(source.width / source.height - 9 / 16) > 0.01) {
    throw new Error(`video is ${source.width}x${source.height}; captions are set up for vertical 9:16 (e.g. 1080x1920)`);
  }
  log(`source is ${source.width}x${source.height}, ${Math.round(source.duration)}s`);

  // A re-render after a fix in the Hub brings its own lines (words, timing and
  // position), so there is nothing to listen to again.
  let built;
  if (Array.isArray(fixedLines) && fixedLines.length) {
    built = buildAssFromLines(fixedLines);
    if (!built.lines.length) throw new Error("every caption line was emptied, so there was nothing to add");
    log(`re-render from ${built.lines.length} saved lines (no transcription)`);
  } else {
    const heard = await clock("transcribe", () => transcribe(srcPath, workDir, apiKey));
    const words = fitWordsToVideo(heard, source.duration);
    if (!words.length) throw new Error("no speech found in the video");
    built = buildAss(words);
  }
  const { ass, lines } = built;
  const assPath = path.join(workDir, "captions.ass");
  fs.writeFileSync(assPath, ass);

  const outPath = path.join(workDir, "captioned.mp4");

  // Already small (1080 wide or less): the final render IS cheap, so render it
  // once and check every line on it — no separate preview needed.
  if (source.width <= W) {
    const settings = await clock("render", () => renderFinal(srcPath, assPath, outPath, log));
    const check = await clock("check", () => checkLines(srcPath, outPath, lines, source.duration));
    check.final = { settings, width: source.width, height: source.height, timings };
    check.blocking = isBlocking(check);
    const stills = check.blocking ? [] : await lineStills(srcPath, lines, workDir, source.duration);
    return { outPath: check.blocking ? null : outPath, lines, check, timings, source, stills };
  }

  // Big video: small copy + captioned preview in one pass, then check every line.
  let stills = [];
  const check = await clock("small copy + preview + check", async () => {
    const { proxy, preview } = await makeProxyAndPreview(srcPath, assPath, workDir);
    const c = await checkLines(proxy, preview, lines, source.duration);
    stills = await lineStills(proxy, lines, workDir, source.duration);   // from the small copy: quick
    return c;
  });
  check.blocking = isBlocking(check);
  if (check.blocking) return { outPath: null, lines, check, timings, source, stills: [] };

  // One full-quality pass on the original.
  const settings = await clock("full-quality render", () => renderFinal(srcPath, assPath, outPath, log));

  // Spot check that the captions landed in the same place on the final file.
  const spot = await clock("final spot check", () => checkLines(srcPath, outPath, sampleLines(lines), source.duration));
  const known = new Set(check.problems.map((p) => p.line));
  const fresh = spot.problems.filter((p) => !known.has(p.line));
  if (fresh.length) {
    check.problems.push(...fresh.map((p) => ({ ...p, problem: `${p.problem} (final file)` })));
    check.passed = check.total - check.problems.length;
    check.blocking = isBlocking(check);
  }
  check.final = { settings, spotChecked: spot.total, width: source.width, height: source.height, timings };
  return { outPath, lines, check, timings, source, stills };
}

/** Old single-step entry point (kept for local scripts). */
async function captionVideo(srcPath, words, workDir) {
  const { width, height, duration } = await probe(srcPath);
  if (Math.abs(width / height - 9 / 16) > 0.01) {
    throw new Error(`video is ${width}x${height}; captions are set up for vertical 9:16 (e.g. 1080x1920)`);
  }
  words = fitWordsToVideo(words, duration);
  if (!words.length) throw new Error("no speech found in the video");
  const { ass, lines } = buildAss(words);
  const assPath = path.join(workDir, "captions.ass");
  fs.writeFileSync(assPath, ass);
  const outPath = path.join(workDir, "captioned.mp4");
  await renderFinal(srcPath, assPath, outPath, () => {});
  const check = await checkLines(srcPath, outPath, lines, duration);
  return { outPath, lines, check };
}

module.exports = { isBlocking, captionJob, transcribe, captionVideo, checkLines, restorePunctuation, insideSafeZone, probe, makeProxyAndPreview };
