// src/lib/internal-sheet-link.ts
// ─────────────────────────────────────────────────────────────
// When an athlete submits content, put a link to their Drive folder in the
// campaign's **INTERNAL** sheet, on the athlete's own row, in the "Content"
// column — the same cell staff have been filling by hand ("KJ's Content").
//
// Rules:
//   • The INTERNAL sheet is a curated roster, so we NEVER add rows. If the
//     athlete's Instagram handle isn't on the sheet, we skip and report it.
//   • We NEVER overwrite. If the Content cell already has anything in it, we
//     leave it alone.
//   • Columns are found by their header text ("IG Username" / "Content"), not
//     by letter, because every campaign's INTERNAL sheet is hand-made.
//   • Best-effort: callers must never let a failure here fail an upload.
//
// The decision logic lives in internal-sheet-plan.ts (pure, tested);
// `linkAthleteInInternalSheet` here does the Sheets I/O.
// ─────────────────────────────────────────────────────────────

import { google } from "googleapis";
import { getGoogleAuth } from "./google-auth";
import { planInternalSheetLink, PREFERRED_TAB, type InternalSheetPlan } from "./internal-sheet-plan";

export { planInternalSheetLink, normalizeHandle } from "./internal-sheet-plan";
export type { InternalSheetPlan } from "./internal-sheet-plan";

/** Reads the INTERNAL sheet, then writes the athlete's folder link if the plan says so. */
export async function linkAthleteInInternalSheet(input: {
  sheetId: string;
  igHandle: string;
  firstName: string;
  folderId: string;
}): Promise<InternalSheetPlan & { tab: string }> {
  const sheets = google.sheets({ version: "v4", auth: getGoogleAuth() });

  const meta = await sheets.spreadsheets.get({
    spreadsheetId: input.sheetId,
    fields: "sheets.properties.title",
  });
  const titles = (meta.data.sheets ?? []).map((s) => s.properties?.title ?? "").filter(Boolean);
  const tab = titles.find((t) => t.trim().toLowerCase() === PREFERRED_TAB.toLowerCase()) ?? titles[0];
  if (!tab) return { kind: "skip", reason: "no_header", tab: "" };

  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: input.sheetId,
    range: `'${tab.replace(/'/g, "''")}'`,
  });
  const rows = (res.data.values ?? []) as string[][];

  const plan = planInternalSheetLink(rows, {
    igHandle: input.igHandle,
    firstName: input.firstName,
    folderUrl: `https://drive.google.com/drive/folders/${input.folderId}`,
  });

  if (plan.kind === "write") {
    // USER_ENTERED so =HYPERLINK is stored as a formula, not literal text.
    await sheets.spreadsheets.values.update({
      spreadsheetId: input.sheetId,
      range: `'${tab.replace(/'/g, "''")}'!${plan.column}${plan.rowNumber}`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [[plan.value]] },
    });
  }
  return { ...plan, tab };
}
