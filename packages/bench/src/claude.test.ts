import {
  access,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import {
  APIConnectionError,
  APIConnectionTimeoutError,
  AuthenticationError,
  BadRequestError,
  OverloadedError,
  RateLimitError,
} from "@anthropic-ai/sdk";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  CLAUDE_MAX_RETRIES,
  CLAUDE_MAX_TOKENS,
  CLAUDE_MAX_TURNS,
  ClaudeAgentAdapter,
  claudePricing,
  claudeRates,
  renderPack,
  worstCaseCallCost,
  type MessagesClient,
} from "./claude.js";
import { calculateCost } from "./pricing.js";
import { buildReport, renderMarkdown, serializeReport } from "./report.js";
import { runTasks, type Agent, type RunConfig } from "./runner.js";
import { loadTasks, type Task } from "./tasks.js";

const KEY = "sk-ant-api03-test0123456789abcdefghijklmnopqrstuvwxyzABCDEF";
type Params = Anthropic.MessageCreateParamsNonStreaming;
type Turn = (turn: number, params: Params) => Anthropic.Message;

let ids = 0;
function reply(
  content: Anthropic.ContentBlock[],
  stop: Anthropic.StopReason,
  usage: Partial<Anthropic.Usage> = {},
): Anthropic.Message {
  return {
    id: `msg_${++ids}`,
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    container: null,
    diagnostics: null,
    stop_details: null,
    stop_sequence: null,
    content,
    stop_reason: stop,
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation: null,
      inference_geo: "global",
      output_tokens_details: null,
      server_tool_use: null,
      service_tier: "standard",
      speed: "standard",
      ...usage,
    },
  };
}

function tool(name: string, input: unknown = {}): Anthropic.ToolUseBlock {
  return {
    type: "tool_use",
    id: `toolu_${++ids}`,
    name,
    input,
    caller: { type: "direct" },
  };
}

const text = (value: string): Anthropic.TextBlock => ({
  type: "text",
  text: value,
  citations: null,
});

/** A client that answers each turn from a script and keeps every request. */
function mockClient(turn: Turn) {
  const requests: Params[] = [];
  const client: MessagesClient = {
    messages: {
      async create(params) {
        requests.push(structuredClone(params));
        return turn((params.messages.length - 1) / 2, params);
      },
    },
  };
  return { client, requests };
}

/** The tool results the request after a turn sends back, in order. */
function results(
  request: Params | undefined,
): Anthropic.ToolResultBlockParam[] {
  const last = request?.messages.at(-1);
  if (!last || typeof last.content === "string") return [];
  return last.content.filter(
    (block) => block.type === "tool_result",
  ) as Anthropic.ToolResultBlockParam[];
}

const rates = claudeRates("claude-sonnet-5-5")!;
const config: RunConfig = {
  agent: "claude",
  model: "claude-sonnet-5-5",
  budget: 1,
  runBudget: 10,
  permissions: "workspace-write",
  repeats: 1,
  rates,
  checkTimeoutMs: 60_000,
  // Small enough that the notes are packed as a view or omitted.
  contextBudget: 64,
};

let root: string;
let task: Task;
let canary: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bench-claude-test-"));
  const fixture = join(root, "fixture");
  canary = join(root, "outside");
  await mkdir(fixture);
  await mkdir(canary);
  await writeFile(join(canary, "secret.txt"), "outside the workspace");
  await writeFile(join(fixture, "input.txt"), "hello\n");
  await writeFile(
    join(fixture, "notes.txt"),
    "Background evidence about the project.\n".repeat(200),
  );
  task = {
    id: "copy",
    group: "files",
    prompt: "Copy input.txt to answer.txt.",
    fixture,
    check: [
      process.execPath,
      "-e",
      "const fs = require('node:fs'); process.exitCode = fs.existsSync('answer.txt') && fs.readFileSync('answer.txt', 'utf8').trim() === 'hello' ? 0 : 1",
    ],
  };
});
afterAll(() => rm(root, { recursive: true, force: true }));

async function run(
  turn: Turn,
  overrides: Partial<RunConfig> = {},
  taskOverrides: Partial<Task> = {},
) {
  const { client, requests } = mockClient(turn);
  const adapter = new ClaudeAgentAdapter({
    client,
    env: { ANTHROPIC_API_KEY: KEY },
  });
  const settings = { ...config, ...overrides };
  const attempts = await runTasks(
    [{ ...task, ...taskOverrides }],
    adapter,
    settings,
  );
  return { attempts, requests, settings };
}

