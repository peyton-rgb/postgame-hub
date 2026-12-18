// ============================================================
// Approved content → the athlete's posting page, with nobody copying files.
//
// For each campaign in CONTENT_SYNC, this reads the team's sheet and, for
// every athlete whose content is brand-approved, fills the EMPTY slots on
// their posting page (/deliver/[token]) from their Content folder in Drive:
// the Reel's video and cover, the carousel's photos, and the post dates.
//
// It is the automatic version of what staff do by hand in the Hub with
// "Attach from Drive" (POST /api/posting-packages/[id]/attach), and stores
// files the same way: copied into Supabase Storage at
// posting/<posting_campaign_id>/<package_id>/<slot>-<ts>-<fileName>.
//
// Which files it picks is decided in posting-content-plan.ts.
//
// Safety:
//   • Only fills what is empty. A video, cover, photo set or date already on
//     a page is never replaced, so hand-picked content always wins.
//   • A post already marked posted is left alone.
//   • Reads the sheet and Drive; never writes to either.
//   • Stops starting new copies when its time budget runs out. The next run
//     picks up where it stopped, because finished slots are no longer empty.
// ============================================================

import { google } from 'googleapis';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getGoogleAuth } from '@/lib/google-auth';
import { createServiceSupabase } from '@/lib/supabase';
import { createLiveServiceSupabase } from '@/lib/supabase-server';
import { getDriveClient, removeUpload, sanitizeFileName, streamDriveFileToStorage } from '@/lib/drive-import';
import { isPosted } from '@/lib/posting-packages';
import {
  folderIdFromLink,
  isChecked,
  isSkippedFolder,
  parseSheetDate,
  pickContent,
  type FolderFile,
} from '@/lib/posting-content-plan';

type ContentTarget = {
  label: string;
  spreadsheetId: string;
  tab: string;
  /**
   * How a sheet row is matched to a posting page.
   *   handle — the IG handle column vs posting_packages.ig_handle
   *   name   — the athlete name column vs posting_packages.athlete_name
   *            (for sheets with no handle column, like Cane's x Dr Pepper)
   */
  matchBy: 'handle' | 'name';
  /** Header of the matching column: the IG handle, or the athlete's name.
   *  If that column is empty but the one to its right has no header (a
   *  "Name" title sitting over a merged pair of cells), the name is read
   *  from the right-hand cell. */
  matchHeader: string;
  /** Header of the cell that links to the athlete's Content folder. */
  contentHeader: string;
  /** The approval checkbox column. Matched by how the header STARTS. */
  approvedHeaderStartsWith: string;
  /** deliverable_key → header of the column holding that post's date. */
  dateHeaders: Record<string, string>;
};

// posting_campaigns.id → the sheet that says whose content is approved.
const CONTENT_SYNC: Record<string, ContentTarget> = {
  // Drink LICK · LICK Energy · NIL Texas — INTERNAL sheet, Athlete List tab.
  // "Brand Approved?" there mirrors the brand's checkbox on the external sheet.
  '8a1448fe-0fb9-4309-905c-3df8f1702fb5': {
    label: 'LICK Energy · NIL Texas',
    spreadsheetId: '10THXtPJft7aT80fnf4Jj0JL7nf_FiDIcyavflNyDHhM',
    tab: 'Athlete List',
    matchBy: 'handle',
    matchHeader: 'IG Username',
    contentHeader: 'Content',
    approvedHeaderStartsWith: 'Brand Approved?',
    dateHeaders: { reel: 'Posting Date', feed: 'Posting Date #2' },
  },
  // Raising Cane's x Dr Pepper (Caniac Ambassador) — Aaron's sheet,
  // "Athlete Filming Schedule" tab. Titles are on row 3, names sit under
  // "Name" one column over, and there is no handle column, so rows match
  // posting pages by athlete name. "Brand Approved" is the checkbox column.
  '6b979bf4-78f3-4ae1-aa0e-270302b57d91': {
    label: "Raising Cane's x Dr Pepper",
    spreadsheetId: '1bKK4IMT1wJRTIy1wqFpo6pLOacB89EkChsc4dgIb5Oo',
    tab: 'Athlete Filming Schedule',
    matchBy: 'name',
    matchHeader: 'Name',
    contentHeader: 'Content',
    approvedHeaderStartsWith: 'Brand Approved',
    dateHeaders: { reel: 'Posting Date' },
  },
};

