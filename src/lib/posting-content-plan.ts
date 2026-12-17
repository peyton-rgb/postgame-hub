// ============================================================
// Decides WHAT goes onto an athlete's posting page once the brand approves
// their content. Pure logic only: no Google, no database, so it can be tested.
//
// The moving parts live in posting-content-sync.ts. The rules live here:
//
//   • "Approved" means the sheet's approval checkbox is ticked AND the
//     athlete's Content cell links to a Drive folder.
//   • Video:  the folder must hold exactly one video (after keeping only the
//     newest version of each file). Two different videos = a person picks.
//   • Photos: up to 5, in file-name order (a carousel is 3-5 photos).
//   • Cover:  the SECOND photo, so the Reel cover never matches slide 1 of
//     the carousel. With fewer than two photos there is no cover.
//   • Nothing already on a page is ever replaced. Only empty slots are filled.
// ============================================================

export type FolderFile = { id: string; name: string; mimeType: string; modifiedTime?: string | null };

export const MAX_CAROUSEL_PHOTOS = 5;

const isVideo = (f: FolderFile) => f.mimeType.startsWith('video/');
const isImage = (f: FolderFile) => f.mimeType.startsWith('image/');

/** "Arlette Reel 01 - LICK 2026 - v2.mov" → { key: "arlette reel 01 - lick 2026", version: 2 } */
export function versionOf(name: string): { key: string; version: number } {
  const noExt = name.replace(/\.[A-Za-z0-9]{2,5}$/, '');
  const m = /^(.*?)[\s_-]+v(\d+)$/i.exec(noExt.trim());
  if (!m) return { key: noExt.trim().toLowerCase(), version: 0 };
  return { key: m[1].trim().toLowerCase(), version: Number(m[2]) };
}

/** Keep one file per name: the highest version, then the most recently changed. */
export function newestVersions(files: FolderFile[]): FolderFile[] {
  const best = new Map<string, { file: FolderFile; version: number }>();
  for (const file of files) {
    const { key, version } = versionOf(file.name);
    const cur = best.get(key);
    const newer =
      !cur ||
      version > cur.version ||
      (version === cur.version && String(file.modifiedTime ?? '') > String(cur.file.modifiedTime ?? ''));
    if (newer) best.set(key, { file, version });
  }
  return Array.from(best.values())
    .map((b) => b.file)
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
}

export type ContentPick = {
  video: FolderFile | null;
  /** Why there is no video, when a person needs to step in. */
  videoProblem: 'none_found' | 'more_than_one' | null;
  photos: FolderFile[];
  cover: FolderFile | null;
  /** Photos left out because a carousel holds at most 5. */
  extraPhotos: number;
};

export function pickContent(files: FolderFile[]): ContentPick {
  const videos = newestVersions(files.filter(isVideo));
  const images = newestVersions(files.filter(isImage));
  const photos = images.slice(0, MAX_CAROUSEL_PHOTOS);
  return {
    video: videos.length === 1 ? videos[0] : null,
    videoProblem: videos.length === 1 ? null : videos.length === 0 ? 'none_found' : 'more_than_one',
    photos,
    cover: photos.length >= 2 ? photos[1] : null,
    extraPhotos: Math.max(0, images.length - photos.length),
  };
}

/**
 * Folders whose files must never reach a posting page: old cuts parked in
 * "Old - Do NOT Use", "Archive", "Old", "Unused" and the like.
 */
export function isSkippedFolder(name: string): boolean {
  return /\b(old|archived?|unused|do\s*not\s*use|don'?t\s*use)\b/i.test(name);
}

/** A ticked Google Sheets checkbox reads back as TRUE. */
export function isChecked(cell: unknown): boolean {
  return String(cell ?? '').trim().toUpperCase() === 'TRUE';
}

/** Folder id out of a Drive folder link, or null. */
export function folderIdFromLink(link: string | null | undefined): string | null {
  const m = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(link ?? '');
  return m ? m[1] : null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'June', 'July', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * The sheet's date cell → the two fields a posting page stores.
 *   "12/27 @ 11 am CST" → { date: "2026-12-27", label: "Sun, Dec 27 · 11am CST" }
 *   "12/28"             → { date: "2026-12-28", label: "Mon, Dec 28" }
 * The sheet has no year, so it takes whichever year puts the date closest to
 * today (a "1/5" typed in December means next January). Anything it can't
 * read returns null and the page's date is left alone.
 */
export function parseSheetDate(cell: unknown, today: Date = new Date()): { date: string; label: string } | null {
  const text = String(cell ?? '').trim();
  const m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\s*(?:@\s*(.+))?$/.exec(text);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  let year: number;
  if (m[3]) {
    year = Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3]);
  } else {
    const y = today.getUTCFullYear();
    year = [y - 1, y, y + 1]
      .map((c) => ({ c, gap: Math.abs(Date.UTC(c, month - 1, day) - today.getTime()) }))
      .sort((a, b) => a.gap - b.gap)[0].c;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null; // e.g. 2/30

  const p = (n: number) => String(n).padStart(2, '0');
  let label = `${DAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  const time = (m[4] ?? '').trim().replace(/(\d)\s+(am|pm)\b/i, '$1$2');
  if (time) label += ` · ${time}`;
  return { date: `${year}-${p(month)}-${p(day)}`, label };
}