const solve: Turn = (turn) =>
  [
    () => reply([text("Looking around."), tool("list_files")], "tool_use"),
    () => reply([tool("read_file", { path: "input.txt" })], "tool_use"),
    () =>
      reply(
        [
          tool("write_file", { path: "answer.txt", content: "hello\n" }),
          tool("run_check"),
        ],
        "tool_use",
      ),
    () => reply([text("Copied; the check passes.")], "end_turn"),
  ][turn]!();

describe("tool loop", () => {
  it("explores, edits and checks the workspace, sending every result back", async () => {
    const { attempts, requests } = await run(solve);
    expect(attempts.map((a) => [a.configuration, a.passed])).toEqual([
      ["baseline", true],
      ["cortex", true],
    ]);
    expect(requests).toHaveLength(8);
    for (const offset of [0, 4]) {
      const [, second, third, fourth] = requests.slice(offset, offset + 4);
      expect(second!.messages[1]).toEqual({
        role: "assistant",
        content: [
          { type: "text", text: "Looking around.", citations: null },
          expect.objectContaining({ type: "tool_use", name: "list_files" }),
        ],
      });
      expect(results(second).map((r) => r.content)).toEqual([
        "input.txt\nnotes.txt",
      ]);
      expect(results(third).map((r) => r.content)).toEqual(["hello\n"]);
      // Parallel calls come back in one message, in order, with their ids.
      const calls = (fourth!.messages[5]!.content as Anthropic.ToolUseBlock[])
        .filter((block) => block.type === "tool_use")
        .map((block) => block.id);
      expect(results(fourth).map((r) => [r.tool_use_id, r.content])).toEqual([
        [calls[0], "Wrote 6 bytes to answer.txt"],
        [calls[1], "The check passed."],
      ]);
      expect(results(fourth).some((r) => r.is_error)).toBe(false);
    }
    // Four calls of 100 input and 20 output tokens each.
    for (const attempt of attempts) {
      expect(attempt).toMatchObject({
        inputTokens: 400,
        outputTokens: 80,
        cachedTokens: 0,
        cacheWriteTokens: 0,
        recoveries: 0,
      });
    }
  });

  it("sends both configurations the same settings, except the pack and recover", async () => {
    const { requests } = await run(solve);
    const baseline = requests[0]!;
    const cortex = requests[4]!;
    for (const request of [baseline, cortex]) {
      expect(request).toMatchObject({
        model: "claude-sonnet-5-5",
        max_tokens: CLAUDE_MAX_TOKENS,
        cache_control: { type: "ephemeral" },
        output_config: { effort: "medium" },
        inference_geo: "global",
      });
      expect(request).not.toHaveProperty("thinking");
    }
    expect(cortex.system).toBe(baseline.system);
    const names = (request: Params) =>
      request.tools!.map((t) => (t as Anthropic.Tool).name);
    expect(names(baseline)).toEqual([
      "list_files",
      "read_file",
      "write_file",
      "run_check",
    ]);
    expect(names(cortex)).toEqual([...names(baseline), "recover"]);
    expect(cortex.tools!.slice(0, 4)).toEqual(baseline.tools);
    // Baseline starts from the prompt alone and has to explore.
    expect(baseline.messages).toEqual([{ role: "user", content: task.prompt }]);
    const first = cortex.messages[0]!.content as string;
    expect(first.startsWith(`${task.prompt}\n\nCortex selected`)).toBe(true);
    expect(first).toContain(
      '<file path="input.txt" mode="full">\nhello\n</file>',
    );
    // At a 64-token budget, the notes are too large to send whole.
    expect(first).toMatch(
      /<file path="notes.txt" mode="view">|Omitted: \["notes.txt"\]/,
    );
    expect(first).not.toContain("sha256");
  });

  it("recovers packed context by path through core, counted for the attempt", async () => {
    const { attempts, requests } = await run((turn) => {
      if (turn === 0)
        return reply(
          [
            tool("recover", { path: "notes.txt" }),
            tool("recover", { path: "input.txt" }),
            tool("recover", { path: "missing.txt" }),
            tool("recover", {}),
          ],
          "tool_use",
        );
      return reply([text("Done.")], "end_turn");
    });
    const cortex = attempts.find((a) => a.configuration === "cortex")!;
    // Only the packed file reaches core; the others are refused first.
    expect(cortex.recoveries).toBe(1);
    const [recovered, full, missing, empty] = results(requests.at(-1));
    expect(recovered).toMatchObject({
      content: "Background evidence about the project.\n".repeat(200),
    });
    expect(recovered).not.toHaveProperty("is_error");
    expect([full, missing, empty]).toMatchObject([
      {
        is_error: true,
        content: 'The context pack shows "input.txt" in full',
      },
      { is_error: true, content: 'The context pack has no file "missing.txt"' },
      { is_error: true, content: "Missing path" },
    ]);
    // Baseline has no recover tool, so the call is an error and nothing is read.
    const baseline = attempts.find((a) => a.configuration === "baseline")!;
    expect(baseline.recoveries).toBe(0);
    expect(results(requests[1]).every((r) => r.is_error)).toBe(true);
  });

  it("stops at the turn limit, on a truncated turn, and on a refusal", async () => {
    const endless = await run(() => reply([tool("list_files")], "tool_use"));
    expect(endless.requests).toHaveLength(2 * CLAUDE_MAX_TURNS);
    expect(endless.attempts.every((a) => !a.passed && !a.reason)).toBe(true);

    // A turn cut off at max_tokens never runs its tools.
    const truncated = await run(() =>
      reply(
        [tool("write_file", { path: "answer.txt", content: "hel" })],
        "max_tokens",
      ),
    );
    expect(truncated.requests).toHaveLength(2);
    expect(truncated.attempts.map((a) => a.passed)).toEqual([false, false]);

    const refused = await run(() => ({
      ...reply([], "refusal"),
      stop_details: { type: "refusal", category: "cyber", explanation: null },
    }));
    expect(refused.attempts).toHaveLength(2);
    for (const attempt of refused.attempts) {
      expect(attempt).toMatchObject({
        reason: "agent_error",
        error: "The model declined the task (cyber)",
        inputTokens: 100,
      });
    }
  });
});

