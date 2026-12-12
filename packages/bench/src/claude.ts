import { isUtf8 } from "node:buffer";
import { constants } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, sep } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { WorkspaceBoundary } from "@agenthead/core";
import { parseClaudeUsage } from "@agenthead/conductor";
import { renderTaskPrompt, sentPack } from "./agent-context.js";
import { calculateCost, type Rates, type Usage } from "./pricing.js";
import {
  BudgetExhaustedError,
  StopRunError,
  type AgentAdapter,
  type AttemptContext,
} from "./runner.js";

export { renderPack } from "./agent-context.js";

export const DEFAULT_CLAUDE_MODEL = "claude-sonnet-5-5";
/** Logical model turns per attempt, in both configurations; retries share a turn. */
export const CLAUDE_MAX_TURNS = 30;
/** Output tokens per call, thinking included. */
export const CLAUDE_MAX_TOKENS = 16_000;
/**
 * Retries of a failed call, after its first try. The SDK client retries
 * nothing itself, so every try is reserved and charged here.
 */
export const CLAUDE_MAX_RETRIES = 2;
/** Tool results longer than this are cut, with a note saying so. */
const MAX_TOOL_RESULT_BYTES = 100_000;
const MAX_LISTED_FILES = 2_000;

const price = (rates: Rates & Required<Pick<Rates, "cacheWrite">>) =>
  Object.freeze({
    ...rates,
    cacheWrite5m: rates.cacheWrite,
    cacheWrite1h: rates.input * 2,
    priceTableDate: "2026-12-04",
  });

/**
 * Claude API list prices in USD per million tokens, for standard, global
 * inference: base input, 5-minute cache writes (the only cache the adapter
 * asks for), cache reads and output. Source:
 * https://platform.claude.com/docs/en/about-claude/pricing, read 2026-12-04.
 */
export const claudePricing: Readonly<
  Record<string, Readonly<Rates & Required<Pick<Rates, "cacheWrite">>>>
> = Object.freeze({
  "claude-sonnet-5-5": price({
    input: 2,
    cacheWrite: 2.5,
    cached: 0.1,
    output: 10,
  }),
  "claude-opus-5-5": price({
    input: 4,
    cacheWrite: 5,
    cached: 0.2,
    output: 20,
  }),
  "claude-fable-5-2": price({
    input: 8,
    cacheWrite: 10,
    cached: 0.2,
    output: 40,
  }),
  "claude-sonnet-5": price({
    input: 2,
    cacheWrite: 2.5,
    cached: 0.2,
    output: 10,
  }),
  "claude-opus-5": price({
    input: 5,
    cacheWrite: 6.25,
    cached: 0.5,
    output: 25,
  }),
});

/** Built-in prices for a supported model, or undefined. */
export function claudeRates(
  model: string,
): (Rates & Required<Pick<Rates, "cacheWrite">>) | undefined {
  return Object.hasOwn(claudePricing, model)
    ? { ...claudePricing[model]! }
    : undefined;
}

/** The part of the Anthropic client the adapter calls; tests supply a mock. */
export interface MessagesClient {
  messages: {
    create(
      params: Anthropic.MessageCreateParamsNonStreaming,
    ): Promise<Anthropic.Message>;
  };
}

export interface ClaudeAgentOptions {
  /** Defaults to an Anthropic client keyed only from ANTHROPIC_API_KEY. */
  client?: MessagesClient;
  /** Where ANTHROPIC_API_KEY is read; defaults to process.env. */
  env?: Readonly<Record<string, string | undefined>>;
  /** The default client's HTTP layer; tests pass a mock to stay offline. */
  fetch?: typeof fetch;
  /** Waits between retries; tests pass one that returns at once. */
  sleep?: (ms: number) => Promise<void>;
}

const system = `You are a software engineer resolving an issue in a small repository. The repository is your workspace. Explore it with list_files and read_file, and change it with write_file; paths are relative to the workspace root. run_check runs the task's hidden acceptance check on the workspace and reports only whether it passed. Run it after your change and keep working until it passes.`;

