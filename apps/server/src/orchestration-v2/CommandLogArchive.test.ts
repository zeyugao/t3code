// @effect-diagnostics nodeBuiltinImport:off - uses Node to write fixture files for the archive reader.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { expect, it } from "vite-plus/test";
import { readCommandLogArchive } from "./CommandLogArchive.ts";

it("pages archived UTF-8 output without exposing process markers or mixing reused task IDs", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-command-log-"));
  try {
    const sessionId = "test-session";
    const taskId = "bg-1";
    const nonce = "0".repeat(32);
    const directory = NodePath.join(root, "pi-bash", sessionId);
    await NodeFSP.mkdir(directory, { recursive: true });
    const first = Buffer.from("first\n" + "文件\n".repeat(5000));
    const marker = Buffer.from("\n__PI_BG_EXIT__:test:0\n");
    const last = Buffer.from("\ndescendant\n");
    const archive = {
      sessionId,
      taskId,
      nonce,
      length: first.length + last.length,
      removed: [{ start: first.length, end: first.length + marker.length }],
    };
    const archivedFile = NodePath.join(directory, `${taskId}-${nonce}.log.gz`);
    await NodeFSP.writeFile(archivedFile, NodeZlib.gzipSync(Buffer.concat([first, marker, last])));
    await NodeFSP.writeFile(
      NodePath.join(directory, `${taskId}-${"1".repeat(32)}.log`),
      "a different command",
    );
    let page = await readCommandLogArchive(root, archive, undefined);
    let output = page.text;
    while (page.before !== null) {
      page = await readCommandLogArchive(root, archive, page.before);
      output = page.text + output;
    }
    expect(output).toBe(Buffer.concat([first, last]).toString("utf8"));
    await NodeFSP.rm(archivedFile);
    await expect(readCommandLogArchive(root, archive, undefined)).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