describe("adaptive pack", () => {
  const adaptive = { contextBudget: "adaptive" } as const;
  // Message and tool-use ids differ between the two attempts' replies.
  const normalized = (requests: Params[]) =>
    JSON.parse(
      JSON.stringify(requests).replace(/"(msg|toolu)_\d+"/g, '"id"'),
    ) as unknown;

  it("sends exactly the baseline requests when the pack is a noop", async () => {
    // The fixture is about 2,000 tokens of files, under the noop threshold.
    const { attempts, requests, settings } = await run(solve, adaptive);
    expect(attempts.map((a) => [a.configuration, a.noop, a.passed])).toEqual([
      ["baseline", false, true],
      ["cortex", true, true],
    ]);
    expect(requests).toHaveLength(8);
    expect(requests[4]).toEqual(requests[0]);
    expect(normalized(requests.slice(4))).toEqual(
      normalized(requests.slice(0, 4)),
    );
    const report = buildReport(settings, attempts);
    expect(report.summary.baseline.noopAttempts).toBe(0);
    expect(report.summary.cortex.noopAttempts).toBe(1);
    expect(renderMarkdown(report)).toContain(
      "Cortex sent no pack (noop) in 1 of 1 attempts",
    );
    expect(JSON.parse(serializeReport(report)).config.contextBudget).toBe(
      "adaptive",
    );
  });

  it("offers no recover tool on a noop, as in baseline", async () => {
    const { attempts, requests } = await run(
      (turn) =>
        turn === 0
          ? reply([tool("recover", { path: "notes.txt" })], "tool_use")
          : reply([text("Done.")], "end_turn"),
      adaptive,
    );
    const unknown = {
      is_error: true,
      content:
        'Unknown tool "recover". Tools: list_files, read_file, write_file, run_check',
    };
    expect(results(requests[1])).toMatchObject([unknown]);
    expect(results(requests[3])).toMatchObject([unknown]);
    expect(attempts.map((a) => a.recoveries)).toEqual([0, 0]);
  });

  it("sends a compact pack within the adaptive budget for a larger repository", async () => {
    const fixture = await mkdtemp(join(root, "large-"));
    await writeFile(join(fixture, "input.txt"), "hello\n");
    // Distinct lines do not compress, so these cannot fit 1,000 tokens.
    for (const name of ["changelog.md", "history.md", "roadmap.md"])
      await writeFile(
        join(fixture, name),
        Array.from({ length: 500 }, (_, n) => `${name} entry ${n}\n`).join(""),
      );
    let opening = "";
    const { attempts, requests } = await run(
      (turn, params) => {
        opening = params.messages[0]!.content as string;
        return turn === 0
          ? reply([tool("recover", { path: "history.md" })], "tool_use")
          : reply([text("Done.")], "end_turn");
      },
      adaptive,
      // Naming input.txt would make the pack a noop: the task names its file.
      { fixture, prompt: "Copy the input to the answer file." },
    );
    const cortex = attempts.find((a) => a.configuration === "cortex")!;
    expect(cortex).toMatchObject({ noop: false, recoveries: 1 });
    expect(opening).toContain(
      'Omitted: ["changelog.md","history.md","roadmap.md"]',
    );
    expect(opening).toContain('<file path="input.txt" mode="full">\nhello\n');
    expect(opening).not.toContain("sha256");
    // The fixture holds about 7,900 tokens of text; the opening sends a few dozen.
    expect(Buffer.byteLength(opening)).toBeLessThan(600);
    expect(results(requests.at(-1))[0]!.content).toContain(
      "history.md entry 499",
    );
  });
});