const workspaceTools: Anthropic.Tool[] = [
  {
    name: "list_files",
    description:
      "List the files under a directory of the workspace, one relative path per line. Call this to see what the repository holds.",
    input_schema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "Directory relative to the workspace root. Leave it out to list the whole workspace.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "read_file",
    description: "Read a UTF-8 text file from the workspace.",
    input_schema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "File path relative to the workspace root.",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "write_file",
    description:
      "Create or replace a text file in the workspace with the given content, creating parent directories as needed.",
    input_schema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "File path relative to the workspace root.",
        },
        content: {
          type: "string",
          description: "The complete new content of the file.",
        },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "run_check",
    description:
      "Run the task's hidden acceptance check on the workspace as it is now. Reports passed, failed or timed out, without the check's output.",
    input_schema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
];

const recoverTool: Anthropic.Tool = {
  name: "recover",
  description:
    "Read the original text of a file that the context pack shows as a view or lists as omitted. Call this when such a file may matter to the task.",
  input_schema: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "The file's path, as the context pack shows it.",
      },
    },
    required: ["path"],
    additionalProperties: false,
  },
};

const editTool: Anthropic.Tool = {
  name: "edit_file",
  description:
    "Replace exactly one occurrence of old_string with new_string in a UTF-8 workspace file. old_string must be nonempty and unique. Use write_file to create files.",
  input_schema: {
    type: "object",
    properties: {
      path: { type: "string" },
      old_string: { type: "string" },
      new_string: { type: "string" },
    },
    required: ["path", "old_string", "new_string"],
    additionalProperties: false,
  },
};

const commandTool: Anthropic.Tool = {
  name: "run_command",
  description:
    "Run argv directly (no shell) from the workspace root. Default timeout 60 seconds; maximum 1800. Combined output is capped at 100 KB; timeout or excess output kills the process group.",
  input_schema: {
    type: "object",
    properties: {
      argv: { type: "array", items: { type: "string" }, minItems: 1 },
      timeout: { type: "number", exclusiveMinimum: 0, maximum: 1800 },
    },
    required: ["argv"],
    additionalProperties: false,
  },
};

function toolsFor(context: AttemptContext): Anthropic.Tool[] {
  const tools = workspaceTools.flatMap((tool) =>
    tool.name === "write_file" && context.config.editTool
      ? [tool, editTool]
      : [tool],
  );
  if (sentPack(context)) tools.push(recoverTool);
  if (context.config.runCommand) tools.push(commandTool);
  // Tools precede the system prompt in the provider's cache prefix.
  return context.config.prefixCache
    ? tools.map((tool, index) =>
        index === tools.length - 1
          ? { ...tool, cache_control: { type: "ephemeral" } }
          : tool,
      )
    : tools;
}

const bytes = (text: string) => Buffer.byteLength(text, "utf8");

/**
 * Most a call can cost when its prompt has at most `inputTokens` tokens: all
 * input billed as a cache write, the full output allowance, and 10% for
 * US-only inference, which the adapter stops on after the first such call.
 */
export function worstCaseCallCost(inputTokens: number, rates: Rates): number {
  const inputRate = Math.max(rates.input, rates.cacheWrite ?? rates.input);
  return (
    (1.1 * (inputTokens * inputRate + CLAUDE_MAX_TOKENS * rates.output)) /
    1_000_000
  );
}

/** Token framing beyond the bytes counted, such as the tool-use system prompt. */
const FRAMING_TOKENS = 1_000;

/** Whether a failed call is worth another try, as the SDK itself would judge it. */
function retryable(error: unknown): boolean {
  if (error instanceof Anthropic.APIConnectionError) return true;
  if (!(error instanceof Anthropic.APIError) || error.status === undefined)
    return false;
  const verdict = error.headers?.get("x-should-retry");
  if (verdict === "true") return true;
  if (verdict === "false") return false;
  return [408, 409, 429].includes(error.status) || error.status >= 500;
}

