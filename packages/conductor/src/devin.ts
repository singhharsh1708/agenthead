import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { AgentAdapter, RunOptions, RunResult } from "./adapters.js";
import { DEFAULT_TIMEOUT_MS } from "./adapters.js";
import { scrubFinalMessage } from "./output.js";
import { object } from "./usage.js";

const exec = promisify(execFile);

/** Documented legacy v1 session API; see docs/integrations/devin.md. */
export interface DevinSession {
  session_id: string;
  status_enum?: string | null;
  structured_output?: { message?: string; patch?: string } | null;
}
export interface DevinAdapterOptions {
  /** Explicit opt-in: remote repository setup and legacy API support are required. */
  experimental?: boolean;
  env?: Readonly<NodeJS.ProcessEnv>;
  /** HTTPS in production; loopback HTTP is permitted for fake-server tests. */
  baseUrl?: string;
  pollIntervalMs?: number;
  maxAcuLimit?: number;
}

export class DevinAgentAdapter implements AgentAdapter {
  readonly name = "devin";
  readonly roles = ["plan", "implement"] as const;
  readonly #env: NodeJS.ProcessEnv;
  readonly #base: string;
  readonly #poll: number;
  constructor(readonly options: DevinAdapterOptions = {}) {
    this.#env = { ...(options.env ?? process.env) };
    const url = new URL(options.baseUrl ?? "https://api.devin.ai");
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol !== "https:" &&
        !(
          url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
        ))
    )
      throw new TypeError("Devin baseUrl requires HTTPS (or loopback HTTP)");
    this.#base = url.href.replace(/\/$/, "");
    this.#poll = options.pollIntervalMs ?? 2000;
    if (!Number.isSafeInteger(this.#poll) || this.#poll < 1)
      throw new TypeError("pollIntervalMs must be a positive integer");
    if (
      options.maxAcuLimit !== undefined &&
      (!Number.isSafeInteger(options.maxAcuLimit) || options.maxAcuLimit < 1)
    )
      throw new TypeError("maxAcuLimit must be a positive integer");
  }

  async run(options: RunOptions): Promise<RunResult> {
    if (!this.options.experimental)
      throw new Error(
        "Devin requires experimental: true / --experimental-devin",
      );
    if (
      !options.role ||
      !this.roles.includes(options.role as "plan" | "implement") ||
      options.allowBash
    )
      throw new Error(
        "Devin supports explicit plan and implement roles only; never verification",
      );
    if (options.role === "implement" && options.permissions === "read-only")
      throw new Error(
        "Devin implementation requires workspace-write permissions",
      );
    const env = { ...this.#env, ...options.env };
    const key = env.DEVIN_API_KEY?.trim();
    if (!key) throw new Error("Devin auth-missing: set DEVIN_API_KEY");
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs >= 2 ** 31
    )
      throw new TypeError("timeoutMs must be a positive integer below 2^31");
    const controller = new AbortController();
    const abort = () => controller.abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) controller.abort();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    let sessionId: string | undefined;
    const request = async (path: string, init: RequestInit = {}) => {
      const response = await fetch(`${this.#base}/v1/sessions${path}`, {
        ...init,
        redirect: "error",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
      });
      if (!response.ok) {
        // Never copy response bodies, which may echo credentials or task content.
        throw new Error(
          `Devin HTTP ${response.status}${response.status === 429 ? " rate limit" : response.status === 402 ? " quota exceeded" : ""}`,
        );
      }
      return object(await response.json());
    };
    const result: RunResult = {
      exitCode: 1,
      changedFiles: [],
      finalMessage: "",
      stdoutTail: "",
      stderrTail: "",
      timedOut: false,
    };
    try {
      const prompt = `${options.prompt}\n\nAgentHead role: ${options.role}. Work in your configured remote repository. ${options.role === "plan" ? "Return a plan only; do not change files." : "Return the complete unified git diff against the starting revision in structured_output.patch. Include new files. Do not commit or open a PR."} Return your explanation in structured_output.message.`;
      if (prompt.length > 30_000)
        throw new Error(
          "Devin prompt exceeds the public API's 30000 character limit",
        );
      const created = await request("", {
        method: "POST",
        body: JSON.stringify({
          prompt,
          ...(this.options.maxAcuLimit
            ? { max_acu_limit: this.options.maxAcuLimit }
            : {}),
          structured_output_schema: {
            type: "object",
            properties: {
              message: { type: "string" },
              patch: { type: "string" },
            },
            required: ["message"],
          },
        }),
      });
      if (typeof created?.session_id !== "string" || !created.session_id.trim())
        throw new Error("Devin returned no session_id");
      sessionId = created.session_id;
      for (;;) {
        const session = await request(`/${encodeURIComponent(sessionId)}`);
        if (session?.status_enum === "finished") {
          const output = object(session.structured_output);
          if (typeof output?.message !== "string" || !output.message.trim())
            throw new Error("Devin finished without structured_output.message");
          result.finalMessage = scrubFinalMessage(output.message, env, [key]);
          if (options.role === "implement") {
            if (typeof output.patch !== "string" || !output.patch.trim())
              throw new Error(
                "Devin finished without a patch to apply locally",
              );
            // Numstat reports rename destinations only. Require delete/add for
            // moves so a patch cannot hide a protected source behind a safe name.
            if (
              /^(?:rename|copy) (?:from|to) /m.test(output.patch) ||
              /^GIT binary patch$/m.test(output.patch)
            )
              throw new Error(
                "Devin patches must use text changes and delete/add for moves",
              );
            for (const [, before, after] of output.patch.matchAll(
              /^--- (.+)\n\+\+\+ (.+)$/gm,
            )) {
              if (
                before !== "/dev/null" &&
                after !== "/dev/null" &&
                before!.replace(/^("?)[ab]\//, "$1") !==
                  after!.replace(/^("?)[ab]\//, "$1")
              )
                throw new Error(
                  "Devin patch has mismatched source and destination paths",
                );
            }
            const apply = async (args: string[]) => {
              const child = exec("git", ["apply", ...args, "-"], {
                cwd: options.cwd,
                signal: controller.signal,
                maxBuffer: 4 * 1024 * 1024,
              });
              child.child.stdin?.on("error", () => {});
              child.child.stdin?.end(output.patch as string);
              return child;
            };
            const { stdout } = await apply(["--numstat", "-z"]);
            const paths = stdout
              .split("\0")
              .filter(Boolean)
              .map((line) => line.split("\t").slice(2).join("\t"));
            if (
              !paths.length ||
              paths.some(
                (path) =>
                  !path ||
                  path
                    .replaceAll("\\", "/")
                    .split("/")
                    .some((part) =>
                      [".git", ".agenthead", ".."].includes(part.toLowerCase()),
                    ),
              )
            )
              throw new Error(
                "Devin patch includes protected or invalid paths",
              );
            await apply(["--check"]);
            await apply([]);
            result.changedFiles = paths;
          }
          result.exitCode = 0;
          break;
        }
        if (["blocked", "expired"].includes(String(session?.status_enum)))
          throw new Error(`Devin session ${session!.status_enum}`);
        if (!session || typeof session.status_enum !== "string")
          throw new Error("Devin returned no status_enum");
        await delay(this.#poll, undefined, { signal: controller.signal });
      }
    } catch (error) {
      result.stderrTail = scrubFinalMessage(
        error instanceof Error ? error.message : "Devin failed",
        env,
        [key],
      );
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      result.timedOut = timedOut;
      if (result.exitCode !== 0 && sessionId) {
        // Termination is best-effort and has a separate bound after cancellation.
        try {
          const stopped = await fetch(
            `${this.#base}/v1/sessions/${encodeURIComponent(sessionId)}`,
            {
              method: "DELETE",
              redirect: "error",
              headers: { Authorization: `Bearer ${key}` },
              signal: AbortSignal.timeout(5000),
            },
          );
          if (!stopped.ok)
            result.stderrTail +=
              "\nRemote session termination could not be confirmed.";
        } catch {
          result.stderrTail +=
            "\nRemote session termination could not be confirmed.";
        }
      }
    }
    return result;
  }
}