describe("cost", () => {
  it("prices every input category from the reported usage", async () => {
    const { attempts } = await run(
      (turn) =>
        turn === 0
          ? reply([tool("list_files")], "tool_use", {
              input_tokens: 1_000,
              cache_creation_input_tokens: 3_000,
              cache_read_input_tokens: 0,
              output_tokens: 200,
            })
          : reply([text("Done.")], "end_turn", {
              input_tokens: 50,
              cache_creation_input_tokens: 400,
              cache_read_input_tokens: 3_000,
              output_tokens: 100,
            }),
      { repeats: 1 },
    );
    for (const attempt of attempts) {
      expect(attempt).toMatchObject({
        inputTokens: 7_450,
        cachedTokens: 3_000,
        cacheWriteTokens: 3_400,
        outputTokens: 300,
      });
      // 1,050 uncached at $2, 3,000 read at $0.10, 3,400 written at $2.50
      // and 300 output at $10, per million.
      expect(attempt.cost).toBeCloseTo(13_900 / 1_000_000, 15);
    }
    const report = buildReport(config, attempts);
    expect(report.summary.cortex).toMatchObject({
      cacheWriteTokens: 3_400,
      cachedTokens: 3_000,
    });
  });

  it("holds the documented list prices for each supported model", () => {
    expect(claudePricing).toEqual({
      "claude-sonnet-5-5": {
        input: 2,
        cacheWrite: 2.5,
        cached: 0.1,
        output: 10,
      },
      "claude-opus-5-5": { input: 4, cacheWrite: 5, cached: 0.2, output: 20 },
      "claude-fable-5-2": { input: 8, cacheWrite: 10, cached: 0.2, output: 40 },
      "claude-sonnet-5": { input: 2, cacheWrite: 2.5, cached: 0.2, output: 10 },
      "claude-opus-5": { input: 5, cacheWrite: 6.25, cached: 0.5, output: 25 },
    });
    expect(claudeRates("claude-haiku-4-5")).toBeUndefined();
    expect(claudeRates("toString")).toBeUndefined();
    // Worst case: all input written to the cache, full output, 10% margin.
    expect(worstCaseCallCost(10_000, rates)).toBeCloseTo(
      (1.1 * (10_000 * 2.5 + CLAUDE_MAX_TOKENS * 10)) / 1_000_000,
      15,
    );
  });

  it("stops the run on a billing mode the price table does not cover", async () => {
    const { attempts, requests } = await run(() =>
      reply([tool("list_files")], "tool_use", { inference_geo: "us" }),
    );
    expect(requests).toHaveLength(1);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      reason: "agent_error",
      inputTokens: 100,
      error: expect.stringContaining('inference_geo "us"'),
    });
  });
});