/** The wait the server asks for, at most a minute, or 0.5 s doubling to 8 s. */
function retryDelay(error: unknown, retry: number): number {
  const headers =
    error instanceof Anthropic.APIError ? error.headers : undefined;
  const millis = headers?.get("retry-after-ms");
  const after = headers?.get("retry-after");
  let wait = millis ? Number(millis) : NaN;
  if (!(wait > 0) && after)
    wait = /^\d+(\.\d+)?$/.test(after)
      ? Number(after) * 1000
      : Date.parse(after) - Date.now();
  return wait > 0 ? Math.min(wait, 60_000) : Math.min(8_000, 500 * 2 ** retry);
}

const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A billing mode the price table does not cover, if the call used one. */
function unpricedBilling(usage: Anthropic.Usage): string | undefined {
  if (usage.inference_geo != null && usage.inference_geo !== "global")
    return `inference_geo ${JSON.stringify(usage.inference_geo)}`;
  if (usage.service_tier != null && usage.service_tier !== "standard")
    return `service_tier ${JSON.stringify(usage.service_tier)}`;
  if (usage.speed != null && usage.speed !== "standard")
    return `speed ${JSON.stringify(usage.speed)}`;
  if ((usage.cache_creation?.ephemeral_1h_input_tokens ?? 0) > 0)
    return "1-hour cache writes";
  return undefined;
}

class ToolError extends Error {}

function textField(input: unknown, name: string): string | undefined {
  const value =
    typeof input === "object" && input !== null
      ? (input as Record<string, unknown>)[name]
      : undefined;
  if (value !== undefined && typeof value !== "string")
    throw new ToolError(`Expected ${name} to be a string`);
  return value;
}

function required(input: unknown, name: string): string {
  const value = textField(input, name);
  if (value === undefined) throw new ToolError(`Missing ${name}`);
  return value;
}

function clip(text: string): string {
  if (bytes(text) <= MAX_TOOL_RESULT_BYTES) return text;
  const kept = Buffer.from(text, "utf8")
    .subarray(0, MAX_TOOL_RESULT_BYTES)
    .toString("utf8")
    .replace(/\uFFFD$/, "");
  return `${kept}\n[truncated: showing the first ${MAX_TOOL_RESULT_BYTES} of ${bytes(text)} bytes]`;
}

/** File tools confined to one attempt's workspace. */
class Workspace {
  readonly #boundary: WorkspaceBoundary;
  readonly #writable: boolean;

  constructor(root: string, writable: boolean) {
    this.#boundary = new WorkspaceBoundary(root);
    this.#writable = writable;
  }

  list(directory: string | undefined): string {
    const files = this.#boundary.listSourceFiles();
    let shown = files;
    if (directory && directory !== "." && directory !== "./") {
      const { relativePath } = this.#boundary.resolveSource(directory);
      const prefix = relativePath.split(sep).join("/") + "/";
      shown = files.filter((file) => file.startsWith(prefix));
    }
    if (shown.length === 0) throw new ToolError("No files there");
    const listed = shown.slice(0, MAX_LISTED_FILES).join("\n");
    return shown.length > MAX_LISTED_FILES
      ? `${listed}\n[${shown.length - MAX_LISTED_FILES} more files not listed]`
      : listed;
  }

  relativePath(path: string): string {
    return this.#boundary.resolveSource(path).relativePath.split(sep).join("/");
  }

  async #read(path: string): Promise<string> {
    const content = await readFile(
      this.#boundary.resolveSource(path).absolutePath,
    );
    if (content.includes(0) || !isUtf8(content))
      throw new ToolError("Not a UTF-8 text file");
    return content.toString("utf8");
  }

  async read(path: string): Promise<string> {
    return clip(await this.#read(path));
  }

  async edit(
    path: string,
    oldString: string,
    newString: string,
  ): Promise<string> {
    if (!this.#writable)
      throw new ToolError("The workspace is read-only in this run");
    if (!oldString) throw new ToolError("old_string must not be empty");
    const content = await this.#read(path);
    const index = content.indexOf(oldString);
    if (index < 0) throw new ToolError("old_string was not found in the file");
    if (content.indexOf(oldString, index + 1) >= 0)
      throw new ToolError("old_string must occur exactly once in the file");
    await this.write(
      path,
      content.slice(0, index) +
        newString +
        content.slice(index + oldString.length),
    );
    return `Edited ${path}`;
  }

  async write(path: string, content: string): Promise<string> {
    if (!this.#writable)
      throw new ToolError("The workspace is read-only in this run");
    // The source check refuses excluded and out-of-root paths; the storage
    // check refuses any symbolic link on the way, so the write stays inside.
    this.#boundary.resolveSource(path);
    const target = this.#boundary.resolveStorage(path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, {
      flag:
        constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_TRUNC |
        (constants.O_NOFOLLOW ?? 0),
    });
    return `Wrote ${bytes(content)} bytes to ${path}`;
  }
}

