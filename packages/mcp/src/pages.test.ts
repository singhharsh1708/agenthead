import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  EvidenceStore,
  readToolCalls,
  approximateTokenCounter,
} from "@agenthead/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createServer } from "./server.js";
import { packPage, recoverPage, savePack } from "./pages.js";
import { packContext } from "./pack-adapter.js";

let project: string;
let store: EvidenceStore;
beforeEach(() => {
  project = realpathSync.native(mkdtempSync(join(tmpdir(), "mcp-pages-")));
  store = new EvidenceStore(project);
});
afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true, maxRetries: 10 });
});

function data(result: { [key: string]: unknown }) {
  const text = (result["content"] as { text: string }[])[0]!.text;
  return JSON.parse(
    text.slice(text.indexOf("\n{") + 1, text.lastIndexOf("\n<<<")),
  );
}
const put = (raw: Buffer, id = "log") =>
  store.put({
    id,
    kind: "tool_output",
    raw,
    source: { type: "command", command: "check", exit_code: 1 },
    provenance: "executed",
    produced_by: "test",
    task_id: "test",
  });

const decoded = (page: { text?: string; bytes?: string }) =>
  page.text !== undefined
    ? Buffer.from(page.text, "utf8")
    : Buffer.from(page.bytes!, "base64");

it.each([
  "unicode",
  "CJK",
  "emoji",
  "CRLF",
  "empty",
  "NUL",
  "huge line",
  "binary",
  "escaped",
  "ANSI",
])(
  "reassembles %s byte-exact within the serialized cap",
  (kind) => {
    const bytes =
      kind === "CJK"
        ? Buffer.from("漢字かな".repeat(2000))
        : kind === "emoji"
          ? Buffer.from("🙂".repeat(2000))
          : kind === "CRLF"
            ? Buffer.from("line ü漢🙂\r\n".repeat(2000))
            : kind === "empty"
              ? Buffer.alloc(0)
              : kind === "NUL"
                ? Buffer.from("hello\0world".repeat(2000))
                : kind === "unicode"
                  ? Buffer.from("🙂漢字\n".repeat(500))
                  : kind === "binary"
                    ? Buffer.from(
                        Array.from({ length: 4000 }, (_, i) => i % 256),
                      )
                    : kind === "escaped"
                      ? Buffer.from('"\\\t\n'.repeat(1000))
                      : kind === "ANSI"
                        ? Buffer.from(
                            "\x1b[31mFAIL\x1b[0m test_x \b\f\x7f\n".repeat(
                              2000,
                            ),
                          )
                        : Buffer.from("x".repeat(2 * 1024 * 1024));
    put(bytes);
    const accepted = store.getOriginal("log").bytes;
    const chunks: Buffer[] = [];
    let cursor: string | undefined;
    let offset = 0;
    do {
      const result = recoverPage(
        store,
        cursor ? { cursor, max_bytes: 16384 } : { id: "log", max_bytes: 16384 },
      );
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(
        16384,
      );
      const page = data(result);
      expect(page.start).toBe(offset);
      const chunk = decoded(page);
      if (
        [
          "unicode",
          "CJK",
          "emoji",
          "CRLF",
          "empty",
          "huge line",
          "escaped",
          "ANSI",
        ].includes(kind)
      ) {
        expect(page).toHaveProperty("text");
        expect(page).not.toHaveProperty("bytes");
      } else {
        expect(page).toHaveProperty("bytes");
        expect(page).not.toHaveProperty("text");
      }
      chunks.push(chunk);
      offset += chunk.length;
      expect(page.end).toBe(offset);
      cursor = page.next_cursor;
    } while (cursor);
    expect(Buffer.concat(chunks)).toEqual(accepted);
    expect(store.recoveryStats().byTask).toEqual([{ taskId: null, count: 1 }]);
  },
  60_000,
);

