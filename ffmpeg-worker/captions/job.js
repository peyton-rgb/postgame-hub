// ============================================================
// Caption job — the work behind the Hub's Captions page.
//
//   1. transcribe()   speech → words with start/end times (OpenAI Whisper)
//   2. captionVideo() burns the approved glass + red-fill captions in with ffmpeg,
//                     then checks every caption line twice:
//                       - inside Kirsten's Reels/TikTok/Shorts safe-zone guide
//                       - filled red by its last word
//   3. the /captions route in index.js handles Drive (download, "Captions"
//      folder, upload) and only uploads when every line passes.
// ============================================================

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { buildAss } = require("./glass-karaoke");

const FONTS_DIR = path.join(__dirname, "fonts");
const W = 1080, H = 1920; // check frames are compared at this size

function run(cmd, args, { capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args);
    const chunks = [];
    let stderr = "";
    if (capture) proc.stdout.on("data", (d) => chunks.push(d));
    proc.stderr.on("data", (d) => { stderr = (stderr + d.toString()).slice(-3000); });
    proc.on("error", reject);
    proc.on("close", (code) =>
      code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-500)}`)));
  });
}

async function probe(videoPath) {
  const out = await run("ffprobe", ["-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=width,height:stream_side_data=rotation:format=duration", "-of", "json", videoPath], { capture: true });
  const j = JSON.parse(out.toString());
  const s = j.streams[0];
  let { width, height } = s;
  const rot = Math.abs(Number(s.side_data_list?.find((d) => d.rotation != null)?.rotation || 0));
  if (rot === 90 || rot === 270) [width, height] = [height, width];
  return { width, height, duration: Number(j.format.duration) };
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
  await run("ffmpeg", ["-y", "-i", videoPath, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", audio]);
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

// -- 2. Burn in + check -------------------------------------------------------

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
async function checkLines(originalPath, captionedPath, lines) {
  const problems = [];
  for (const line of lines) {
    const t = Math.max(0, line.end - 0.05);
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

/**
 * Caption one video. Returns { outPath, lines, check }.
 * Does not touch Drive. Throws if the video isn't vertical 9:16.
 */
async function captionVideo(srcPath, words, workDir) {
  const { width, height } = await probe(srcPath);
  if (Math.abs(width / height - 9 / 16) > 0.01) {
    throw new Error(`video is ${width}x${height}; captions are set up for vertical 9:16 (e.g. 1080x1920)`);
  }
  if (!words.length) throw new Error("no speech found in the video");
  const { ass, lines } = buildAss(words);
  const assPath = path.join(workDir, "captions.ass");
  fs.writeFileSync(assPath, ass);
  const outPath = path.join(workDir, "captioned.mp4");
  await run("ffmpeg", ["-y", "-i", srcPath,
    "-vf", `subtitles=${assPath}:fontsdir=${FONTS_DIR}`,
    "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", outPath]);
  const check = await checkLines(srcPath, outPath, lines);
  return { outPath, lines, check };
}

module.exports = { transcribe, captionVideo, checkLines, restorePunctuation, insideSafeZone, probe };
