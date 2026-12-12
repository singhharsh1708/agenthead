import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import {
  approximateTokenCounter,
  type EvidenceStore,
  type ContextPack,
  type PackItem,
  type RecoveryHandle,
} from "@agenthead/core";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { untrusted } from "./envelope.js";

const hash = (bytes: string | Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
export const reply = (label: string, data: unknown): CallToolResult => ({
  content: [{ type: "text", text: untrusted(label, data) }],
});
export const replyTokens = (result: CallToolResult) =>
  approximateTokenCounter.count(JSON.stringify(result));
const byteSize = (result: CallToolResult) =>
  Buffer.byteLength(JSON.stringify(result));

function snapshot<T>(store: EvidenceStore, id: string): T {
  const bytes = store.readRaw(id);
  if (hash(bytes) !== id)
    throw new Error("Stale snapshot; restart without cursor");
  return JSON.parse(bytes.toString("utf8")) as T;
}

interface PackSnapshot {
  header: Record<string, unknown>;
  items: PackItem[];
  pins: string[];
  locations: {
    id: string;
    mode: "omitted";
    handle: RecoveryHandle;
    tokens: 0;
  }[];
}

export function savePack(
  store: EvidenceStore,
  result: ContextPack,
  body: Record<string, unknown>,
  cap: number,
): CallToolResult {
  const header = { ...body };
  delete header.items;
  delete header.omitted;
  const locations = result.items.map((item) => ({
    id: item.id,
    mode: "omitted" as const,
    handle: store.getOriginal(item.id).handle,
    tokens: 0 as const,
  }));
  const pins = new Set(
    result.positions
      .filter((entry) => entry.role === "pinned")
      .map((entry) => entry.id),
  );
  const status = result.pinnedOverflow > 0 ? "budget_overflow" : "ok";
  const pinnedItems = result.items.filter((item) => pins.has(item.id));
  const pinOverflow =
    pins.size > 0 &&
    replyTokens(
      reply("pack", {
        status,
        metadata_omitted: true,
        item_count: result.items.length,
        total_tokens: result.usedTokens,
        omitted_count: result.omitted.length,
        pack_id: "f".repeat(64),
        page_offset: 0,
        items: pinnedItems,
        omitted_ids: [],
        next_cursor:
          pinnedItems.length < result.items.length
            ? "f".repeat(64) + `:${pinnedItems.length}`
            : null,
      }),
    ) > cap;
  const data: PackSnapshot = {
    header: {
      ...header,
      status: pinOverflow ? "pin_overflow" : status,
      item_count: result.items.length,
      total_tokens: result.usedTokens,
      omitted_count: result.omitted.length,
    },
    pins: pinOverflow ? [] : [...pins],
    items: pinOverflow ? locations : result.items,
    locations,
  };
  // Apply the store policy even when no snapshot will be written. Task and
  // optional metadata can contain secrets independently of the evidence items.
  const bytes = Buffer.from(
    JSON.stringify(
      data,
      (_key, value: unknown) =>
        typeof value === "string" ? store.redact(value) : value,
      2,
    ),
  );
  const accepted = JSON.parse(bytes.toString("utf8")) as PackSnapshot;
  const id = hash(bytes);
  return renderPackPage(accepted, id, 0, cap, () => {
    if (store.archiveRaw(bytes) !== id)
      throw new Error(
        "Unstable snapshot under secret filtering; restart the pack",
      );
  });
}

export function packPage(
  store: EvidenceStore,
  cursor: string,
  cap: number,
): CallToolResult {
  const match = /^([a-f0-9]{64}):(0|[1-9]\d*)$/.exec(cursor);
  if (!match)
    throw new Error("Invalid pack cursor; use the returned next_cursor");
  const id = match[1]!;
  const offset = Number(match[2]);
  const data = snapshot<PackSnapshot>(store, id);
  if (
    !Array.isArray(data.items) ||
    !Array.isArray(data.locations) ||
    !Number.isSafeInteger(offset) ||
    offset > data.items.length ||
    (offset === data.items.length && offset !== 0)
  )
    throw new Error("Invalid pack offset; restart without cursor");
  return renderPackPage(data, id, offset, cap);
}

function renderPackPage(
  data: PackSnapshot,
  id: string,
  offset: number,
  cap: number,
  archive?: () => void,
): CallToolResult {
  // Large metadata is available once by handle, rather than repeated on every page.
  let header = data.header;
  const page: PackItem[] = [];
  const build = (next: number) => {
    const { task, recite, ...first } = header;
    const positions = Array.isArray(first.positions)
      ? first.positions.slice(offset, next)
      : undefined;
    return reply("pack", {
      ...first,
      ...(first.details_handle && archive && next === data.items.length
        ? { details_handle: undefined, metadata_omitted: true }
        : {}),
      ...(positions ? { positions } : {}),
      pack_id: id,
      page_offset: offset,
      items: page,
      omitted_ids: page
        .filter((item) => item.mode === "omitted")
        .map((item) => item.id),
      next_cursor: next < data.items.length ? `${id}:${next}` : null,
      ...(task !== undefined ? { task } : {}),
      ...(recite !== undefined ? { recite } : {}),
    });
  };
  if (replyTokens(build(offset)) > cap - 350) {
    header = {
      status: data.header.status,
      item_count: data.items.length,
      total_tokens: data.header.total_tokens,
      omitted_count: data.header.omitted_count,
      details_handle: `sha256:${id}:0:${Buffer.byteLength(JSON.stringify(data, null, 2))}`,
    };
  }
  // Optional metadata must not displace mandatory pins that fit the page.
  // This compact header is also the one used to decide pin_overflow above.
  const pinPage = data.items
    .slice(offset)
    .filter((item) => (data.pins ?? []).includes(item.id));
  if (pinPage.length) {
    page.push(...pinPage);
    if (replyTokens(build(offset + pinPage.length)) > cap) {
      header = {
        status: data.header.status,
        metadata_omitted: true,
        item_count: data.items.length,
        total_tokens: data.header.total_tokens,
        omitted_count: data.header.omitted_count,
      };
    }
    page.length = 0;
  }
  let next = offset;
  for (; next < data.items.length; next++) {
    page.push(data.items[next]!);
    if (replyTokens(build(next + 1)) <= cap) continue;
    page.pop();
    if (page.length) break;
    page.push(data.locations[next]!);
    if (replyTokens(build(next + 1)) > cap)
      throw new Error("Page metadata exceeds cap; increase page_tokens");
  }
  const result = build(next);
  if (replyTokens(result) > cap)
    throw new Error("Page metadata exceeds cap; increase page_tokens");
  if (next < data.items.length) archive?.();
  return result;
}

interface RecoveryPage {
  hash: string;
  start: number;
  end: number;
  total: number;
  offset: number;
}
const recoveryHandle = (page: RecoveryPage) =>
  `sha256:${page.hash}:${page.start}:${page.end}`;
const cursorText = (page: RecoveryPage) =>
  `${recoveryHandle(page)}:${page.offset}`;

/**
 * Text unless the bytes are not UTF-8 or contain NUL. Other control bytes
 * (ANSI colour codes, backspace, form feed in test logs) stay text: JSON
 * escapes them and they round-trip exactly.
 */
function textChunk(bytes: Buffer): boolean {
  return isUtf8(bytes) && !bytes.includes(0);
}
export interface RecoverInput {
  id?: string;
  handle?: string;
  start?: number;
  end?: number;
  max_bytes: number;
  cursor?: string;
  start_line?: number;
  end_line?: number;
  symbol?: string;
}

export function recoverPage(
  store: EvidenceStore,
  input: RecoverInput,
): CallToolResult {
  const { id, handle, cursor, max_bytes: cap } = input;
  if (id !== undefined && handle !== undefined)
    throw new Error(
      "Give id or handle, not both; example: recover({id: 'e1'})",
    );
  let state: RecoveryPage;
  let bytes: Buffer;
  if (cursor !== undefined) {
    const match =
      /^sha256:([a-f0-9]{64}):(0|[1-9]\d*):(0|[1-9]\d*):(0|[1-9]\d*)$/.exec(
        cursor,
      );
    if (!match)
      throw new Error("Invalid recover cursor; use the returned next_cursor");
    state = {
      hash: match[1]!,
      start: Number(match[2]),
      end: Number(match[3]),
      total: 0,
      offset: Number(match[4]),
    };
    store.recover(recoveryHandle(state), { log: false });
    bytes = store.readRaw(state.hash);
    state.total = bytes.length;
    if (
      !Number.isSafeInteger(state.offset) ||
      state.offset < state.start ||
      state.offset >= state.end
    )
      throw new Error("Invalid recover offset; restart without cursor");
    if (
      id ||
      handle ||
      input.start !== undefined ||
      input.end !== undefined ||
      input.start_line !== undefined ||
      input.end_line !== undefined ||
      input.symbol !== undefined
    ) {
      throw new Error(
        "With cursor, give only cursor and max_bytes; selectors belong to the first call",
      );
    }
  } else {
    if (!id && !handle)
      throw new Error("Give id or handle; example: recover({id: 'e1'})");
    const resolved = handle ?? store.getOriginal(id!).handle;
    const match = /^sha256:([a-f0-9]{64}):(\d+):(\d+)$/.exec(resolved);
    if (!match)
      throw new Error("Invalid handle; use an ingest or pack recovery handle");
    const hash = match[1]!;
    // Validate the requested handle, then resolve selectors over its immutable blob.
    store.recover(resolved);
    bytes = store.readRaw(hash);
    let start = input.start ?? Number(match[2]);
    let end = input.end ?? Number(match[3]);
    if (
      input.start_line !== undefined ||
      input.end_line !== undefined ||
      input.symbol !== undefined
    ) {
      if (input.start !== undefined || input.end !== undefined)
        throw new Error("Use byte offsets or a line/symbol view, not both");
      if (!isUtf8(bytes))
        throw new Error(
          "Line and symbol views require UTF-8; use byte offsets",
        );
      const lines = bytes.toString("utf8").split("\n");
      const found =
        input.symbol === undefined
          ? undefined
          : lines.findIndex((line) => line.includes(input.symbol!));
      if (found === -1)
        throw new Error("Symbol not found; use start_line or byte offsets");
      const first = input.start_line ?? (found === undefined ? 1 : found + 1);
      const last = input.end_line ?? first + 99;
      if (last < first || first > lines.length)
        throw new Error("Invalid line range; use one-based lines");
      start = Buffer.byteLength(
        lines
          .slice(0, first - 1)
          .map((line) => line + "\n")
          .join(""),
      );
      end = Math.min(
        bytes.length,
        Buffer.byteLength(
          lines
            .slice(0, last)
            .map((line) => line + "\n")
            .join(""),
        ),
      );
    }
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < Number(match[2]) ||
      end > Number(match[3]) ||
      end < start
    )
      throw new Error(
        "Invalid byte interval; use 0 <= start <= end within the handle",
      );
    state = { hash, start, end, total: bytes.length, offset: start };
  }
  const validInterval = isUtf8(bytes.subarray(state.offset, state.end));
  const boundary = (end: number) => {
    if (validInterval && end < state.end) {
      // A valid interval needs at most three bytes of look-back at a cut.
      while (end > state.offset && (bytes[end]! & 0xc0) === 0x80) end--;
    }
    return end;
  };
  const build = (cut: number) => {
    const end = boundary(cut);
    const chunk = bytes.subarray(state.offset, end);
    const next = { ...state, offset: end };
    return reply("recovered", {
      handle: recoveryHandle(state),
      start: state.offset,
      end,
      total_length: state.total,
      ...(textChunk(chunk)
        ? { encoding: "utf8", text: chunk.toString("utf8") }
        : { encoding: "base64", bytes: chunk.toString("base64") }),
      next_cursor: end < state.end ? cursorText(next) : null,
    });
  };
  let lo = state.offset;
  let hi = Math.min(state.end, lo + cap);
  // Test serialized bytes, including JSON escaping and the untrusted envelope.
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (byteSize(build(mid)) <= cap) lo = mid;
    else hi = mid - 1;
  }
  // Invalid UTF-8 intervals may switch representation at individual cuts.
  while (lo > state.offset && byteSize(build(lo)) > cap) lo--;
  lo = boundary(lo);
  if (lo === state.offset && lo < state.end)
    throw new Error("Envelope exceeds max_bytes; increase max_bytes");
  const result = build(lo);
  if (byteSize(result) > cap)
    throw new Error("Envelope exceeds max_bytes; increase max_bytes");
  return result;
}