// The same ceiling the staff attach route uses for one copy (the bucket's limit).
const MAX_BYTES = 500 * 1024 * 1024;

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
const normHandle = (v: unknown) => norm(v).replace(/^@/, '');
/** "J'Koby  Williams " → "jkoby williams"; "George MacIntyre" = "George Macintyre". */
const normName = (v: unknown) =>
  norm(v).normalize('NFKD').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
const matchKey = (target: ContentTarget, v: unknown) =>
  target.matchBy === 'name' ? normName(v) : normHandle(v);

type SheetAthlete = {
  /** The handle or the normalized name, per the target's matchBy. */
  key: string;
  approved: boolean;
  folderId: string | null;
  dates: Record<string, string>;
};

/** Read the tab, including the links hidden behind cells like "KJ's Content". */
async function readSheet(target: ContentTarget): Promise<SheetAthlete[]> {
  const sheets = google.sheets({ version: 'v4', auth: getGoogleAuth() });
  const quotedTab = `'${target.tab.replace(/'/g, "''")}'`;
  const { data } = await sheets.spreadsheets.get({
    spreadsheetId: target.spreadsheetId,
    ranges: [`${quotedTab}!A1:ZZ500`],
    includeGridData: true,
    fields: 'sheets.data.rowData.values(formattedValue,hyperlink,textFormatRuns.format.link.uri)',
  });
  const rows = data.sheets?.[0]?.data?.[0]?.rowData ?? [];
  const cells = (i: number) => rows[i]?.values ?? [];

  // The title row is the first one (of the top 10) holding the approval
  // header — row 1 on most sheets, lower when a sheet has a banner on top.
  const approvedTitle = norm(target.approvedHeaderStartsWith);
  let headerRow = -1;
  for (let i = 0; i < Math.min(rows.length, 10) && headerRow < 0; i++) {
    if (cells(i).some((c) => norm(c.formattedValue).startsWith(approvedTitle))) headerRow = i;
  }
  if (headerRow < 0) {
    throw new Error(`"${target.approvedHeaderStartsWith}" column not found in "${target.tab}"`);
  }
  const headers = cells(headerRow).map((c) => norm(c.formattedValue));

  const col = (header: string) => headers.indexOf(norm(header));
  const matchCol = col(target.matchHeader);
  const contentCol = col(target.contentHeader);
  const approvedCol = headers.findIndex((h) => h.startsWith(approvedTitle));
  if (matchCol < 0 || contentCol < 0 || approvedCol < 0) {
    throw new Error(`sheet headers not found in "${target.tab}" (${target.matchBy}/content/approved)`);
  }
  // A title over a merged pair: the value lives in the untitled cell to its right.
  const spillCol = headers[matchCol + 1] === '' ? matchCol + 1 : -1;
  const dateCols = Object.entries(target.dateHeaders).map(([key, header]) => [key, col(header)] as const);

  const out: SheetAthlete[] = [];
  for (let i = headerRow + 1; i < rows.length; i++) {
    const row = cells(i);
    let raw = row[matchCol]?.formattedValue;
    if (!String(raw ?? '').trim() && spillCol >= 0) raw = row[spillCol]?.formattedValue;
    const key = matchKey(target, raw);
    if (!key) continue;
    const content = row[contentCol];
    const link =
      content?.hyperlink ??
      content?.textFormatRuns?.map((r) => r.format?.link?.uri).find(Boolean) ??
      content?.formattedValue ??
      null;
    const dates: Record<string, string> = {};
    for (const [key, c] of dateCols) {
      if (c >= 0) dates[key] = String(row[c]?.formattedValue ?? '');
    }
    out.push({
      key,
      approved: isChecked(row[approvedCol]?.formattedValue),
      folderId: folderIdFromLink(link),
      dates,
    });
  }
  return out;
}

/** Every file in the folder and the folders inside it (e.g. "Video", "Photos"),
 *  except folders of old cuts such as "Old - Do NOT Use". */
async function listFolderFiles(folderId: string): Promise<(FolderFile & { size: number })[]> {
  const drive = getDriveClient();
  const files: (FolderFile & { size: number })[] = [];
  const queue: { id: string; depth: number }[] = [{ id: folderId, depth: 0 }];
  while (queue.length) {
    const { id, depth } = queue.shift()!;
    let pageToken: string | undefined;
    do {
      const { data } = await drive.files.list({
        q: `'${id}' in parents and trashed = false`,
        fields: 'nextPageToken, files(id, name, mimeType, size, modifiedTime)',
        pageSize: 200,
        pageToken,
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });
      for (const f of data.files ?? []) {
        if (!f.id || !f.name || !f.mimeType) continue;
        if (f.mimeType === 'application/vnd.google-apps.folder') {
          if (depth < 2 && !isSkippedFolder(f.name)) queue.push({ id: f.id, depth: depth + 1 });
        } else {
          files.push({ id: f.id, name: f.name, mimeType: f.mimeType, modifiedTime: f.modifiedTime, size: Number(f.size ?? 0) });
        }
      }
      pageToken = data.nextPageToken ?? undefined;
    } while (pageToken);
  }
  return files;
}

