import { PassThrough } from "node:stream";
import { expect, vi } from "vitest";

const terminal = vi.hoisted(() => ({
  fd: 123_456,
  available: true,
  isTTY: true,
  output: "",
  opens: 0,
  closes: 0,
  input: undefined as PassThrough | undefined,
  reply: undefined as
    ((output: string, input: PassThrough) => void) | undefined,
}));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      if (args[0] !== "/dev/tty") return fs.openSync(...args);
      terminal.opens++;
      if (!terminal.available) throw new Error("No controlling terminal");
      expect(args[1]).toBe("r+");
      return terminal.fd;
    },
    closeSync: (fd: number) => {
      if (fd !== terminal.fd) return fs.closeSync(fd);
      terminal.closes++;
    },
    writeSync: (...args: Parameters<typeof fs.writeSync>) => {
      if (args[0] !== terminal.fd) return fs.writeSync(...args);
      const output = String(args[1]);
      terminal.output += output;
      queueMicrotask(() => terminal.reply?.(output, terminal.input!));
      return Buffer.byteLength(output);
    },
  };
});
vi.mock("node:tty", () => ({
  isatty: (fd: number) => fd === terminal.fd && terminal.isTTY,
  ReadStream: class extends PassThrough {
    constructor(fd: number) {
      super();
      expect(fd).toBe(terminal.fd);
      terminal.input = this;
    }
  },
}));

export function confirmationCode(output: string) {
  const code = /Confirmation code: ([A-Z0-9]{6})\n/.exec(output)?.[1];
  expect(code).toBeDefined();
  return code!;
}

export function resetTerminal() {
  Object.assign(terminal, {
    available: true,
    isTTY: true,
    output: "",
    opens: 0,
    closes: 0,
    input: undefined,
    reply: undefined,
  });
}

export { terminal };