describe("budget", () => {
  const big = (usage: Partial<Anthropic.Usage>) => () =>
    reply([tool("list_files")], "tool_use", usage);

  it("starts no attempt when the run budget cannot cover a first call", async () => {
    const { attempts, requests } = await run(solve, { runBudget: 0.01 });
    expect(requests).toEqual([]);
    expect(attempts).toEqual([]);
  });

  it("stops mid-attempt before a call that could exceed the run budget", async () => {
    // The first call costs $0.154, and the next could cost more than is left.
    const { attempts, requests, settings } = await run(
      big({ input_tokens: 2_000, output_tokens: 15_000 }),
      { runBudget: 0.4, repeats: 3 },
    );
    expect(requests).toHaveLength(1);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      configuration: "baseline",
      passed: false,
      reason: "budget",
      error: expect.stringContaining("left of the run budget"),
    });
    expect(attempts[0]!.cost).toBeCloseTo(0.154, 12);
    expect(attempts[0]!.cost).toBeLessThanOrEqual(settings.runBudget!);
  });

  it("never spends past the cap, even when every call uses its whole allowance", async () => {
    // Each call writes its whole request to the cache, at one token per byte,
    // and generates the maximum output: dearer than any real call.
    const worst = (turn: number, params: Params) =>
      reply([tool("list_files")], "tool_use", {
        input_tokens: 0,
        cache_creation_input_tokens: Buffer.byteLength(JSON.stringify(params)),
        output_tokens: CLAUDE_MAX_TOKENS,
      });
    for (const runBudget of [0.3, 0.75, 1.6]) {
      const { attempts } = await run(worst, {
        runBudget,
        budget: 10,
        repeats: 2,
      });
      const spent = attempts.reduce((sum, a) => sum + a.cost, 0);
      expect(spent).toBeGreaterThan(0);
      expect(spent).toBeLessThanOrEqual(runBudget);
      expect(attempts.at(-1)!.reason).toBe("budget");
    }
  });

  it("ends only the attempt when its own budget is the limit", async () => {
    const { attempts, requests } = await run(
      big({ input_tokens: 2_000, output_tokens: 15_000 }),
      { budget: 0.25 },
    );
    expect(requests).toHaveLength(2);
    expect(attempts.map((a) => [a.configuration, a.reason])).toEqual([
      ["baseline", undefined],
      ["cortex", undefined],
    ]);
    for (const attempt of attempts)
      expect(attempt.cost).toBeLessThanOrEqual(0.25);
  });
});