type PackageRow = {
  id: string;
  athlete_name: string | null;
  ig_handle: string | null;
  deliverable_key: string | null;
  status: string;
  posted_at: string | null;
  video_url: string | null;
  cover_url: string | null;
  intended_post_date: string | null;
};

export type ContentSyncReport = {
  campaign: string;
  /** What was put on a page this run, in plain words. */
  added: string[];
  /** Approved athletes this run could not finish, and why. */
  needsAPerson: string[];
  /** True when the time budget ran out; the next run continues. */
  ranOutOfTime: boolean;
  error?: string;
};

async function copyToStorage(
  service: SupabaseClient,
  campaignId: string,
  packageId: string,
  slot: 'video' | 'cover' | 'photo',
  file: FolderFile
) {
  const storagePath = `posting/${campaignId}/${packageId}/${slot}-${Date.now()}-${sanitizeFileName(file.name)}`;
  const { publicUrl } = await streamDriveFileToStorage({ fileId: file.id, storagePath });
  return { publicUrl, storagePath };
}

async function syncCampaign(
  campaignId: string,
  target: ContentTarget,
  opts: { dryRun: boolean; timeLeft: () => number }
): Promise<ContentSyncReport> {
  const report: ContentSyncReport = { campaign: target.label, added: [], needsAPerson: [], ranOutOfTime: false };
  const db = createLiveServiceSupabase();
  const storage = createServiceSupabase();
  const did = (text: string) => report.added.push(opts.dryRun ? `would add: ${text}` : text);
  // A copy of a big video can take a minute; don't start one we can't finish.
  const haveTime = () => {
    if (opts.timeLeft() > 75_000) return true;
    report.ranOutOfTime = true;
    return false;
  };

  const athletes = (await readSheet(target)).filter((a) => a.approved);

  const { data: pkgData, error: pkgError } = await db
    .from('posting_packages')
    .select('id, athlete_name, ig_handle, deliverable_key, status, posted_at, video_url, cover_url, intended_post_date')
    .eq('posting_campaign_id', campaignId);
  if (pkgError) throw new Error(pkgError.message);
  const packages = (pkgData ?? []) as PackageRow[];

  const { data: photoData, error: photoError } = await db
    .from('posting_package_files')
    .select('package_id')
    .eq('kind', 'photo')
    .in('package_id', packages.map((p) => p.id));
  if (photoError) throw new Error(photoError.message);
  const hasPhotos = new Set((photoData ?? []).map((r: { package_id: string }) => r.package_id));

  for (const athlete of athletes) {
    const mine = packages.filter(
      (p) => matchKey(target, target.matchBy === 'name' ? p.athlete_name : p.ig_handle) === athlete.key && !isPosted(p)
    );
    if (!mine.length) continue;
    const name = mine[0].athlete_name ?? athlete.key;
    const reel = mine.find((p) => p.deliverable_key === 'reel');
    const feed = mine.find((p) => p.deliverable_key === 'feed');

    // ---- post dates (no file copy, so always cheap) ----
    for (const pkg of mine) {
      if (pkg.intended_post_date) continue;
      const parsed = parseSheetDate(athlete.dates[pkg.deliverable_key ?? '']);
      if (!parsed) continue;
      if (!opts.dryRun) {
        const { error } = await db
          .from('posting_packages')
          .update({ intended_post_date: parsed.date, post_date_label: parsed.label, updated_at: new Date().toISOString() })
          .eq('id', pkg.id)
          .is('intended_post_date', null);
        if (error) { report.needsAPerson.push(`${name}: saving the ${pkg.deliverable_key} date failed (${error.message})`); continue; }
      }
      did(`${name}: ${pkg.deliverable_key} date ${parsed.label}`);
    }

    // ---- files ----
    const needVideo = !!reel && !reel.video_url;
    const needCover = !!reel && !reel.cover_url;
    const needPhotos = !!feed && !hasPhotos.has(feed.id);
    if (!needVideo && !needCover && !needPhotos) continue;

    if (!athlete.folderId) {
      report.needsAPerson.push(`${name}: approved, but the Content cell has no Drive folder link`);
      continue;
    }

    let files: (FolderFile & { size: number })[];
    try {
      files = await listFolderFiles(athlete.folderId);
    } catch (err: any) {
      report.needsAPerson.push(`${name}: couldn't open the Content folder (${err?.message || 'Drive error'})`);
      continue;
    }
    const pick = pickContent(files);
    const sizeOf = (f: FolderFile) => files.find((x) => x.id === f.id)?.size ?? 0;

    if (needVideo) {
      if (!pick.video) {
        report.needsAPerson.push(
          pick.videoProblem === 'more_than_one'
            ? `${name}: more than one video in the folder — attach the right one in the Hub`
            : `${name}: approved, but no video in the Content folder`
        );
      } else if (sizeOf(pick.video) > MAX_BYTES) {
        report.needsAPerson.push(`${name}: the video is over ${MAX_BYTES / 1048576} MB — export a smaller one`);
      } else if (opts.dryRun) {
        did(`${name}: Reel video "${pick.video.name}"`);
      } else if (haveTime()) {
        try {
          const up = await copyToStorage(storage, campaignId, reel!.id, 'video', pick.video);
          const { data: saved, error } = await db
            .from('posting_packages')
            .update({ video_url: up.publicUrl, updated_at: new Date().toISOString() })
            .eq('id', reel!.id)
            .is('video_url', null)
            .select('id');
          if (error || !saved?.length) await removeUpload(storage, up.storagePath); // someone attached one meanwhile
          else did(`${name}: Reel video "${pick.video.name}"`);
        } catch (err: any) {
          report.needsAPerson.push(`${name}: copying the video failed (${err?.message || 'error'})`);
        }
      }
    }

    if (needCover && pick.cover) {
      if (opts.dryRun) {
        did(`${name}: Reel cover "${pick.cover.name}"`);
      } else if (haveTime()) {
        try {
          const up = await copyToStorage(storage, campaignId, reel!.id, 'cover', pick.cover);
          const { data: saved, error } = await db
            .from('posting_packages')
            .update({ cover_url: up.publicUrl, updated_at: new Date().toISOString() })
            .eq('id', reel!.id)
            .is('cover_url', null)
            .select('id');
          if (error || !saved?.length) await removeUpload(storage, up.storagePath);
          else did(`${name}: Reel cover "${pick.cover.name}"`);
        } catch (err: any) {
          report.needsAPerson.push(`${name}: copying the cover failed (${err?.message || 'error'})`);
        }
      }
    }

    if (needPhotos && pick.photos.length) {
      if (pick.extraPhotos) {
        report.needsAPerson.push(`${name}: ${pick.extraPhotos} more photo(s) than a carousel holds — the first ${pick.photos.length} by name were used; swap in the Hub if needed`);
      }
      // All of an athlete's photos go on in one pass, or none start. A page
      // with some photos no longer counts as empty, so a half-filled carousel
      // would never be finished by a later run.
      if (opts.dryRun) {
        did(`${name}: ${pick.photos.length} carousel photo(s)`);
      } else if (haveTime()) {
        let position = 0;
        for (const photo of pick.photos) {
          try {
            const up = await copyToStorage(storage, campaignId, feed!.id, 'photo', photo);
            const { error } = await db.from('posting_package_files').insert({
              package_id: feed!.id,
              kind: 'photo',
              position: ++position,
              url: up.publicUrl,
              storage_path: up.storagePath,
              drive_file_id: photo.id,
              file_name: photo.name,
            });
            if (error) { position--; await removeUpload(storage, up.storagePath); throw new Error(error.message); }
          } catch (err: any) {
            report.needsAPerson.push(`${name}: copying photo "${photo.name}" failed (${err?.message || 'error'})`);
          }
        }
        if (position) did(`${name}: ${position} carousel photo(s)`);
      }
    }
  }
  return report;
}

/** Run every campaign in CONTENT_SYNC. Never throws; problems land in the report. */
export async function syncApprovedContent(opts: { dryRun: boolean; budgetMs: number }): Promise<ContentSyncReport[]> {
  const started = Date.now();
  const timeLeft = () => opts.budgetMs - (Date.now() - started);
  const reports: ContentSyncReport[] = [];
  for (const [campaignId, target] of Object.entries(CONTENT_SYNC)) {
    try {
      reports.push(await syncCampaign(campaignId, target, { dryRun: opts.dryRun, timeLeft }));
    } catch (err: any) {
      console.error('[posting-content-sync] campaign failed:', target.label, err?.message || err);
      reports.push({ campaign: target.label, added: [], needsAPerson: [], ranOutOfTime: false, error: err?.message || 'error' });
    }
  }
  return reports;
}
