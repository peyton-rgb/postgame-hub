// src/lib/drive-import.ts
// Shared helper: download a file from Google Drive → upload to Supabase storage

import { Readable } from "node:stream";
import { google } from "googleapis";
import { SupabaseClient } from "@supabase/supabase-js";
import { getGoogleAuth } from "./google-auth";

const MEDIA_BUCKET = "campaign-media";

export function getDriveClient() {
  return google.drive({ version: "v3", auth: getGoogleAuth() });
}

export function sanitizeFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/_{2,}/g, "_");
}

export interface DriveUploadResult {
  publicUrl: string;
  mimeType: string;
  isVideo: boolean;
  storagePath: string;
}

/**
 * Downloads a file from Google Drive by fileId and uploads it to
 * Supabase storage under the given storagePath prefix.
 *
 * Returns the public URL, resolved mime type, and storage path.
 */
export async function downloadAndUpload(
  supabase: SupabaseClient,
  opts: {
    fileId: string;
    fileName: string;
    storagePath: string; // e.g. "{recapId}/{athleteId}/{timestamp}-{name}"
  }
): Promise<DriveUploadResult> {
  const drive = getDriveClient();

  // Get metadata for mime type
  const meta = await drive.files.get({
    fileId: opts.fileId,
    supportsAllDrives: true,
    fields: "name, mimeType, size",
  });
  const mimeType = meta.data.mimeType ?? "application/octet-stream";
  const isVideo = mimeType.startsWith("video/");

  // Download file bytes
  const fileResponse = await drive.files.get(
    { fileId: opts.fileId, alt: "media", supportsAllDrives: true },
    { responseType: "arraybuffer" }
  );
  const fileBuffer = Buffer.from(fileResponse.data as ArrayBuffer);

  // Upload to Supabase storage
  const { error: uploadError } = await supabase.storage
    .from(MEDIA_BUCKET)
    .upload(opts.storagePath, fileBuffer, {
      contentType: mimeType,
      cacheControl: "3600",
      upsert: false,
    });

  if (uploadError) {
    throw new Error("Failed to upload to Supabase: " + uploadError.message);
  }

  // Get public URL
  const {
    data: { publicUrl },
  } = supabase.storage.from(MEDIA_BUCKET).getPublicUrl(opts.storagePath);

  return { publicUrl, mimeType, isVideo, storagePath: opts.storagePath };
}

/**
 * Copy a Drive file into campaign-media WITHOUT holding it in memory.
 *
 * downloadAndUpload() above reads the whole file into a buffer first, then
 * uploads it. For a 150–250 MB campaign video that is slow and can run past
 * a 60 s function limit, so big videos never reached posting pages. This
 * version pipes Drive's download straight into Supabase Storage as it
 * arrives (a stream), so time is just transfer time and memory stays flat.
 *
 * Used by posting pages (staff "Attach from Drive" and the automatic
 * approved-content sync). Other callers keep downloadAndUpload unchanged.
 */
export async function streamDriveFileToStorage(opts: {
  fileId: string;
  storagePath: string;
}): Promise<DriveUploadResult & { bytes: number }> {
  const drive = getDriveClient();
  const meta = await drive.files.get({
    fileId: opts.fileId,
    supportsAllDrives: true,
    fields: "mimeType, size",
  });
  const mimeType = meta.data.mimeType ?? "application/octet-stream";
  const bytes = Number(meta.data.size ?? 0);

  const download = await drive.files.get(
    { fileId: opts.fileId, alt: "media", supportsAllDrives: true },
    { responseType: "stream" }
  );
  const source = download.data as unknown as Readable;

  // .trim(): the Vercel value of NEXT_PUBLIC_SUPABASE_URL ends in a newline.
  // supabase-js strips it; a hand-built URL must too, or the saved public URL
  // carries a "\n" (Kyle Kasper's page, 2026-12-17).
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  const encodedPath = opts.storagePath.split("/").map(encodeURIComponent).join("/");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    apikey: key,
    "Content-Type": mimeType,
    "Cache-Control": "max-age=3600",
    "x-upsert": "false",
  };
  if (bytes > 0) headers["Content-Length"] = String(bytes);

  const res = await fetch(`${base}/storage/v1/object/${MEDIA_BUCKET}/${encodedPath}`, {
    method: "POST",
    headers,
    body: Readable.toWeb(source) as unknown as BodyInit,
    // Required by Node's fetch to send a streamed body.
    duplex: "half",
  } as RequestInit);
  if (!res.ok) {
    source.destroy();
    const text = await res.text().catch(() => "");
    throw new Error(`Failed to upload to Supabase (${res.status}): ${text.slice(0, 200)}`);
  }

  const publicUrl = `${base}/storage/v1/object/public/${MEDIA_BUCKET}/${encodedPath}`;
  return { publicUrl, mimeType, isVideo: mimeType.startsWith("video/"), storagePath: opts.storagePath, bytes };
}

/**
 * Build the standard storage path for a media upload.
 */
export function buildStoragePath(
  recapId: string,
  athleteId: string,
  fileName: string
): string {
  return `${recapId}/${athleteId}/${Date.now()}-${sanitizeFileName(fileName)}`;
}

/**
 * Remove an uploaded file (for rollback on downstream failure).
 */
export async function removeUpload(
  supabase: SupabaseClient,
  storagePath: string
) {
  await supabase.storage.from(MEDIA_BUCKET).remove([storagePath]);
}
