import { symlink } from "../../../test/helpers.js";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
let task: Task & { fixture: string; repo?: never };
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
afterAll(() => rm(root, { recursive: true, force: true, maxRetries: 10 }));

async function run(
  turn: Turn,
  overrides: Partial<RunConfig> = {},
  taskOverrides: Partial<typeof task> = {},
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
      ["agenthead", true],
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
    const { requests } = await run(solve, { coldCache: false });
    const baseline = requests[0]!;
    const agenthead = requests[4]!;
    for (const request of [baseline, agenthead]) {
      expect(request).toMatchObject({
        model: "claude-sonnet-5-5",
        max_tokens: CLAUDE_MAX_TOKENS,
        cache_control: { type: "ephemeral" },
        output_config: { effort: "medium" },
        inference_geo: "global",
      });
      expect(request).not.toHaveProperty("thinking");
    }
    expect(agenthead.system).toBe(baseline.system);
    const names = (request: Params) =>
      request.tools!.map((t) => (t as Anthropic.Tool).name);
    expect(names(baseline)).toEqual([
      "list_files",
      "read_file",
      "write_file",
      "run_check",
    ]);
    expect(names(agenthead)).toEqual([...names(baseline), "recover"]);
    expect(agenthead.tools!.slice(0, 4)).toEqual(baseline.tools);
    // Baseline starts from the prompt alone and has to explore.
    expect(baseline.messages).toEqual([{ role: "user", content: task.prompt }]);
    const first = agenthead.messages[0]!.content as string;
    expect(first.startsWith(`${task.prompt}\n\nAgentHead selected`)).toBe(true);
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
    const agenthead = attempts.find((a) => a.configuration === "agenthead")!;
    // Only the packed file reaches core; the others are refused first.
    expect(agenthead.recoveries).toBe(1);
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

  it.each([
    [0, 3],
    [64, 1],
  ])(
    "counts reads of omitted files, but not views or full files (budget %i)",
    async (contextBudget, recoveries) => {
      const { attempts, requests } = await run(
        (turn) =>
          turn === 0
            ? reply(
                [
                  tool("write_file", {
                    path: "notes.txt",
                    content: "current workspace text\n",
                  }),
                  tool("read_file", { path: "./notes.txt" }),
                  tool("read_file", { path: "notes.txt" }),
                  tool("read_file", { path: "input.txt" }),
                  tool("recover", { path: "notes.txt" }),
                ],
                "tool_use",
              )
            : reply([text("Done.")], "end_turn"),
        { contextBudget },
      );
      expect(attempts.map((a) => a.recoveries)).toEqual([0, recoveries]);
      const recovered = results(requests[3]);
      expect(recovered[1]!.content).toBe("current workspace text\n");
      expect(recovered[2]!.content).toBe("current workspace text\n");
      expect(recovered[4]!.content).toBe(
        "Background evidence about the project.\n".repeat(200),
      );
    },
  );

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

  it("retains failed omitted-file recoveries and request telemetry after an agent error", async () => {
    const { client, requests } = mockClient((turn) => {
      if (turn === 0)
        return reply([tool("read_file", { path: "./notes.txt" })], "tool_use");
      throw new Error("stopped after read");
    });
    const adapter = new ClaudeAgentAdapter({ client, env: {} });
    const deleting: Agent = {
      name: adapter.name,
      async run(task, context) {
        await rm(join(context.workspace, "notes.txt"));
        return adapter.run(task, context);
      },
    };
    const attempts = await runTasks([task], deleting, {
      ...config,
      contextBudget: 0,
    });
    expect(
      attempts.map((a) => [a.recoveries, a.reason, a.turns, a.requests.length]),
    ).toEqual([
      [0, "agent_error", 2, 2],
      [1, "agent_error", 2, 2],
    ]);
    for (const offset of [1, 3])
      expect(results(requests[offset])[0]).toMatchObject({
        is_error: true,
        content: "No such file or directory",
      });
  });
});