const checkReports = {
  passed: "The check passed.",
  failed: "The check failed.",
  timeout: "The check timed out.",
} as const;

/**
 * Drives a Claude model through the Messages API with a small tool loop.
 * Baseline attempts start from the task prompt alone and explore with the
 * file tools; AgentHead attempts also get the attempt's pack and a recover tool,
 * unless the pack is a noop: then they send exactly what baseline sends.
 * Everything else (system prompt, tools, limits, caching) is the same.
 */
export class ClaudeAgentAdapter implements AgentAdapter {
  readonly name = "claude";
  readonly #client: MessagesClient;
  readonly #apiKey: string | undefined;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor({
    client,
    env = process.env,
    fetch,
    sleep = pause,
  }: ClaudeAgentOptions = {}) {
    this.#apiKey = env.ANTHROPIC_API_KEY?.trim() || undefined;
    this.#sleep = sleep;
    if (client) {
      this.#client = client;
    } else if (this.#apiKey) {
      // A key passed in code is the client's only credential; an explicit log
      // level keeps request logging off whatever ANTHROPIC_LOG says; and with
      // no retries in the SDK, no call happens that the budget did not see.
      this.#client = new Anthropic({
        apiKey: this.#apiKey,
        logLevel: "warn",
        maxRetries: 0,
        ...(fetch ? { fetch } : {}),
      });
    } else {
      throw new Error("Set ANTHROPIC_API_KEY to run the Claude agent");
    }
  }

  async run(
    task: Readonly<{ id: string; group: string; prompt: string }>,
    context: AttemptContext,
  ): Promise<Usage> {
    let requested = false;
    const usage: Usage &
      Required<Pick<Usage, "cacheWriteTokens" | "unreportedCost">> = {
      inputTokens: 0,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      unreportedCost: 0,
    };
    try {
      await this.#loop(
        task.prompt,
        {
          ...context,
          recordRequest: (request) => {
            requested = true;
            context.recordRequest(request);
          },
        },
        usage,
      );
    } catch (error) {
      // Charge what was spent before the failure, then report it without the key.
      if (requested) await context.finish(usage);
      throw this.#safe(error);
    }
    return context.finish(usage);
  }

  async #loop(
    prompt: string,
    context: AttemptContext,
    usage: Usage & Required<Pick<Usage, "cacheWriteTokens" | "unreportedCost">>,
  ): Promise<void> {
    const { config } = context;
    if (!claudeRates(config.model))
      throw new StopRunError(
        `Unsupported Claude model ${JSON.stringify(config.model)}`,
      );
    const { rates } = config;
    if (rates.cacheWrite === undefined)
      throw new StopRunError("Claude rates need a cacheWrite price");
    const workspace = new Workspace(
      context.workspace,
      config.permissions === "workspace-write",
    );
    const tools = toolsFor(context);
    const instructions =
      system +
      (config.runCommand
        ? " Use run_command with an argv array to run local build, test or language commands; shell syntax is not interpreted."
        : "") +
      (config.editTool
        ? " You can also use edit_file for a small, unique text replacement."
        : "") +
      (config.stopOnPass
        ? " A passing run_check ends the attempt immediately; no summary is needed. When you cannot make progress, reply with a one-line summary and no tool calls."
        : " When it passes, or when you cannot make progress, reply with a one-line summary and no tool calls.");
    const systemPrompt: string | Anthropic.TextBlockParam[] = config.prefixCache
      ? [
          {
            type: "text",
            text: instructions,
            cache_control: { type: "ephemeral" },
          },
        ]
      : instructions;
    const first = renderTaskPrompt(prompt, context);
    const messages: Anthropic.MessageParam[] = [
      { role: "user", content: first },
    ];
    // Upper bound on the next prompt: no token is shorter than a byte, and
    // later prompts are the last one, its reply and the results added since.
    let nextInput =
      bytes(
        typeof systemPrompt === "string"
          ? systemPrompt
          : JSON.stringify(systemPrompt),
      ) +
      bytes(JSON.stringify(tools)) +
      bytes(first) +
      FRAMING_TOKENS;

    for (let turn = 1; turn <= CLAUDE_MAX_TURNS; turn++) {
      let response: Anthropic.Message | undefined;
      for (let retry = 0; !response; retry++) {
        // Every try, retries included, must fit in what is left.
        const spent = calculateCost(usage, rates);
        const reserve = worstCaseCallCost(nextInput, rates);
        if (spent + reserve > context.remainingRunBudget) {
          throw new BudgetExhaustedError(
            `The next model call could cost up to ${usd(reserve)}, more than the ${usd(context.remainingRunBudget - spent)} left of the run budget`,
          );
        }
        // The attempt's own budget ends the attempt; its check still decides it.
        if (spent + reserve > config.budget) return;
        try {
          response = await this.#client.messages.create({
            model: config.model,
            max_tokens: CLAUDE_MAX_TOKENS,
            system: systemPrompt,
            tools,
            messages,
            output_config: { effort: "medium" },
            // Global routing is billed at the list prices, whatever the
            // workspace's default inference geography is.
            inference_geo: "global",
            // Automatic caching moves one 5-minute breakpoint to the end of each request.
            cache_control: { type: "ephemeral" },
          });
        } catch (error) {
          // A timeout or a dropped connection may still have been billed in
          // full, without usage to show for it: charge the whole reservation.
          const unreportedCost =
            error instanceof Anthropic.APIConnectionError ? reserve : 0;
          usage.unreportedCost += unreportedCost;
          context.recordRequest({
            turn,
            usageReported: false,
            inputTokens: 0,
            cachedTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            unreportedCost,
          });
          if (retry >= CLAUDE_MAX_RETRIES || !retryable(error)) throw error;
          await this.#sleep(retryDelay(error, retry));
        }
      }
      const reported = response.usage;
      const {
        inputTokens: promptTokens,
        cachedTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        cacheWriteTokensByTtl,
      } = parseClaudeUsage(reported);
      usage.inputTokens += promptTokens;
      usage.cachedTokens += cacheRead;
      usage.cacheWriteTokens += cacheWrite;
      usage.cacheWriteTokensByTtl ??= { "5m": 0, "1h": 0, unknown: 0 };
      for (const key of ["5m", "1h", "unknown"] as const)
        usage.cacheWriteTokensByTtl[key] +=
          cacheWriteTokensByTtl?.[key] ?? (key === "unknown" ? cacheWrite : 0);
      usage.outputTokens += reported.output_tokens;
      context.recordRequest({
        turn,
        usageReported: true,
        inputTokens: promptTokens,
        cachedTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        ...(cacheWriteTokensByTtl ? { cacheWriteTokensByTtl } : {}),
        outputTokens: reported.output_tokens,
        unreportedCost: 0,
      });
      const unpriced = unpricedBilling(reported);
      if (unpriced)
        throw new StopRunError(
          `The API billed a call with ${unpriced}, which the price table does not cover; use standard, global inference`,
        );

      messages.push({ role: "assistant", content: response.content });
      if (response.stop_reason === "refusal") {
        throw new Error(
          `The model declined the task (${response.stop_details?.category ?? "no category"})`,
        );
      }
      // Truncated or finished turns end the attempt; only complete tool calls run.
      if (response.stop_reason !== "tool_use") return;
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const block of response.content) {
        if (block.type === "tool_use") {
          const result = await this.#runTool(block, workspace, context);
          results.push(result);
          if (
            config.stopOnPass &&
            block.name === "run_check" &&
            !result.is_error &&
            result.content === checkReports.passed
          )
            return;
        }
      }
      messages.push({ role: "user", content: results });
      nextInput =
        promptTokens +
        2 * reported.output_tokens +
        bytes(JSON.stringify(results)) +
        FRAMING_TOKENS;
    }
  }

  async #runTool(
    block: Anthropic.ToolUseBlock,
    workspace: Workspace,
    context: AttemptContext,
  ): Promise<Anthropic.ToolResultBlockParam> {
    const result = (content: string, isError = false) => ({
      type: "tool_result" as const,
      tool_use_id: block.id,
      content,
      ...(isError ? { is_error: true } : {}),
    });
    const pack = sentPack(context);
    try {
      const { input } = block;
      switch (block.name) {
        case "list_files":
          return result(workspace.list(textField(input, "path")));
        case "read_file": {
          const path = required(input, "path");
          context.recordFileRead(workspace.relativePath(path));
          return result(await workspace.read(path));
        }
        case "write_file":
          return result(
            await workspace.write(
              required(input, "path"),
              required(input, "content"),
            ),
          );
        case "run_command":
          if (context.config.runCommand) {
            const args = input as { argv?: unknown; timeout?: unknown } | null;
            if (args?.timeout !== undefined && typeof args.timeout !== "number")
              throw new ToolError("timeout must be a number of seconds");
            const command = await context.runCommand(
              args?.argv,
              args?.timeout === undefined ? undefined : args.timeout * 1000,
            );
            return result(
              JSON.stringify(command),
              command.reason !== "exited" || command.exitCode !== 0,
            );
          }
          break;
        case "run_check":
          return result(checkReports[await context.runCheck()]);
        case "edit_file":
          if (context.config.editTool)
            return result(
              await workspace.edit(
                required(input, "path"),
                required(input, "old_string"),
                required(input, "new_string"),
              ),
            );
          break;
        case "recover":
          if (pack) {
            const path = required(input, "path");
            const item = pack.items.find((entry) => entry.id === path);
            if (!item)
              throw new ToolError(
                `The context pack has no file ${JSON.stringify(path)}`,
              );
            if (item.mode === "full")
              throw new ToolError(
                `The context pack shows ${JSON.stringify(path)} in full`,
              );
            return result(clip(context.recover(item.handle).toString("utf8")));
          }
      }
      const names = toolsFor(context)
        .map((tool) => tool.name)
        .join(", ");
      return result(
        `Unknown tool ${JSON.stringify(block.name)}. Tools: ${names}`,
        true,
      );
    } catch (error) {
      return result(this.#redact(toolErrorMessage(error)), true);
    }
  }

  #redact(text: string): string {
    const key = this.#apiKey;
    const plain = key ? text.replaceAll(key, "[REDACTED]") : text;
    return plain.replace(/sk-ant-[\w-]{12,}/g, "[REDACTED]");
  }

  /** The error to rethrow: same kind, message without the key, no cause chain. */
  #safe(error: unknown): Error {
    const message = this.#redact(
      error instanceof Error ? error.message : String(error),
    );
    if (error instanceof BudgetExhaustedError)
      return new BudgetExhaustedError(message);
    // Rejected credentials or an unknown model fail every attempt alike.
    if (
      error instanceof StopRunError ||
      error instanceof Anthropic.AuthenticationError ||
      error instanceof Anthropic.PermissionDeniedError ||
      error instanceof Anthropic.NotFoundError
    )
      return new StopRunError(message);
    return new Error(message);
  }
}

/** File system errors carry absolute paths outside the workspace; say less. */
function toolErrorMessage(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT") return "No such file or directory";
  if (code === "EISDIR") return "Is a directory";
  if (code === "ENOTDIR") return "A parent of this path is a file";
  if (typeof code === "string" && /^E[A-Z]+$/.test(code))
    return `File system error ${code}`;
  return error instanceof Error ? error.message : String(error);
}

function usd(amount: number): string {
  return `$${Math.max(0, amount).toFixed(4)}`;
}
