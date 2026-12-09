// src/lib/internal-sheet-plan.ts
// ─────────────────────────────────────────────────────────────
// Pure half of internal-sheet-link.ts: given an INTERNAL sheet tab's values,
// decide which cell (if any) gets the athlete's folder link. No imports, so
// `node --test` can load it directly. See internal-sheet-link.ts for the rules.
// ─────────────────────────────────────────────────────────────

/** Preferred tab; falls back to the first tab when it isn't there. */
export const PREFERRED_TAB = "Athlete List";
/** Header row is searched for in the first few rows only. */
const HEADER_SEARCH_ROWS = 5;
/** Accepted header labels (compared trimmed + lowercased). */
const HANDLE_HEADERS = ["ig username", "ig handle", "instagram handle", "instagram username", "instagram"];
const CONTENT_HEADERS = ["content", "content folder"];

export type InternalSheetPlan =
  | { kind: "write"; rowNumber: number; column: string; value: string }
  | { kind: "skip"; reason: "no_header" | "no_row" | "already_filled"; rowNumber?: number };

/** "@Jesse.Natale", "instagram.com/jesse.natale/?hl=en", "jesse.natale" → "jesse.natale" */
export function normalizeHandle(raw: string): string {
  let h = String(raw ?? "").trim().toLowerCase();
  const url = h.match(/instagram\.com\/([^/?#\s]+)/);
  if (url) h = url[1];
  return h.replace(/^@/, "").replace(/\/+$/, "").trim();
}

/** 0 → "A", 25 → "Z", 26 → "AA" */
export function columnLetter(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** First name for the link label, title-cased: "KENDALL" → "Kendall". */
function labelFirstName(first: string): string {
  const clean = String(first ?? "").trim().toLowerCase();
  return clean.replace(/(^|[\s'’-])(\p{L})/gu, (_m, sep, ch) => sep + ch.toUpperCase()) || "Athlete";
}

/** =HYPERLINK("url","label") — escape embedded quotes for the formula. */
function hyperlink(url: string, label: string): string {
  return `=HYPERLINK("${url.replace(/"/g, '""')}","${label.replace(/"/g, '""')}")`;
}

/**
 * Decide what (if anything) to write, given the tab's values as the Sheets API
 * returns them (rows of strings, ragged — trailing empty cells omitted).
 */
export function planInternalSheetLink(
  rows: string[][],
  input: { igHandle: string; firstName: string; folderUrl: string }
): InternalSheetPlan {
  let headerRow = -1;
  let handleCol = -1;
  let contentCol = -1;
  for (let r = 0; r < Math.min(rows.length, HEADER_SEARCH_ROWS); r++) {
    const cells = (rows[r] ?? []).map((c) => String(c ?? "").trim().toLowerCase());
    const h = cells.findIndex((c) => HANDLE_HEADERS.includes(c));
    const c = cells.findIndex((x) => CONTENT_HEADERS.includes(x));
    if (h !== -1 && c !== -1) {
      headerRow = r;
      handleCol = h;
      contentCol = c;
      break;
    }
  }
  if (headerRow === -1) return { kind: "skip", reason: "no_header" };

  const want = normalizeHandle(input.igHandle);
  if (!want) return { kind: "skip", reason: "no_row" };

  for (let r = headerRow + 1; r < rows.length; r++) {
    const cell = rows[r]?.[handleCol];
    if (!cell || normalizeHandle(cell) !== want) continue;
    const rowNumber = r + 1; // sheets are 1-based
    const existing = String(rows[r]?.[contentCol] ?? "").trim();
    if (existing) return { kind: "skip", reason: "already_filled", rowNumber };
    return {
      kind: "write",
      rowNumber,
      column: columnLetter(contentCol),
      value: hyperlink(input.folderUrl, `${labelFirstName(input.firstName)}'s Content`),
    };
  }
  return { kind: "skip", reason: "no_row" };
}