describe("comparison options", () => {
  it("starts every attempt cold by default, keeping its nonce across turns", async () => {
    const { requests, attempts } = await run(solve, { repeats: 2 });
    const nonces: string[] = [];
    expect(attempts).toHaveLength(4);
    for (let offset = 0; offset < requests.length; offset += 4) {
      const content = requests[offset]!.messages[0]!.content as string;
      expect(content).toMatch(/^Attempt nonce: [0-9a-f-]{36}\n\n/);
      expect(content.split("\n\n")[1]).toBe(task.prompt);
      nonces.push(content.split("\n")[0]!);
      for (const request of requests.slice(offset, offset + 4))
        expect(request.messages[0]!.content).toBe(content);
    }
    expect(new Set(nonces).size).toBe(4);
  });

  // All combinations assert that every option is applied to both configurations.
  it.each(
    Array.from({ length: 16 }, (_, bits) => ({
      coldCache: Boolean(bits & 1),
      stopOnPass: Boolean(bits & 2),
      editTool: Boolean(bits & 4),
      prefixCache: Boolean(bits & 8),
    })),
  )("applies the same options to both configurations: %j", async (options) => {
    const { requests, attempts } = await run(solve, options);
    const turns = options.stopOnPass ? 3 : 4;
    expect(requests).toHaveLength(2 * turns);
    expect(attempts.map((a) => [a.configuration, a.turns, a.passed])).toEqual([
      ["baseline", turns, true],
      ["agenthead", turns, true],
    ]);
    const [baseline, agenthead] = [requests[0]!, requests[turns]!];
    expect(agenthead.system).toEqual(baseline.system);
    for (const request of [baseline, agenthead]) {
      expect(
        (request.messages[0]!.content as string).startsWith("Attempt nonce:"),
      ).toBe(options.coldCache);
      const tools = request.tools as Anthropic.Tool[];
      expect(tools.some((t) => t.name === "edit_file")).toBe(options.editTool);
      if (options.prefixCache) {
        expect(request.system).toEqual([
          expect.objectContaining({
            type: "text",
            cache_control: { type: "ephemeral" },
          }),
        ]);
        expect(tools.at(-1)!.cache_control).toEqual({ type: "ephemeral" });
      } else {
        expect(typeof request.system).toBe("string");
        expect(tools.every((t) => !t.cache_control)).toBe(true);
      }
    }
    const withoutBreakpoint = (tools: Anthropic.ToolUnion[] | undefined) =>
      tools!.map((tool) => ({ ...tool, cache_control: undefined }));
    expect(withoutBreakpoint(agenthead.tools!.slice(0, -1))).toEqual(
      withoutBreakpoint(baseline.tools),
    );
  });

  it("stops on a passing check before a summary or later tools can change the workspace", async () => {
    const { attempts, requests } = await run(
      () =>
        reply(
          [
            tool("write_file", { path: "answer.txt", content: "hello\n" }),
            tool("run_check"),
            tool("write_file", { path: "answer.txt", content: "wrong\n" }),
          ],
          "tool_use",
        ),
      { stopOnPass: true },
    );
    expect(requests).toHaveLength(2);
    expect(attempts.map((a) => [a.passed, a.turns, a.requests.length])).toEqual(
      [
        [true, 1, 1],
        [true, 1, 1],
      ],
    );
  });

  it.each(["failed", "timeout"])(
    "continues after a %s check with stop-on-pass",
    async (outcome) => {
      const { attempts, requests } = await run(
        (turn) =>
          turn === 0
            ? reply([tool("run_check")], "tool_use")
            : reply([text("Done.")], "end_turn"),
        {
          stopOnPass: true,
          checkTimeoutMs: outcome === "timeout" ? 50 : 5_000,
        },
        {
          check: [
            process.execPath,
            "-e",
            outcome === "timeout"
              ? "setInterval(() => {}, 1000)"
              : "process.exitCode = 1",
          ],
        },
      );
      expect(requests).toHaveLength(4);
      for (const offset of [1, 3])
        expect(results(requests[offset])[0]!.content).toBe(
          outcome === "timeout" ? "The check timed out." : "The check failed.",
        );
      expect(attempts.every((a) => !a.passed && a.turns === 2)).toBe(true);
    },
  );
});

