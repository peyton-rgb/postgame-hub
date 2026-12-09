// src/lib/content-file-names.ts
// ─────────────────────────────────────────────────────────────
// File names for athlete submissions, per the Drive naming standard
// (Sep 21 2026):
//
//   {Athlete Full Name} {Asset} {NN} - {Brand} {Campaign} {Year} - v0.{ext}
//   e.g. "Amani Bartlett Reel 01 - Drink Lick NIL Texas 2026 - v0.mov"
//
//   • Asset is "Photo" or "Reel", by file type (Story/BTS not split out yet).
//   • NN counts per asset within the athlete's folder, continuing from what's
//     already there, so a second submission never overwrites or reuses a number.
//   • v0 = exactly as the athlete submitted it. Later edits become v1, v2…
//   • Brand and year aren't repeated when the campaign name already has them
//     ("Holiday Bikes 2026" doesn't become "… Holiday Bikes 2026 2026").
//
// Pure (no imports) so `node --test` can load it.
// ─────────────────────────────────────────────────────────────

export type AssetKind = "Photo" | "Reel";

/** Characters Drive/Finder dislike, and anything that would break the " - " separators. */
function clean(s: string): string {
  return String(s ?? "")
    .replace(/[\/\\:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Name casing that respects what the athlete typed where it carries meaning:
 * "peyton" → "Peyton", "PEYTON" → "Peyton", but "KJ" stays "KJ" and
 * "McDonald" stays "McDonald".
 */
export function nameCase(part: string): string {
  return clean(part)
    .split(" ")
    .filter(Boolean)
    .map((w) => {
      const isLower = w === w.toLowerCase();
      const isUpper = w === w.toUpperCase();
      if (isLower || (isUpper && w.replace(/[^\p{L}]/gu, "").length > 3)) {
        return w.toLowerCase().replace(/(^|['’-])(\p{L})/gu, (_m, sep, ch) => sep + ch.toUpperCase());
      }
      return w;
    })
    .join(" ");
}

export function athleteFullName(first: string, last: string): string {
  return [nameCase(first), nameCase(last)].filter(Boolean).join(" ") || "Athlete";
}

/** "Drink Lick NIL Texas 2026" — brand and year only added when the campaign name lacks them. */
export function campaignContext(brand: string | null, campaign: string | null, year: number | null): string {
  const c = clean(campaign ?? "");
  const b = clean(brand ?? "");
  const parts: string[] = [];
  if (b && !c.toLowerCase().startsWith(b.toLowerCase())) parts.push(b);
  if (c) parts.push(c);
  const joined = parts.join(" ");
  const hasYear = year != null && joined.split(/[^0-9A-Za-z]+/).includes(String(year));
  if (year != null && !hasYear) parts.push(String(year));
  return parts.join(" ");
}

export function assetKindFor(mimeType: string, fileName: string): AssetKind {
  if (/^video\//i.test(mimeType ?? "") || /\.(mov|mp4|m4v|webm|avi|mkv)$/i.test(fileName ?? "")) return "Reel";
  return "Photo";
}

export function contentFileName(input: {
  athlete: string;
  asset: AssetKind;
  index: number;
  context: string;
  ext: string; // ".jpg" — may be empty
}): string {
  const nn = String(input.index).padStart(2, "0");
  const tail = input.context ? ` - ${input.context}` : "";
  return `${input.athlete} ${input.asset} ${nn}${tail} - v0${input.ext}`;
}

/**
 * Highest NN already used for this athlete + asset among `existingNames`
 * (case-insensitive, any version, any extension). Old-style names
 * ("Peyton_Jula_01.jpg") don't match and so don't count.
 */
export function highestIndex(existingNames: string[], athlete: string, asset: AssetKind): number {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${esc(athlete)} ${asset} (\\d+)(?: - |\\.|$)`, "i");
  let max = 0;
  for (const n of existingNames) {
    const m = n.match(re);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return max;
}