it("validates plain handle:offset continuations and survives a restart", () => {
  put(Buffer.from("🙂".repeat(4000)));
  const first = data(
    recoverPage(store, { id: "log", start: 1, end: 12001, max_bytes: 2048 }),
  );
  const cursor = first.next_cursor as string;
  expect(cursor).toBe(`${first.handle}:${first.end}`);
  const handle = first.handle;
  for (const bad of [
    "",
    "bad",
    `${handle}:-1`,
    `${handle}:1.5`,
    `${handle}:12001`,
    `${handle}:9007199254740992`,
    `sha256:${"g".repeat(64)}:1:12001:2`,
    `sha256:${"a".repeat(64)}:1:12001:2`,
    cursor.replace(":12001:", ":20000:"),
  ]) {
    expect(() =>
      recoverPage(store, { cursor: bad, max_bytes: 2048 }),
    ).toThrow();
  }
  expect(() =>
    recoverPage(store, { id: "log", cursor, max_bytes: 2048 }),
  ).toThrow(/only cursor/);
  // Offsets are public byte selectors, not authenticated capabilities.
  expect(
    data(recoverPage(store, { cursor: `${handle}:2`, max_bytes: 2048 })).start,
  ).toBe(2);
  store.close();
  store = new EvidenceStore(project);
  const second = data(recoverPage(store, { cursor, max_bytes: 2048 }));
  expect(second.start).toBe(first.end);
  expect(decoded(second)).toEqual(
    store.getOriginal("log").bytes.subarray(second.start, second.end),
  );
});

it("recovers with a read-only storage directory without creating a cursor key", () => {
  put(Buffer.from("read only 漢🙂\r\n".repeat(300)));
  const directory = join(project, ".agenthead");
  chmodSync(directory, 0o555);
  try {
    const first = data(recoverPage(store, { id: "log", max_bytes: 2048 }));
    expect(first.text).toContain("read only");
    expect(
      data(recoverPage(store, { cursor: first.next_cursor, max_bytes: 2048 }))
        .start,
    ).toBe(first.end);
    expect(existsSync(join(directory, "cursor.key"))).toBe(false);
  } finally {
    chmodSync(directory, 0o755);
  }
});

it("views 100 lines or a symbol over the original blob, with byte selectors for huge lines", () => {
  put(
    Buffer.from(
      Array.from(
        { length: 200 },
        (_, i) => `line ${i + 1} ${i === 110 ? "targetSymbol" : ""}\n`,
      ).join(""),
    ),
  );
  const lines = data(
    recoverPage(store, { id: "log", start_line: 20, max_bytes: 16384 }),
  );
  expect(decoded(lines).toString()).toMatch(/^line 20 /);
  expect(decoded(lines).toString().trim().split("\n")).toHaveLength(100);
  const symbol = data(
    recoverPage(store, { id: "log", symbol: "targetSymbol", max_bytes: 16384 }),
  );
  expect(symbol.start).toBeGreaterThan(lines.start);
  expect(symbol.text).toMatch(/^line 111 targetSymbol/);
  const interval = data(
    recoverPage(store, { id: "log", start: 1, end: 3, max_bytes: 2048 }),
  );
  expect(decoded(interval)).toEqual(
    store.getOriginal("log").bytes.subarray(1, 3),
  );
});

it("filters secrets before choosing byte intervals and rejects snapshots under a stricter policy", () => {
  put(Buffer.from("password=veryPrivateValue\n" + "x".repeat(8000)));
  const first = recoverPage(store, { id: "log", max_bytes: 2048 });
  expect(JSON.stringify(first)).not.toContain("veryPrivateValue");
  expect(decoded(data(first)).toString()).toContain("[REDACTED");
  store.addSecretPatterns([{ type: "credential", pattern: /x{10}/g }]);
  expect(() =>
    recoverPage(store, { cursor: data(first).next_cursor, max_bytes: 2048 }),
  ).toThrow();
});

it("pages many omissions once and preserves content-addressed packs across store changes", () => {
  const candidates = Array.from({ length: 200 }, (_, i) =>
    put(Buffer.from("worker output ".repeat(300)), `log-${i}`),
  );
  const pack = packContext(store, { task: "worker", candidates, budget: 1 });
  const id = data(
    savePack(store, pack, { ...pack, task: "x".repeat(10000) }, 1024),
  ).pack_id;
  expect(
    data(savePack(store, pack, { ...pack, task: "x".repeat(10000) }, 1024))
      .pack_id,
  ).toBe(id);
  const ids: string[] = [];
  let cursor: string | null = `${id}:0`;
  let pages = 0;
  while (cursor) {
    const result = packPage(store, cursor, 1024);
    expect(
      approximateTokenCounter.count(JSON.stringify(result)),
    ).toBeLessThanOrEqual(1024);
    const page = data(result);
    expect(page.item_count).toBe(200);
    expect(page).not.toHaveProperty("omitted");
    ids.push(...page.items.map((item: { id: string }) => item.id));
    cursor = page.next_cursor;
    pages++;
    if (pages === 1) {
      put(Buffer.from("changed"), "new");
      store.close();
      store = new EvidenceStore(project);
    }
  }
  expect(ids).toEqual(pack.items.map((item) => item.id));
  expect(pages).toBeGreaterThan(1);
  expect(() => packPage(store, `${id}:9999`, 1024)).toThrow();
});

