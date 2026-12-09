// src/lib/w9-tax-year.ts
// ─────────────────────────────────────────────────────────────
// The tax year a W-9 files under, shared by the W-9 pages (for the heading)
// and the upload routes (for the Drive folder and sheet tab), so the year a
// person reads on the page is always the year their file lands in.
//
// Resolved in America/New_York rather than the runtime's zone on purpose:
// Vercel runs Node at TZ=UTC, so a W-9 sent at 8pm ET on 31 Dec is already
// 1 Jan in UTC and would file into next year. The business is in ET, so the
// calendar that matters is ET.
// ─────────────────────────────────────────────────────────────

export function currentTaxYear(now: Date = new Date()): number {
  return Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric",
    }).format(now)
  );
}
