// oxlint-disable effecttsgo/node-builtin-import -- uses Node to write fixture files for the archive reader.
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

it.each(["plain", "gzip", "sealed while paging"] as const)(
  "recovers log output after the session ends (%s)",
  async (mode) => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-command-log-"));
    try {
      const directory = NodePath.join(root, "pi-bash", "test-session");
      const nonce = "1".repeat(32);
      const archive = {
        sessionId: "test-session",
        taskId: "bg-1",
        nonce,
        open: true as const,
        length: 0,
        removed: [],
      };
      const first = Buffer.from("first\n" + "文件\n".repeat(2500));
      const markers = Buffer.from(`\n__PI_BG_EXIT__:${nonce}:0\n\n__PI_BG_LIMIT__:${nonce}\n`);
      const last = Buffer.from("文件\n" + "x".repeat(16 * 1024 - 30));
      const log = Buffer.concat([first, markers, last]);
      const path = NodePath.join(directory, `bg-1-${nonce}.log`);
      await NodeFSP.mkdir(directory, { recursive: true });
      await (mode === "gzip"
        ? NodeFSP.writeFile(path + ".gz", NodeZlib.gzipSync(log))
        : NodeFSP.writeFile(path, log));
      let page = await readCommandLogArchive(root, archive, undefined);
      let previousArchive: Parameters<typeof readCommandLogArchive>[1] = archive;
      if (mode === "sealed while paging") {
        await NodeFSP.writeFile(path + ".gz", NodeZlib.gzipSync(log));
        await NodeFSP.unlink(path);
        previousArchive = {
          sessionId: archive.sessionId,
          taskId: archive.taskId,
          nonce,
          length: first.length + last.length,
          removed: [{ start: first.length, end: first.length + markers.length }],
        };
      }
      let output = page.text;
      while (page.before !== null) {
        page = await readCommandLogArchive(root, previousArchive, page.before);
        output = page.text + output;
      }
      expect(output).toBe(Buffer.concat([first, last]).toString("utf8"));
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  },
);

it("does not expose a partial exit marker at the end of an open log", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-command-log-"));
  try {
    const sessionId = "test-session";
    const taskId = "bg-1";
    const nonce = "2".repeat(32);
    const directory = NodePath.join(root, "pi-bash", sessionId);
    await NodeFSP.mkdir(directory, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(directory, `${taskId}-${nonce}.log`),
      `last output\n__PI_BG_EXIT__:${nonce}:`,
    );
    await expect(
      readCommandLogArchive(
        root,
        { sessionId, taskId, nonce, open: true, length: 0, removed: [] },
        undefined,
      ),
    ).resolves.toEqual({ text: "last output", before: null });
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