it("returns pin_overflow and handles instead of an oversized mandatory pin", () => {
  const record = store.put({
    id: "failure",
    kind: "error",
    content: "Error: boom\n".repeat(10000),
    source: { type: "command", command: "check", exit_code: 1 },
    provenance: "executed",
    produced_by: "test",
    task_id: "test",
  });
  const pack = packContext(store, {
    task: "fix error",
    candidates: [record],
    budget: 100000,
  });
  const page = savePack(store, pack, { ...pack }, 1024);
  expect(
    approximateTokenCounter.count(JSON.stringify(page)),
  ).toBeLessThanOrEqual(1024);
  expect(data(page)).toMatchObject({
    status: "pin_overflow",
    items: [
      {
        id: "failure",
        mode: "omitted",
        handle: expect.stringMatching(/^sha256:/),
      },
    ],
  });
});

it("logs successful and failed MCP calls per run without evidence text", async () => {
  put(Buffer.from("local content\n".repeat(1000)));
  const api = createServer(project, { runId: "run-212" });
  const client = new Client({ name: "test", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await api.server.connect(right);
  await client.connect(left);
  try {
    await client.callTool({
      name: "pack",
      arguments: { task: "local", budget: 10000 },
    });
    const result = await client.callTool({
      name: "recover",
      arguments: { id: "log", max_bytes: 2048 },
    });
    await client.callTool({
      name: "recover",
      arguments: { cursor: data(result).next_cursor, max_bytes: 2048 },
    });
    const bad = await client.callTool({ name: "recover", arguments: {} });
    expect(bad.isError).toBe(true);
    const invalid = await client.callTool({
      name: "pack",
      arguments: { task: "local", page_tokens: 1 },
    });
    expect(invalid.isError).toBe(true);
    const calls = readToolCalls(project, "run-212");
    expect(calls.map((call) => call.tool)).toEqual([
      "pack",
      "recover",
      "recover",
      "recover",
      "pack",
    ]);
    expect(calls.at(-1)?.error).toBe(true);
    expect(
      calls.every(
        (call) =>
          Number.isInteger(call.tokens_returned) &&
          call.tokens_returned > 0 &&
          call.latency_ms >= 0,
      ),
    ).toBe(true);
    expect(JSON.stringify(calls)).not.toContain("local content");
    expect(readToolCalls(project, "other")).toEqual([]);
  } finally {
    await client.close();
    await api.close();
  }
});

it("pages full items at item boundaries and exposes oversized unpinned items by handle", () => {
  const candidates = Array.from({ length: 20 }, (_, i) =>
    put(Buffer.from(`entry ${i} ` + '"\\'.repeat(100)), `item-${i}`),
  );
  candidates.push(put(Buffer.from("large ".repeat(4000)), "large"));
  const pack = packContext(store, {
    task: "entries",
    candidates,
    budget: 100000,
  });
  const id = data(savePack(store, pack, { ...pack }, 1024)).pack_id;
  const items: { id: string; text?: string; mode: string; handle?: string }[] =
    [];
  let cursor: string | null = `${id}:0`;
  while (cursor) {
    const result = packPage(store, cursor, 1024);
    expect(
      approximateTokenCounter.count(JSON.stringify(result)),
    ).toBeLessThanOrEqual(1024);
    const page = data(result);
    items.push(...page.items);
    cursor = page.next_cursor;
  }
  expect(items.map((item) => item.id)).toEqual(
    pack.items.map((item) => item.id),
  );
  for (const item of items.slice(0, -1))
    expect(item.text).toBe(store.getOriginal(item.id).bytes.toString());
  expect(items.at(-1)).toMatchObject({
    id: "large",
    mode: "omitted",
    handle: expect.stringMatching(/^sha256:/),
  });
});

it("archives snapshots only for packs requiring continuation", () => {
  const record = put(Buffer.from("a compact log"));
  const pack = packContext(store, {
    task: "compact",
    candidates: [record],
    budget: 1000,
  });
  const archive = vi.spyOn(store, "archiveRaw");
  const single = data(savePack(store, pack, { ...pack }, 4000));
  expect(single.next_cursor).toBeNull();
  expect(archive).not.toHaveBeenCalled();
  const hugeMetadata = data(
    savePack(store, pack, { ...pack, task: "x".repeat(10000) }, 1024),
  );
  expect(hugeMetadata).toMatchObject({
    next_cursor: null,
    metadata_omitted: true,
  });
  expect(hugeMetadata).not.toHaveProperty("details_handle");
  expect(archive).not.toHaveBeenCalled();
  const candidates = Array.from({ length: 30 }, (_, i) =>
    put(Buffer.from("entry ".repeat(100)), `more-${i}`),
  );
  const many = packContext(store, {
    task: "entry",
    candidates,
    budget: 100000,
  });
  const first = data(savePack(store, many, { ...many }, 1024));
  expect(first.next_cursor).toBeTruthy();
  expect(archive).toHaveBeenCalledTimes(1);
  expect(
    data(packPage(store, first.next_cursor, 1024)).page_offset,
  ).toBeGreaterThan(0);
});

it("ignores recover extra keys and preserves runtime hints even when telemetry cannot be written", async () => {
  put(Buffer.from("hello 漢🙂\r\n"));
  const api = createServer(project);
  const client = new Client({ name: "test", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await api.server.connect(right);
  await client.connect(left);
  // Deterministic write failure, independent of permissions or operating system.
  mkdirSync(join(project, ".agenthead/telemetry.jsonl"));
  try {
    const good = await client.callTool({
      name: "recover",
      arguments: { id: "log", extra: "ignored" },
    });
    expect(good.isError).not.toBe(true);
    expect(data(good).text).toBe("hello 漢🙂\r\n");
    const hint =
      "Snapshot unavailable. " +
      "Diagnostic context. ".repeat(20) +
      "Restart without cursor to recover the new snapshot.";
    const recover = vi.spyOn(api.store, "recover").mockImplementation(() => {
      throw new Error(hint);
    });
    const bad = await client.callTool({
      name: "recover",
      arguments: { id: "log" },
    });
    expect(bad).toMatchObject({
      isError: true,
      content: [{ type: "text", text: hint }],
    });
    recover.mockRestore();
  } finally {
    await client.close();
    await api.close();
  }
});

it("keeps full pins despite optional metadata exceeding the page", () => {
  const record = store.put({
    id: "pinned",
    kind: "error",
    content: "Error: boom\n" + "failure details ".repeat(90),
    source: { type: "command", command: "check", exit_code: 1 },
    provenance: "executed",
    produced_by: "test",
    task_id: "test",
  });
  const pack = packContext(store, {
    task: "fix error",
    candidates: [record],
    budget: 1,
  });
  const result = savePack(
    store,
    pack,
    { ...pack, task: "large optional metadata ".repeat(200) },
    1024,
  );
  const page = data(result);
  expect(
    approximateTokenCounter.count(JSON.stringify(result)),
  ).toBeLessThanOrEqual(1024);
  expect(page).toMatchObject({
    status: "budget_overflow",
    next_cursor: null,
    items: [{ id: "pinned", mode: "full", text: record.content }],
  });
});

it("preserves non-ASCII CRLF in line-selected byte intervals", () => {
  put(Buffer.from("first 漢\r\nsecond 🙂\r\nthird ü\r\n"));
  const result = data(
    recoverPage(store, {
      id: "log",
      start_line: 2,
      end_line: 3,
      max_bytes: 2048,
    }),
  );
  expect(result.text).toBe("second 🙂\r\nthird ü\r\n");
  expect(decoded(result)).toEqual(
    store.getOriginal("log").bytes.subarray(result.start, result.end),
  );
});

it.each([1, 30])(
  "filters pack metadata before returning or archiving %i items",
  (count) => {
    const candidates = Array.from({ length: count }, (_, i) =>
      put(Buffer.from("entry ".repeat(100)), `entry-${i}`),
    );
    const pack = packContext(store, {
      task: "entry",
      candidates,
      budget: 100000,
    });
    const result = savePack(
      store,
      pack,
      { ...pack, task: "password=veryPrivateValue" },
      1024,
    );
    expect(JSON.stringify(result)).not.toContain("veryPrivateValue");
    const first = data(result);
    if (count > 1) {
      expect(first.next_cursor).toBeTruthy();
      const next = packPage(store, first.next_cursor, 1024);
      expect(JSON.stringify(next)).not.toContain("veryPrivateValue");
    } else expect(first.next_cursor).toBeNull();
  },
);
