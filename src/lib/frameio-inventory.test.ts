// ============================================================
// Frame.io inventory helpers — the three places a silent mistake would put
// wrong rows in the footage list:
//   1. sorting a folder's children into files and sub-folders
//   2. reading a clip's length out of Frame.io's metadata
//   3. reading the "next page" cursor (get it wrong and a big folder is
//      either cut short or walked forever)
//
// Run: npm test
// ============================================================

import { test } from "node:test";
import assert from "node:assert/strict";
import { splitChildren, metadataNumber, cursorFromNextLink } from "./frameio-inventory.ts";

const FOLDER = {
  folder_id: "root-1",
  project_id: "proj-1",
  project_name: "Test Project",
  path: "Test Project",
  depth: 0,
};
const NOW = "2026-12-08T00:00:00.000Z";

test("files, folders and version stacks land in the right list", () => {
  const { files, folders } = splitChildren(
    [
      { id: "f1", type: "file", name: "A001.mov", file_size: 2_000_000, media_type: "video/quicktime" },
      { id: "d1", type: "folder", name: "DAY 1" },
      {
        id: "vs1",
        type: "version_stack",
        name: "Edit",
        head_version: { id: "f2", type: "file", name: "Edit_V3.mp4", file_size: 500 },
      },
      { id: "vs2", type: "version_stack", name: "Empty stack", head_version: null },
    ],
    FOLDER,
    NOW
  );

  assert.deepEqual(files.map((f) => f.file_id), ["f1", "f2"]);
  assert.equal(files[0].folder_path, "Test Project");
  assert.equal(files[0].version_stack_id, null);
  assert.equal(files[1].version_stack_id, "vs1");
  assert.equal(files[1].name, "Edit_V3.mp4");

  assert.equal(folders.length, 1);
  assert.equal(folders[0].path, "Test Project / DAY 1");
  assert.equal(folders[0].depth, 1);
  assert.equal(folders[0].parent_id, "root-1");
});

test("a version stack whose newest file has no name falls back to the stack's name", () => {
  const { files } = splitChildren(
    [{ id: "vs1", type: "version_stack", name: "Hero cut", head_version: { id: "f9", type: "file" } }],
    FOLDER,
    NOW
  );
  assert.equal(files[0].name, "Hero cut");
});

test("length is read from a metadata list, whichever key holds the label", () => {
  assert.equal(metadataNumber([{ field_definition_name: "Duration", value: 19.32 }], ["duration"]), 19.32);
  assert.equal(metadataNumber([{ name: "duration", value: "7.5" }], ["duration"]), 7.5);
  assert.equal(metadataNumber({ Duration: 3 }, ["duration"]), 3);
});

test("length is null, not zero, when Frame.io has not measured it", () => {
  assert.equal(metadataNumber([], ["duration"]), null);
  assert.equal(metadataNumber(null, ["duration"]), null);
  assert.equal(metadataNumber([{ field_definition_name: "Duration", value: null }], ["duration"]), null);
  assert.equal(metadataNumber([{ field_definition_name: "Notes", value: 12 }], ["duration"]), null);
});

test("the next-page cursor is pulled out of Frame.io's link", () => {
  assert.equal(
    cursorFromNextLink("/v4/accounts/a/folders/f/children?after=g3QAAAACdw%3D%3D"),
    "g3QAAAACdw=="
  );
  assert.equal(cursorFromNextLink(null), null);
  assert.equal(cursorFromNextLink("/v4/accounts/a/folders/f/children"), null);
});
