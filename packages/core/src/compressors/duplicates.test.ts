import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { foldDuplicates } from "./duplicates.js";

describe("duplicate folding", () => {
  it("keeps a representative and the total count of each worker retry", () => {
    const text = readFileSync(
      new URL("./fixtures/worker-retry.txt", import.meta.url),
      "utf8",
    );
    const view = foldDuplicates(text);
    expect(view.length).toBeLessThan(text.length);
    expect(view).toContain(
      "Connecting to queue orders.incoming\nSocket closed before handshake completed\nRetrying connection in 500 ms\n[3-line block ×3]",
    );
    expect(view).toContain("Waiting for the first delivery [×3]");
    expect(view).toContain("Received order 1702");
  });

  it("handles repeated blocks with common lines and separators", () => {
    for (const lines of [
      ["a", "b", "a", "c", "b", "c"].map((key) => `processing group ${key}`),
      Array.from({ length: 40 }, (_, i) => [
        "",
        `processing group ${i}`,
      ]).flat(),
    ]) {
      const block = lines.join("\n") + "\n";
      expect(foldDuplicates(block + block)).toBe(
        block + `[${lines.length}-line block ×2]\n`,
      );
    }
  });

  it("retains line endings around runs and the last unterminated line", () => {
    const line = "Résumé received from the worker";
    expect(foldDuplicates("start\r\n" + (line + "\r\n").repeat(2) + line)).toBe(
      `start\r\n${line} [×3]`,
    );
    expect(foldDuplicates("long line here\r\n".repeat(3) + "last\n")).toBe(
      "long line here [×3]\r\nlast\n",
    );
  });

  it.each(["", "unique\r\nnext\n", "x\nx", "A\nB\nC\nA\nB\nD"])(
    "leaves a non-reducing input unchanged",
    (text) => expect(foldDuplicates(text)).toBe(text),
  );
});