describe("edit_file", () => {
  it("edits an existing file and passes in both configurations", async () => {
    const { attempts, requests } = await run(
      (turn) =>
        [
          () =>
            reply(
              [tool("write_file", { path: "answer.txt", content: "hellx\n" })],
              "tool_use",
            ),
          () =>
            reply(
              [
                tool("edit_file", {
                  path: "answer.txt",
                  old_string: "x",
                  new_string: "o",
                }),
              ],
              "tool_use",
            ),
          () => reply([tool("run_check")], "tool_use"),
        ][turn]!(),
      { editTool: true, stopOnPass: true },
    );
    expect(attempts.map((a) => a.passed)).toEqual([true, true]);
    for (const offset of [2, 5])
      expect(results(requests[offset])).toMatchObject([
        { content: "Edited answer.txt" },
      ]);
  });

  it("rejects empty, missing, ambiguous and invalid edits without changing files", async () => {
    const edits = [
      { path: "input.txt", old_string: "", new_string: "oops" },
      { path: "input.txt", old_string: "missing", new_string: "oops" },
      { path: "notes.txt", old_string: "Background", new_string: "oops" },
      { path: "input.txt", old_string: 7, new_string: "oops" },
      { path: "input.txt", old_string: "hello" },
      { path: "missing.txt", old_string: "hello", new_string: "oops" },
      { path: "../escape.txt", old_string: "hello", new_string: "oops" },
      { path: ".env", old_string: "hello", new_string: "oops" },
    ];
    const { requests } = await run(
      (turn) =>
        turn === 0
          ? reply(
              edits.map((edit) => tool("edit_file", edit)),
              "tool_use",
            )
          : turn === 1
            ? reply([tool("read_file", { path: "input.txt" })], "tool_use")
            : reply([text("Done.")], "end_turn"),
      { editTool: true },
    );
    for (const offset of [0, 3]) {
      expect(results(requests[offset + 1]).map((r) => r.is_error)).toEqual(
        edits.map(() => true),
      );
      expect(results(requests[offset + 2])[0]!.content).toBe("hello\n");
    }
  });

  it("supports literal replacements and deletions beyond the tool-output limit", async () => {
    const fixture = await mkdtemp(join(root, "large-edit-"));
    const original = "a".repeat(100_010) + "unique tail\n";
    await writeFile(join(fixture, "input.txt"), original);
    const { requests } = await run(
      (turn) =>
        turn === 0
          ? reply(
              [
                tool("edit_file", {
                  path: "input.txt",
                  old_string: "unique tail",
                  new_string: "$& café",
                }),
                tool("edit_file", {
                  path: "input.txt",
                  old_string: "$& café",
                  new_string: "",
                }),
                tool("edit_file", {
                  path: "input.txt",
                  old_string: "a".repeat(100_010),
                  new_string: "hello",
                }),
                tool("read_file", { path: "input.txt" }),
              ],
              "tool_use",
            )
          : reply([text("Done.")], "end_turn"),
      { editTool: true },
      { fixture },
    );
    for (const offset of [1, 3]) {
      expect(results(requests[offset]).some((r) => r.is_error)).toBe(false);
      expect(results(requests[offset]).at(-1)!.content).toBe("hello\n");
    }
  });

  it("refuses edits with read-only permissions or when the tool is disabled", async () => {
    for (const editTool of [true, false]) {
      const { requests } = await run(
        (turn) =>
          turn === 0
            ? reply(
                [
                  tool("edit_file", {
                    path: "input.txt",
                    old_string: "hello",
                    new_string: "bad",
                  }),
                ],
                "tool_use",
              )
            : reply([text("Done.")], "end_turn"),
        { editTool, permissions: "read-only" },
      );
      for (const offset of [1, 3])
        expect(results(requests[offset])[0]).toMatchObject({
          is_error: true,
          content: editTool
            ? "The workspace is read-only in this run"
            : expect.stringContaining("Unknown tool"),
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

  it("applies all options to noops with identical requests apart from the nonce", async () => {
    const { attempts, requests } = await run(solve, {
      ...adaptive,
      coldCache: true,
      stopOnPass: true,
      editTool: true,
      prefixCache: true,
    });
    expect(attempts.map((a) => [a.noop, a.passed, a.turns])).toEqual([
      [false, true, 3],
      [true, true, 3],
    ]);
    const opening = (request: Params) => ({
      ...request,
      messages: [
        {
          role: "user",
          content: (request.messages[0]!.content as string).replace(
            /^Attempt nonce: [^\n]+\n\n/,
            "",
          ),
        },
      ],
    });
    expect(requests[0]!.messages[0]!.content).not.toBe(
      requests[3]!.messages[0]!.content,
    );
    expect(opening(requests[0]!)).toEqual(opening(requests[3]!));
  });

  it("sends exactly the baseline requests when the pack is a noop", async () => {
    // The fixture is about 2,000 tokens of files, under the noop threshold.
    const { attempts, requests, settings } = await run(solve, {
      ...adaptive,
      coldCache: false,
    });
    expect(attempts.map((a) => [a.configuration, a.noop, a.passed])).toEqual([
      ["baseline", false, true],
      ["agenthead", true, true],
    ]);
    expect(requests).toHaveLength(8);
    expect(requests[4]).toEqual(requests[0]);
    expect(normalized(requests.slice(4))).toEqual(
      normalized(requests.slice(0, 4)),
    );
    const report = buildReport(settings, attempts);
    expect(report.summary.baseline.noopAttempts).toBe(0);
    expect(report.summary.agenthead.noopAttempts).toBe(1);
    expect(renderMarkdown(report)).toContain(
      "AgentHead sent no pack (noop) in 1 of 1 attempts",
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
    const agenthead = attempts.find((a) => a.configuration === "agenthead")!;
    expect(agenthead).toMatchObject({ noop: false, recoveries: 1 });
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
        turns: 2,
        requests: [
          {
            turn: 1,
            usageReported: true,
            inputTokens: 4_000,
            cachedTokens: 0,
            cacheWriteTokens: 3_000,
            outputTokens: 200,
            unreportedCost: 0,
          },
          {
            turn: 2,
            usageReported: true,
            inputTokens: 3_450,
            cachedTokens: 3_000,
            cacheWriteTokens: 400,
            outputTokens: 100,
            unreportedCost: 0,
          },
        ],
      });
      // 1,050 uncached at $2, 3,000 read at $0.10, 3,400 written at $2.50
      // and 300 output at $10, per million.
      expect(attempt.cost).toBeCloseTo(13_900 / 1_000_000, 15);
    }
    const report = buildReport(config, attempts);
    expect(report.summary.agenthead).toMatchObject({
      cacheWriteTokens: 3_400,
      cachedTokens: 3_000,
    });
    const json = JSON.parse(serializeReport(report));
    expect(
      json.attempts.map((a: { requests: unknown[] }) => a.requests),
    ).toEqual(attempts.map((a) => a.requests));
  });

  it("holds the documented list prices for each supported model", () => {
    expect(
      Object.fromEntries(
        Object.entries(claudePricing).map(([model, entry]) => [
          model,
          {
            input: entry.input,
            output: entry.output,
            cached: entry.cached,
            cacheWrite: entry.cacheWrite,
          },
        ]),
      ),
    ).toEqual({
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
    for (const entry of Object.values(claudePricing)) {
      expect(entry.cacheWrite5m).toBe(entry.cacheWrite);
      expect(entry.cacheWrite1h).toBe(entry.input * 2);
      expect(entry.priceTableDate).toBe("2026-12-04");
    }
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
        prefixCache: true,
        editTool: true,
      });
      const spent = attempts.reduce((sum, a) => sum + a.cost, 0);
      expect(spent).toBeGreaterThan(0);
      expect(spent).toBeLessThanOrEqual(runBudget);
      expect(attempts.at(-1)!.reason).toBe("budget");
    }
  });

  it("reserves the prefix's cache-write price before starting a call", async () => {
    const done = () => reply([text("Done.")], "end_turn");
    const { requests } = await run(done, {
      prefixCache: true,
      coldCache: false,
    });
    const first = requests[0]!;
    const bound =
      Buffer.byteLength(JSON.stringify(first.system)) +
      Buffer.byteLength(JSON.stringify(first.tools)) +
      Buffer.byteLength(first.messages[0]!.content as string) +
      1_000;
    const reserve = worstCaseCallCost(bound, rates);
    const tooSmall = await run(done, {
      prefixCache: true,
      coldCache: false,
      runBudget: reserve - 1e-9,
    });
    expect(tooSmall.requests).toHaveLength(0);
    expect(tooSmall.attempts).toHaveLength(0);
    const enough = await run(done, {
      prefixCache: true,
      coldCache: false,
      runBudget: reserve,
    });
    expect(enough.requests).toHaveLength(1);
    expect(enough.attempts[0]!.configuration).toBe("baseline");
    expect(reserve).toBeGreaterThan(
      worstCaseCallCost(bound, { ...rates, cacheWrite: rates.input }),
    );
  });

  it("ends only the attempt when its own budget is the limit", async () => {
    const { attempts, requests } = await run(
      big({ input_tokens: 2_000, output_tokens: 15_000 }),
      { budget: 0.25 },
    );
    expect(requests).toHaveLength(2);
    expect(attempts.map((a) => [a.configuration, a.reason])).toEqual([
      ["baseline", undefined],
      ["agenthead", undefined],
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
    Buffer.byteLength(
      typeof params.system === "string"
        ? params.system
        : JSON.stringify(params.system),
    ) +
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
      // The agenthead attempt: a wait longer than a minute is cut to a minute.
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

  it.each([false, true])(
    "charges the whole reservation of connection failures (prefix cache %s)",
    async (prefixCache) => {
      const { attempts, requests } = await runRetrying(
        (number) => {
          if (number === 0) throw new APIConnectionTimeoutError();
          if (number === 1)
            throw new APIConnectionError({ message: "Connection error." });
          return reply([text("Done.")], "end_turn");
        },
        { prefixCache },
      );
      const reserve = worstCaseCallCost(firstBound(requests[0]!), rates);
      const [baseline] = attempts;
      expect(baseline!.unreportedCost).toBeCloseTo(2 * reserve, 12);
      expect(baseline!.turns).toBe(1);
      expect(baseline!.requests).toEqual([
        {
          turn: 1,
          usageReported: false,
          inputTokens: 0,
          cachedTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          unreportedCost: reserve,
        },
        {
          turn: 1,
          usageReported: false,
          inputTokens: 0,
          cachedTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          unreportedCost: reserve,
        },
        {
          turn: 1,
          usageReported: true,
          inputTokens: 100,
          cachedTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 20,
          unreportedCost: 0,
        },
      ]);
      expect(baseline!.cost).toBeCloseTo(
        calculateCost(
          { inputTokens: 100, cachedTokens: 0, outputTokens: 20 },
          rates,
        ) +
          2 * reserve,
        12,
      );
      const report = buildReport(config, attempts);
      expect(report.summary.baseline.unreportedCost).toBeCloseTo(
        2 * reserve,
        12,
      );
    },
  );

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
      tool("edit_file", {
        path: "../outside/secret.txt",
        old_string: "outside",
        new_string: "bad",
      }),
    ];
    const afterLink = [
      tool("read_file", { path: "link/secret.txt" }),
      tool("write_file", { path: "link/new.txt", content: "x" }),
      tool("list_files", { path: "link" }),
      tool("list_files"),
      tool("edit_file", {
        path: "link/secret.txt",
        old_string: "outside",
        new_string: "bad",
      }),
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
    await runTasks([task], linked, { ...config, editTool: true });
    const outsideErrors = results(requests[1]);
    expect(outsideErrors.map((r) => r.is_error)).toEqual(
      probes.map(() => true),
    );
    expect(outsideErrors[7]!.content).toBe("Expected path to be a string");
    const throughLink = results(requests[2]);
    expect(throughLink.slice(0, 3).map((r) => r.is_error)).toEqual([
      true,
      true,
      true,
    ]);
    // The root listing skips the link rather than following it.
    expect(throughLink[3]).toMatchObject({ content: "input.txt\nnotes.txt" });
    expect(throughLink[4]!.is_error).toBe(true);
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
        turns: 2,
        requests: [
          expect.objectContaining({
            turn: 1,
            usageReported: true,
            inputTokens: 100,
          }),
          expect.objectContaining({
            turn: 2,
            usageReported: false,
            inputTokens: 0,
          }),
        ],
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
    outputStyle: "concise",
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
    layout: "ranked",
    positions: [],
  });
  expect(rendered).toMatch(/^AgentHead selected this context/);
  expect(rendered).toContain(
    '\n\n<file path="a.ts" mode="full">\nx\n</file>\n\nOmitted: ["b.log","c \\"quoted\\".md"]\n\n<file path="d.log" mode="view">\ny\n</file>',
  );
  expect(rendered).not.toContain("sha256");
});

it("offers run_command only when enabled, executes argv in both workspaces, and reports command calls", async () => {
  const commands: Turn = (turn) =>
    turn === 0
      ? reply(
          [
            tool("run_command", {
              argv: [
                "node",
                "-e",
                "require('node:fs').copyFileSync('input.txt', 'answer.txt'); console.log('done')",
              ],
            }),
          ],
          "tool_use",
        )
      : reply([text("Finished.")], "end_turn");
  const disabled = await run(commands);
  expect(
    disabled.requests.every(
      (r) => !r.tools!.some((t) => "name" in t && t.name === "run_command"),
    ),
  ).toBe(true);
  expect(results(disabled.requests[1])[0]).toMatchObject({
    is_error: true,
    content: expect.stringContaining("Unknown tool"),
  });
  expect(
    disabled.attempts.every((a) => a.commandCalls === 0 && !a.passed),
  ).toBe(true);

  const enabled = await run(commands, { runCommand: true });
  expect(
    enabled.requests.every((r) =>
      r.tools!.some((t) => "name" in t && t.name === "run_command"),
    ),
  ).toBe(true);
  expect(
    JSON.parse(results(enabled.requests[1])[0]!.content as string),
  ).toMatchObject({ exitCode: 0, reason: "exited", output: "done\n" });
  expect(enabled.attempts.every((a) => a.commandCalls === 1 && a.passed)).toBe(
    true,
  );
  const report = buildReport(enabled.settings, enabled.attempts);
  expect(report.tasks[0]!.agenthead.commandCalls).toBe(1);
  expect(renderMarkdown(report)).toContain("agenthead Command calls");
});

it("enforces run_command deadlines, output caps, argument validation and read-only permissions", async () => {
  const commands: Turn = (turn) =>
    turn === 0
      ? reply(
          [
            tool("run_command", {
              argv: ["node", "-e", "setInterval(() => {}, 1000)"],
              timeout: 0.1,
            }),
            tool("run_command", {
              argv: ["node", "-e", "console.log('x'.repeat(150000))"],
            }),
            tool("run_command", { argv: "node -e ''" }),
            tool("run_command", { argv: ["node"], timeout: 1801 }),
          ],
          "tool_use",
        )
      : reply([text("Done.")], "end_turn");
  const { requests, attempts } = await run(commands, {
    runCommand: true,
    budget: 10,
  });
  const returned = results(requests[1]);
  expect(returned.every((r) => r.is_error)).toBe(true);
  expect(JSON.parse(returned[0]!.content as string).reason).toBe("timeout");
  expect(JSON.parse(returned[1]!.content as string).reason).toBe(
    "output_limit",
  );
  expect(returned[2]!.content).toContain("argv");
  expect(returned[3]!.content).toContain("1800");
  expect(attempts.every((a) => a.commandCalls === 4)).toBe(true);
  const readonly = await run(commands, {
    runCommand: true,
    permissions: "read-only",
  });
  expect(
    results(readonly.requests[1]).every(
      (r) => r.is_error && String(r.content).includes("read-only"),
    ),
  ).toBe(true);
  expect(readonly.attempts.every((a) => a.commandCalls === 0)).toBe(true);
});
