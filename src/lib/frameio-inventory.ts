// ============================================================
// Frame.io inventory — the pure helpers.
//
// The crawler (/api/cron/frameio-inventory) asks Frame.io "what is in this
// folder?" and gets back a page of items. These helpers turn that page into
// rows for frameio_inventory_files and frameio_inventory_folders.
//
// Nothing here talks to the network or the database, so it can be tested with
// `npm test` (see frameio-inventory.test.ts).
// ============================================================

/** One child of a folder, as Frame.io V4 returns it (only the fields we read). */
export type FrameioChild = {
  id: string;
  type: "file" | "folder" | "version_stack" | string;
  name?: string | null;
  parent_id?: string | null;
  project_id?: string | null;
  file_size?: number | null;
  media_type?: string | null;
  status?: string | null;
  view_url?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  metadata?: unknown;
  /** Only on a version stack: its newest file. */
  head_version?: FrameioChild | null;
};

/** The folder being walked: the row from frameio_inventory_folders. */
export type InventoryFolder = {
  folder_id: string;
  project_id: string;
  project_name: string | null;
  path: string;
  depth: number;
};

export type FileRow = {
  file_id: string;
  project_id: string;
  project_name: string | null;
  folder_id: string;
  folder_path: string;
  name: string;
  version_stack_id: string | null;
  file_size: number | null;
  media_type: string | null;
  status: string | null;
  duration_seconds: number | null;
  frame_rate: number | null;
  metadata: unknown;
  view_url: string | null;
  frameio_created_at: string | null;
  frameio_updated_at: string | null;
  last_seen_at: string;
};

export type FolderRow = {
  folder_id: string;
  project_id: string;
  project_name: string | null;
  parent_id: string;
  name: string | null;
  path: string;
  depth: number;
  frameio_created_at: string | null;
  frameio_updated_at: string | null;
};

const asNumber = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};

/**
 * Pull one number (e.g. Duration) out of Frame.io's metadata.
 *
 * Frame.io sends metadata as a list of fields. The exact key that holds a
 * field's label has differed between responses, so this accepts any of the
 * shapes seen: a list of { field_definition_name | name | label, value }, or a
 * plain { "Duration": 12.5 } object. An unrecognised shape returns null and
 * the raw metadata is still saved, so nothing is lost.
 */
export function metadataNumber(metadata: unknown, wanted: string[]): number | null {
  const want = wanted.map((w) => w.toLowerCase());
  if (Array.isArray(metadata)) {
    for (const entry of metadata) {
      if (!entry || typeof entry !== "object") continue;
      const e = entry as Record<string, unknown>;
      const label = [e.field_definition_name, e.name, e.label, e.field_name, e.key].find(
        (x) => typeof x === "string"
      ) as string | undefined;
      if (!label || !want.includes(label.toLowerCase())) continue;
      const n = asNumber(e.value);
      if (n !== null) return n;
    }
    return null;
  }
  if (metadata && typeof metadata === "object") {
    for (const [k, v] of Object.entries(metadata as Record<string, unknown>)) {
      if (!want.includes(k.toLowerCase())) continue;
      const n = asNumber(v);
      if (n !== null) return n;
    }
  }
  return null;
}

function fileRow(
  file: FrameioChild,
  folder: InventoryFolder,
  versionStackId: string | null,
  fallbackName: string | null,
  now: string
): FileRow {
  return {
    file_id: file.id,
    project_id: folder.project_id,
    project_name: folder.project_name,
    folder_id: folder.folder_id,
    folder_path: folder.path,
    name: file.name || fallbackName || "(no name)",
    version_stack_id: versionStackId,
    file_size: asNumber(file.file_size),
    media_type: file.media_type ?? null,
    status: file.status ?? null,
    duration_seconds: metadataNumber(file.metadata, ["duration"]),
    frame_rate: metadataNumber(file.metadata, ["frame rate", "frame_rate", "fps"]),
    metadata: file.metadata ?? null,
    view_url: file.view_url ?? null,
    frameio_created_at: file.created_at ?? null,
    frameio_updated_at: file.updated_at ?? null,
    last_seen_at: now,
  };
}

/**
 * Sort one page of a folder's children into file rows and sub-folder rows.
 *
 * A version stack (several versions of one file, stacked) is recorded as its
 * newest file, with version_stack_id set. Older versions inside the stack are
 * not listed here.
 */
export function splitChildren(
  items: FrameioChild[],
  folder: InventoryFolder,
  now: string = new Date().toISOString()
): { files: FileRow[]; folders: FolderRow[] } {
  const files: FileRow[] = [];
  const folders: FolderRow[] = [];
  for (const item of items) {
    if (!item || !item.id) continue;
    if (item.type === "folder") {
      folders.push({
        folder_id: item.id,
        project_id: folder.project_id,
        project_name: folder.project_name,
        parent_id: folder.folder_id,
        name: item.name ?? null,
        path: `${folder.path} / ${item.name ?? "(no name)"}`,
        depth: folder.depth + 1,
        frameio_created_at: item.created_at ?? null,
        frameio_updated_at: item.updated_at ?? null,
      });
    } else if (item.type === "version_stack") {
      if (item.head_version?.id) {
        files.push(fileRow(item.head_version, folder, item.id, item.name ?? null, now));
      }
    } else if (item.type === "file") {
      files.push(fileRow(item, folder, null, null, now));
    }
  }
  return { files, folders };
}

/**
 * Frame.io's "next page" link is a path with an `after` cursor on it. Return
 * just the cursor, or null when there is no next page.
 */
export function cursorFromNextLink(next: string | null | undefined): string | null {
  if (!next) return null;
  const q = next.indexOf("?");
  if (q === -1) return null;
  return new URLSearchParams(next.slice(q + 1)).get("after");
}
