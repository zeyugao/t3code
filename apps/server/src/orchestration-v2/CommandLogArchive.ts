// @effect-diagnostics nodeBuiltinImport:off - a byte range reader must close the file and decompressor when its consumer exits.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import type {
  OrchestrationV2CommandArchive,
  OrchestrationV2CommandLogPage,
} from "@t3tools/contracts";

const PAGE_BYTES = 16 * 1024;

async function readRanges(
  path: string,
  ranges: ReadonlyArray<{ readonly start: number; readonly end: number }>,
): Promise<Buffer> {
  try {
    const file = await NodeFSP.open(path, NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW);
    try {
      const chunks = [];
      for (const { start, end } of ranges) {
        const buffer = Buffer.alloc(end - start);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
        chunks.push(buffer.subarray(0, bytesRead));
      }
      return Buffer.concat(chunks);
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
      for (const { start, end } of ranges) {
        const from = Math.max(start - offset, 0);
        const to = Math.min(end - offset, chunk.length);
        if (to > from) parts.push(chunk.subarray(from, to));
      }
      offset += chunk.length;
      if (offset >= (ranges.at(-1)?.end ?? 0)) break;
    }
    return Buffer.concat(parts);
  } finally {
    source.destroy();
    decoded.destroy();
  }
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
  const end = Math.min(archive.length, before ?? archive.length);
  const start = Math.max(0, end - PAGE_BYTES);
  const ranges = [];
  let skipped = 0;
  let cursor = start;
  let physicalEnd = 0;
  for (const region of [...archive.removed].sort((a, b) => a.start - b.start)) {
    if (region.end <= region.start || region.start < physicalEnd)
      throw new Error("Invalid command log regions.");
    const boundary = region.start - skipped;
    if (cursor < boundary && cursor < end) {
      const to = Math.min(end, boundary);
      ranges.push({ start: cursor + skipped, end: to + skipped });
      cursor = to;
    }
    if (cursor === end) break;
    physicalEnd = region.end;
    skipped += region.end - region.start;
  }
  if (cursor < end) ranges.push({ start: cursor + skipped, end: end + skipped });
  if (ranges.length === 0) return { text: "", before: null };
  const bytes = await readRanges(
    NodePath.join(stateDir, "pi-bash", archive.sessionId, `${archive.taskId}-${archive.nonce}.log`),
    ranges,
  );
  let skip = 0;
  while (skip < bytes.length && (bytes[skip]! & 0xc0) === 0x80) skip++;
  return {
    text: bytes.subarray(skip).toString("utf8"),
    before: start === 0 ? null : start + skip,
  };
}
