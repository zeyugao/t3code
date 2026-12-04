import { describe, expect, it } from "vite-plus/test";

import { encodeTerminalPaste, resolveModifiedTerminalInput } from "./terminalInput";

const byte = (code: number) => String.fromCharCode(code);
const ESC = byte(0x1b);
const CTRL_V = byte(0x16);

describe("resolveModifiedTerminalInput", () => {
  it.each(["A", "B", "C", "D"])("encodes ctrl+arrow %s with the cursor modifier", (arrow) => {
    expect(
      resolveModifiedTerminalInput({
        data: `${ESC}[${arrow}`,
        modifier: "ctrl",
        hostPlatform: "linux",
      }),
    ).toEqual({ kind: "write", data: `${ESC}[1;5${arrow}` });
  });

  it.each(["A", "B", "C", "D"])("encodes Alt+arrow %s with the cursor modifier", (arrow) => {
    expect(
      resolveModifiedTerminalInput({
        data: `${ESC}[${arrow}`,
        modifier: "alt",
        hostPlatform: "linux",
      }),
    ).toEqual({ kind: "write", data: `${ESC}[1;3${arrow}` });
  });

  it.each(["a", "", ESC, `${ESC}[H`, `${ESC}[1;5D`, `${ESC}[D\n`])(
    "preserves non-arrow modifier handling for %j",
    (data) => {
      expect(
        resolveModifiedTerminalInput({ data, modifier: "alt", hostPlatform: "linux" }),
      ).toEqual({
        kind: "write",
        data: `${ESC}${data}`,
      });
    },
  );

  it("pastes on ctrl+v for windows, linux, and unknown hosts", () => {
    for (const hostPlatform of ["windows", "linux", "unknown"] as const) {
      expect(resolveModifiedTerminalInput({ data: "v", modifier: "ctrl", hostPlatform })).toEqual({
        kind: "paste",
      });
      expect(resolveModifiedTerminalInput({ data: "V", modifier: "ctrl", hostPlatform })).toEqual({
        kind: "paste",
      });
    }
  });

  it.each(["mac", "linux", "windows", "unknown"] as const)(
    "pastes from the device on Command+V on a %s host",
    (hostPlatform) => {
      expect(
        resolveModifiedTerminalInput({ data: "v", modifier: "command", hostPlatform }),
      ).toEqual({
        kind: "paste",
      });
    },
  );

  it.each([
    ["mac", byte(0x01), byte(0x05)],
    ["linux", byte(0x01), byte(0x05)],
    ["unknown", `${ESC}[H`, `${ESC}[F`],
    ["windows", `${ESC}[H`, `${ESC}[F`],
  ] as const)(
    "sends Command+Left/Right as line movement on a %s host",
    (hostPlatform, home, end) => {
      expect(
        resolveModifiedTerminalInput({ data: `${ESC}[D`, modifier: "command", hostPlatform }),
      ).toEqual({ kind: "write", data: home });
      expect(
        resolveModifiedTerminalInput({ data: `${ESC}[C`, modifier: "command", hostPlatform }),
      ).toEqual({ kind: "write", data: end });
    },
  );

  it.each([`${ESC}[A`, "k"])("passes unmapped Command input %j through unchanged", (data) => {
    for (const hostPlatform of ["mac", "linux", "windows", "unknown"] as const) {
      expect(resolveModifiedTerminalInput({ data, modifier: "command", hostPlatform })).toEqual({
        kind: "write",
        data,
      });
    }
  });

  it("forwards raw Ctrl+V on mac hosts", () => {
    expect(
      resolveModifiedTerminalInput({ data: "v", modifier: "ctrl", hostPlatform: "mac" }),
    ).toEqual({ kind: "write", data: CTRL_V });
  });

  it.each(["mac", "linux", "windows", "unknown"] as const)(
    "sends Alt+V to the terminal on a %s host",
    (hostPlatform) => {
      expect(resolveModifiedTerminalInput({ data: "v", modifier: "alt", hostPlatform })).toEqual({
        kind: "write",
        data: `${ESC}v`,
      });
    },
  );

  it("encodes Alt+Left as a modified cursor key on mac hosts", () => {
    expect(
      resolveModifiedTerminalInput({ data: `${ESC}[D`, modifier: "alt", hostPlatform: "mac" }),
    ).toEqual({ kind: "write", data: `${ESC}[1;3D` });
  });
});

describe("encodeTerminalPaste", () => {
  it("turns LF and CRLF line breaks into a single carriage return each", () => {
    expect(encodeTerminalPaste("one\ntwo\r\nthree\n")).toBe("one\rtwo\rthree\r");
  });

  it("replaces unsafe control bytes with spaces but keeps tabs", () => {
    expect(encodeTerminalPaste(`a${byte(0)}b${ESC}c${byte(0x7f)}d\te`)).toBe("a b c d\te");
  });

  it("never lets a bracketed-paste end marker reach the shell", () => {
    expect(encodeTerminalPaste(`safe${ESC}[201~; rm -rf /\n`)).toBe("safe [201~; rm -rf /\r");
  });
});