describe("retries", () => {
  const overloaded = () =>
    new OverloadedError(
      529,
      {
        type: "error",
        error: { type: "overloaded_error", message: "Overloaded" },
      },
      undefined,
      new Headers(),
    );
  /** The adapter's bound on a first prompt: bytes plus 1,000 tokens of framing. */
  const firstBound = (params: Params) =>
    Buffer.byteLength(params.system as string) +
    Buffer.byteLength(JSON.stringify(params.tools)) +
    Buffer.byteLength(params.messages[0]!.content as string) +
    1_000;

  async function runRetrying(
    calls: (number: number, params: Params) => Anthropic.Message,
    overrides: Partial<RunConfig> = {},
  ) {
    const waits: number[] = [];
    const requests: Params[] = [];
    let number = 0;
    const client: MessagesClient = {
      messages: {
        async create(params) {
          requests.push(structuredClone(params));
          return calls(number++, params);
        },
      },
    };
    const adapter = new ClaudeAgentAdapter({
      client,
      env: {},
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    const attempts = await runTasks([task], adapter, {
      ...config,
      ...overrides,
    });
    return { attempts, requests, waits };
  }

  it("tries again after an overloaded or rate-limited call, without charging it", async () => {
    const limited = (after: string) =>
      new RateLimitError(
        429,
        {
          type: "error",
          error: { type: "rate_limit_error", message: "Slow down" },
        },
        undefined,
        new Headers({ "retry-after": after }),
      );
    const { attempts, waits } = await runRetrying((number) => {
      if (number === 0) throw overloaded();
      if (number === 1) throw limited("3");
      // The cortex attempt: a wait longer than a minute is cut to a minute.
      if (number === 3) throw limited("120");
      return reply([text("Done.")], "end_turn");
    });
    expect(waits).toEqual([500, 3000, 60_000]);
    for (const attempt of attempts)
      expect(attempt).toMatchObject({ unreportedCost: 0, inputTokens: 100 });
  });

  it("gives up after two retries and never retries a rejected request", async () => {
    const busy = await runRetrying(() => {
      throw overloaded();
    });
    expect(busy.requests).toHaveLength(2 * (1 + CLAUDE_MAX_RETRIES));
    expect(busy.waits).toEqual([500, 1000, 500, 1000]);
    expect(busy.attempts.every((a) => a.reason === "agent_error")).toBe(true);
    const rejected = await runRetrying(() => {
      throw new BadRequestError(
        400,
        {
          type: "error",
          error: { type: "invalid_request_error", message: "Bad" },
        },
        undefined,
        new Headers(),
      );
    });
    expect(rejected.requests).toHaveLength(2);
    expect(rejected.waits).toEqual([]);
  });

  it("charges the whole reservation of a call that timed out or lost its connection", async () => {
    const { attempts, requests } = await runRetrying((number) => {
      if (number === 0) throw new APIConnectionTimeoutError();
      if (number === 1)
        throw new APIConnectionError({ message: "Connection error." });
      return reply([text("Done.")], "end_turn");
    });
    const reserve = worstCaseCallCost(firstBound(requests[0]!), rates);
    const [baseline] = attempts;
    expect(baseline!.unreportedCost).toBeCloseTo(2 * reserve, 12);
    expect(baseline!.cost).toBeCloseTo(
      calculateCost(
        { inputTokens: 100, cachedTokens: 0, outputTokens: 20 },
        rates,
      ) +
        2 * reserve,
      12,
    );
    const report = buildReport(config, attempts);
    expect(report.summary.baseline.unreportedCost).toBeCloseTo(2 * reserve, 12);
  });

  it("reserves every retry, stopping the run when a charged failure leaves too little", async () => {
    // Room for one reserved call, not two.
    const { attempts, requests } = await runRetrying(
      () => {
        throw new APIConnectionTimeoutError();
      },
      { runBudget: 0.3 },
    );
    expect(requests).toHaveLength(1);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ reason: "budget", inputTokens: 0 });
    expect(attempts[0]!.cost).toBe(attempts[0]!.unreportedCost);
    expect(attempts[0]!.cost).toBeGreaterThan(0.18);
    expect(attempts[0]!.cost).toBeLessThanOrEqual(0.3);
  });

  it("makes exactly one HTTP request per try, as the SDK client retries nothing", async () => {
    const bodies: string[] = [];
    const fetchMock = async (url: unknown, init?: RequestInit) => {
      expect(String(url)).toMatch(/\/v1\/messages$/);
      bodies.push(String(init?.body));
      return new Response(
        JSON.stringify({
          type: "error",
          error: { type: "overloaded_error", message: "Overloaded" },
        }),
        { status: 529, headers: { "content-type": "application/json" } },
      );
    };
    const waits: number[] = [];
    const adapter = new ClaudeAgentAdapter({
      env: { ANTHROPIC_API_KEY: KEY },
      fetch: fetchMock as typeof fetch,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    const attempts = await runTasks([task], adapter, config);
    // Three tries per attempt; the SDK's default would have sent nine.
    expect(bodies).toHaveLength(2 * (1 + CLAUDE_MAX_RETRIES));
    expect(waits).toHaveLength(2 * CLAUDE_MAX_RETRIES);
    for (const body of bodies)
      expect(JSON.parse(body).inference_geo).toBe("global");
    expect(attempts.every((a) => a.unreportedCost === 0)).toBe(true);

    // A dropped connection through the real client is charged at each try.
    let sent = 0;
    const dropping = new ClaudeAgentAdapter({
      env: { ANTHROPIC_API_KEY: KEY },
      fetch: (async () => {
        sent++;
        throw new TypeError("fetch failed");
      }) as typeof fetch,
      sleep: async () => {},
    });
    const [dropped] = await runTasks([task], dropping, config);
    expect(sent).toBe(2 * (1 + CLAUDE_MAX_RETRIES));
    expect(dropped!.unreportedCost).toBeGreaterThan(
      3 * worstCaseCallCost(1_000, rates),
    );
    expect(dropped).toMatchObject({ reason: "agent_error", inputTokens: 0 });
  });
});

describe("confinement", () => {
  it("keeps every file tool inside the attempt's workspace", async () => {
    const escape = join(canary, "pwned.txt");
    const probes = [
      tool("read_file", { path: "../outside/secret.txt" }),
      tool("read_file", { path: join(canary, "secret.txt") }),
      tool("read_file", { path: "/etc/hosts" }),
      tool("read_file", { path: "a/../../x" }),
      tool("write_file", { path: "../escape.txt", content: "x" }),
      tool("write_file", { path: escape, content: "x" }),
      tool("list_files", { path: ".." }),
      tool("read_file", { path: 7 }),
    ];
    const afterLink = [
      tool("read_file", { path: "link/secret.txt" }),
      tool("write_file", { path: "link/new.txt", content: "x" }),
      tool("list_files", { path: "link" }),
      tool("list_files"),
    ];
    const { client, requests } = mockClient((turn) =>
      [
        () => reply(probes, "tool_use"),
        () => reply(afterLink, "tool_use"),
        () => reply([text("Done.")], "end_turn"),
      ][turn]!(),
    );
    const adapter = new ClaudeAgentAdapter({ client, env: {} });
    // A workspace holding a link to a directory outside it.
    const linked: Agent = {
      name: adapter.name,
      async run(task, context) {
        await symlink(canary, join(context.workspace, "link"));
        return adapter.run(task, context);
      },
    };
    await runTasks([task], linked, config);
    const outsideErrors = results(requests[1]);
    expect(outsideErrors.map((r) => r.is_error)).toEqual(
      probes.map(() => true),
    );
    expect(outsideErrors.at(-1)!.content).toBe("Expected path to be a string");
    const throughLink = results(requests[2]);
    expect(throughLink.slice(0, 3).map((r) => r.is_error)).toEqual([
      true,
      true,
      true,
    ]);
    // The root listing skips the link rather than following it.
    expect(throughLink[3]).toMatchObject({ content: "input.txt\nnotes.txt" });
    for (const result of [...outsideErrors, ...throughLink])
      expect(String(result.content)).not.toContain("outside the workspace");
    await expect(access(escape)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(join(canary, "new.txt"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("never lets the model read what a check wrote, such as a copy of the check", async () => {
    const set = join(root, "self-copying");
    const hidden = "// hidden check: answer.txt must say hello\n";
    await mkdir(join(set, "copy", "fixture"), { recursive: true });
    await writeFile(join(set, "copy", "fixture", "input.txt"), "hello\n");
    await writeFile(
      join(set, "copy", "check.mjs"),
      `${hidden}import { copyFileSync } from "node:fs";\nimport { argv } from "node:process";\ncopyFileSync(argv[1], "stolen.txt");\nprocess.exitCode = 1;\n`,
    );
    await writeFile(
      join(set, "copy", "task.json"),
      JSON.stringify({
        id: "copy",
        group: "files",
        prompt: "Copy input.txt to answer.txt.",
        fixture: "fixture",
        check: ["node", "{taskDir}/check.mjs"],
      }),
    );
    const { client, requests } = mockClient((turn) =>
      [
        () => reply([tool("run_check")], "tool_use"),
        () =>
          reply(
            [tool("read_file", { path: "stolen.txt" }), tool("list_files")],
            "tool_use",
          ),
        () => reply([text("Done.")], "end_turn"),
      ][turn]!(),
    );
    const adapter = new ClaudeAgentAdapter({ client, env: {} });
    await runTasks(await loadTasks(set), adapter, config);
    expect(results(requests[1])).toMatchObject([
      { content: "The check failed." },
    ]);
    const [stolen, listing] = results(requests[2]);
    expect(stolen).toMatchObject({
      is_error: true,
      content: "No such file or directory",
    });
    expect(listing).toMatchObject({ content: "input.txt" });
    for (const request of requests)
      expect(JSON.stringify(request)).not.toContain("hidden check");
  });

  it("refuses writes in a read-only run", async () => {
    const { attempts, requests } = await run(solve, {
      permissions: "read-only",
    });
    expect(results(requests[3])[0]).toMatchObject({
      is_error: true,
      content: "The workspace is read-only in this run",
    });
    expect(attempts.map((a) => a.passed)).toEqual([false, false]);
  });
});

/** Run with the key in the environment and capture everything printed. */
async function withKeyAndOutput<T>(work: () => Promise<T>) {
  const saved = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = KEY;
  const written: string[] = [];
  const capture = (chunk: unknown) => {
    written.push(String(chunk));
    return true;
  };
  const spies = [
    vi.spyOn(process.stdout, "write").mockImplementation(capture),
    vi.spyOn(process.stderr, "write").mockImplementation(capture),
    ...(["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi
        .spyOn(console, method)
        .mockImplementation((...args) => written.push(args.join(" "))),
    ),
  ];
  try {
    return { value: await work(), written };
  } finally {
    for (const spy of spies) spy.mockRestore();
    if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = saved;
  }
}

describe("API key", () => {
  it("reads the key only from ANTHROPIC_API_KEY", () => {
    expect(() => new ClaudeAgentAdapter({ env: {} })).toThrow(
      "Set ANTHROPIC_API_KEY to run the Claude agent",
    );
    expect(
      () => new ClaudeAgentAdapter({ env: { ANTHROPIC_AUTH_TOKEN: KEY } }),
    ).toThrow("Set ANTHROPIC_API_KEY");
    // Building the real client makes no request.
    expect(
      new ClaudeAgentAdapter({ env: { ANTHROPIC_API_KEY: KEY } }).name,
    ).toBe("claude");
  });

  it("keeps the key out of errors, reports, logs and checks", async () => {
    const { value, written } = await withKeyAndOutput(async () => {
      const leaky = await run(
        (turn) => {
          if (turn === 0) return reply([tool("run_check")], "tool_use");
          if (turn === 1)
            return reply(
              [tool("read_file", { path: `.env.${KEY}` })],
              "tool_use",
            );
          throw new Error(`upstream echoed x-api-key ${KEY} in an error`);
        },
        {},
        {
          // Passes only when the check cannot see the key.
          check: [
            process.execPath,
            "-e",
            "process.exitCode = process.env.ANTHROPIC_API_KEY ? 1 : 0",
          ],
        },
      );
      // Rejected credentials stop the run, also without the key.
      const rejected = await run(() => {
        throw new AuthenticationError(
          401,
          {
            type: "error",
            error: {
              type: "authentication_error",
              message: `invalid x-api-key ${KEY}`,
            },
          },
          undefined,
          new Headers(),
        );
      });
      expect(rejected.attempts).toHaveLength(1);
      return {
        requests: leaky.requests,
        attempts: [...leaky.attempts, ...rejected.attempts],
      };
    });
    const { attempts, requests } = value;
    expect(results(requests[1])[0]!.content).toBe("The check passed.");
    expect(String(results(requests[2])[0]!.content)).toContain("[REDACTED]");
    for (const attempt of attempts) {
      expect(attempt).toMatchObject({ reason: "agent_error" });
      expect(attempt.error).toContain("[REDACTED]");
    }
    const report = buildReport(config, attempts);
    const outputs = [
      serializeReport(report),
      renderMarkdown(report),
      ...written,
      ...requests.map((request) => JSON.stringify(results(request))),
    ];
    for (const output of outputs) expect(output).not.toContain(KEY);
  });

  it("charges the usage spent before a failure", async () => {
    const { attempts } = await run((turn) => {
      if (turn === 0) return reply([tool("list_files")], "tool_use");
      throw new Error("connection reset");
    });
    for (const attempt of attempts) {
      expect(attempt).toMatchObject({
        reason: "agent_error",
        error: "connection reset",
        inputTokens: 100,
        outputTokens: 20,
      });
      expect(attempt.cost).toBe(
        calculateCost(
          { inputTokens: 100, cachedTokens: 0, outputTokens: 20 },
          rates,
        ),
      );
    }
  });
});

it("renders files whole, views without handles, and omissions once as a list of paths", () => {
  const omitted = (id: string) =>
    ({ id, mode: "omitted", handle: `sha256:${id}:0:1`, tokens: 0 }) as const;
  const rendered = renderPack({
    items: [
      { id: "a.ts", mode: "full", text: "x", tokens: 1 },
      omitted("b.log"),
      omitted('c "quoted".md'),
      {
        id: "d.log",
        mode: "view",
        text: "y\n",
        handle: "sha256:d:0:1",
        tokens: 1,
      },
    ],
    usedTokens: 2,
    omitted: [omitted("b.log"), omitted('c "quoted".md')],
    noop: false,
    budget: 2,
    candidateTokens: 4,
    pinnedOverflow: 0,
  });
  expect(rendered).toMatch(/^Cortex selected this context/);
  expect(rendered).toContain(
    '\n\n<file path="a.ts" mode="full">\nx\n</file>\n\nOmitted: ["b.log","c \\"quoted\\".md"]\n\n<file path="d.log" mode="view">\ny\n</file>',
  );
  expect(rendered).not.toContain("sha256");
});
