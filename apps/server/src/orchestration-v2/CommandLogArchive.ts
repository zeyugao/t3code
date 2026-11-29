// oxlint-disable effecttsgo/node-builtin-import -- a byte range reader must close the file and decompressor when its consumer exits.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import type {
  OrchestrationV2CommandArchive,
  OrchestrationV2CommandLogPage,
} from "@t3tools/contracts/orchestrationV2";

const PAGE_BYTES = 16 * 1024;
const MARKER_OVERLAP = 96;
type Region = { readonly start: number; readonly end: number };

async function readRange(path: string, { start, end }: Region): Promise<Buffer> {
  try {
    const file = await NodeFSP.open(path, NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW);
    try {
      const buffer = Buffer.alloc(end - start);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
      return buffer.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const compressed = await NodeFSP.open(
    path + ".gz",
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW,
  );
  const source = compressed.createReadStream();
  const decoded = NodeZlib.createGunzip();
  source.on("error", (error) => decoded.destroy(error));
  source.pipe(decoded);
  let offset = 0;
  const parts: Buffer[] = [];
  try {
    for await (const data of decoded) {
      const chunk = Buffer.from(data);
      const from = Math.max(start - offset, 0);
      const to = Math.min(end - offset, chunk.length);
      if (to > from) parts.push(chunk.subarray(from, to));
      offset += chunk.length;
      if (offset >= end) break;
    }
    return Buffer.concat(parts);
  } finally {
    source.destroy();
    decoded.destroy();
  }
}

async function readOpenLogLength(path: string): Promise<number> {
  const flags = NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW;
  try {
    const file = await NodeFSP.open(path, flags);
    try {
      return (await file.stat()).size;
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const file = await NodeFSP.open(path + ".gz", flags);
  try {
    const { size } = await file.stat();
    if (size < 18) throw new Error("Invalid compressed command log.");
    const length = Buffer.alloc(4);
    const { bytesRead } = await file.read(length, 0, length.length, size - length.length);
    if (bytesRead !== length.length) throw new Error("Invalid compressed command log.");
    return length.readUInt32LE();
  } finally {
    await file.close();
  }
}

function commandLogPage(
  bytes: Buffer,
  offset: number,
  page: Region,
  removed: ReadonlyArray<Region>,
): OrchestrationV2CommandLogPage {
  const parts: Buffer[] = [];
  let before = page.start;
  let cursor = page.start;
  const end = Math.min(page.end, offset + bytes.length);
  const append = (limit: number) => {
    if (parts.length === 0) {
      while (cursor < limit && (bytes[cursor - offset]! & 0xc0) === 0x80) cursor++;
      if (cursor < limit) before = cursor;
    }
    if (cursor < limit) parts.push(bytes.subarray(cursor - offset, limit - offset));
  };
  for (const region of removed) {
    if (region.end <= cursor) continue;
    if (region.start >= end) break;
    append(region.start);
    cursor = region.end;
  }
  append(end);
  return { text: Buffer.concat(parts).toString("utf8"), before: page.start === 0 ? null : before };
}

async function readOpenLog(path: string, nonce: string, before: number | undefined) {
  const length = await readOpenLogLength(path);
  const end = Math.min(length, before ?? length);
  const start = Math.max(0, end - PAGE_BYTES);
  if (end === 0) return { text: "", before: null };
  const range = { start: Math.max(0, start - MARKER_OVERLAP), end: end + MARKER_OVERLAP };
  const bytes = await readRange(path, range);
  const marker = new RegExp(`\\n__PI_BG_(?:EXIT__:${nonce}:-?\\d*|LIMIT__:${nonce})(?:\\n|$)`, "g");
  const removed = Array.from(bytes.toString("latin1").matchAll(marker), (match) => ({
    start: range.start + match.index,
    end: range.start + match.index + match[0].length,
  }));
  return commandLogPage(bytes, range.start, { start, end }, removed);
}

export async function readCommandLogArchive(
  stateDir: string,
  archive: OrchestrationV2CommandArchive,
  before: number | undefined,
): Promise<OrchestrationV2CommandLogPage> {
  if (
    !/^[a-zA-Z0-9_-]{1,128}$/.test(archive.sessionId) ||
    !/^bg-[0-9]+$/.test(archive.taskId) ||
    !/^[a-f0-9]{32}$/.test(archive.nonce)
  )
    throw new Error("Invalid command log reference.");
  const path = NodePath.join(
    stateDir,
    "pi-bash",
    archive.sessionId,
    `${archive.taskId}-${archive.nonce}.log`,
  );
  if (archive.open) return readOpenLog(path, archive.nonce, before);

  const removed = [...archive.removed].sort((a, b) => a.start - b.start);
  let length = archive.length;
  let markerEnd = 0;
  for (const region of removed) {
    if (region.end <= region.start || region.start < markerEnd)
      throw new Error("Invalid command log regions.");
    markerEnd = region.end;
    length += region.end - region.start;
  }
  if (!Number.isSafeInteger(length) || length < markerEnd)
    throw new Error("Invalid command log length.");
  const end = Math.min(length, before ?? length);
  if (end === 0) return { text: "", before: null };
  const page = { start: Math.max(0, end - PAGE_BYTES), end };
  return commandLogPage(await readRange(path, page), page.start, page, removed);
}
