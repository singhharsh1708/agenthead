import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  CodexAgentAdapter,
  ClaudeAgentAdapter,
  copyCodexAuth,
  executable,
  runTask,
  BENCH_IMPLEMENT_RESERVE,
  DEFAULT_BUDGET_TOKENS,
  DEFAULT_MAX_ROUNDS,
  type AgentAdapter as NativeAdapter,
  type ReproSummary,
  type RunAttempt,
  type RunOptions,
  type RunSummary,
} from "@agenthead/conductor";
import { renderTaskPrompt } from "./agent-context.js";
import { calculateCost, type Usage } from "./pricing.js";
import {
  benchRoute,
  roles,
  ROUTED_DEFAULT_TIMEOUT_MS,
  validateRoutedConfig,
} from "./routing-config.js";
import {
  AgentTimeoutError,
  AgentBudgetError,
  StopRunError,
  type AgentAdapter,
  type AttemptContext,
  type AgentUsage,
} from "./runner.js";

export interface RoutedTelemetry {
  status: RunSummary["status"];
  reason: string;
  fixRounds: number;
  /** Implementation/review rounds, including the initial one when it ran. */
  rounds: number;
  tokensByRole: Record<"plan" | "implement" | "verify", number>;
  estimatedUsage: boolean;
  /** Characters of the plan text; the plan itself is not stored. Absent in older reports. */
  planChars?: number;
  /** Set when the plan spent more than its share and the budget was raised for the rest. */
  planOverdraft?: RunSummary["planOverdraft"];
  verification: "independent" | "self";
  /** Present only when the run required a reproduction test. */
  repro?: ReproSummary;
  /** Present when a call's output named grading-only data (see RunConfig.leakGuard). */
  contamination?: string[];
  calls: (RunAttempt & { cost: number; wallTimeMs: number })[];
}

/** Fresh login-only Codex homes, sharing neither conversations nor personal config. */
function nativeCodex(): NativeAdapter {
  const binary = executable(process.env.AGENTHEAD_BENCH_CODEX_BIN || "codex");
  const mcp = executable(
    process.env.AGENTHEAD_BENCH_MCP_BIN || "agenthead-mcp",
  );
  return {
    name: "codex",
    async run(options) {
      // These overrides are supplied by the benchmark, never by task content.
      const {
        AGENTHEAD_BENCH_STORE: store,
        AGENTHEAD_BENCH_CONTEXT: context,
        ...env
      } = options.env ?? {};
      const home = await mkdtemp(join(dirname(store!), "codex-role-"));
      let auth: Awaited<ReturnType<typeof copyCodexAuth>> | undefined;
      try {
        try {
          auth = await copyCodexAuth(home, { ...process.env, ...env });
        } catch {
          throw new StopRunError(
            "Routed Codex requires file-backed credentials; run codex login before benchmarking",
          );
        }
        if (context === "agenthead") {
          await writeFile(
            join(home, "config.toml"),
            `[mcp_servers.agenthead]\ncommand = ${JSON.stringify(mcp)}\nargs = ${JSON.stringify([store])}\n`,
          );
        }
        return await new CodexAgentAdapter({ binary, env: auth.env }).run({
          ...options,
          env: auth.env,
          // The home is this call's own and is deleted below: keep its session
          // log so a call cut off by its timeout still has its usage read.
          recordSession: true,
        });
      } finally {
        try {
          await auth?.preserve().catch(() => {
            throw new StopRunError(
              "Cannot preserve refreshed Codex credentials",
            );
          });
        } finally {
          await rm(home, { recursive: true, force: true, maxRetries: 10 });
        }
      }
    },
  };
}

/**
 * Permission deny rules that keep Claude's file tools out of these directories:
 * Read (which Grep and Glob follow), Edit and Write, for each path and below it.
 * An absolute path starts with `//` in Claude Code's rule syntax.
 */
export function rulePath(path: string): string {
  // Claude Code matches Windows paths in POSIX form: C:\Users\a -> /c/Users/a.
  const drive = /^([A-Za-z]):[\\/]/.exec(path);
  const posix = drive
    ? `/${drive[1]!.toLowerCase()}/${path.slice(3).replace(/\\/g, "/")}`
    : path.replace(/\\/g, "/");
  return posix.startsWith("/") ? `/${posix}` : posix;
}

export function denyRules(paths: readonly string[]): string[] {
  return paths.flatMap((path) => {
    const rule = rulePath(path);
    return ["Read", "Grep", "Glob", "Edit", "Write"].flatMap((tool) => [
      `${tool}(${rule})`,
      `${tool}(${rule.replace(/\/+$/, "")}/**)`,
    ]);
  });
}

/** Add deny rules to the argv, merging into a --settings JSON that is already there. */
export function withDenyRules(args: string[], paths: readonly string[]): void {
  if (paths.length === 0) return;
  const rules = denyRules(paths);
  const at = args.indexOf("--settings");
  if (at >= 0) {
    const settings = JSON.parse(args[at + 1]!) as {
      permissions?: { deny?: string[] };
    };
    settings.permissions = {
      ...settings.permissions,
      deny: [...(settings.permissions?.deny ?? []), ...rules],
    };
    args[at + 1] = JSON.stringify(settings);
  } else {
    args.push("--settings", JSON.stringify({ permissions: { deny: rules } }));
  }
}

/** Keep native authentication, but never resume sessions or inherit settings/MCP. */
function nativeClaude(denyPaths: () => readonly string[]): NativeAdapter {
  const binary = executable(process.env.AGENTHEAD_BENCH_CLAUDE_BIN || "claude");
  const mcp = executable(
    process.env.AGENTHEAD_BENCH_MCP_BIN || "agenthead-mcp",
  );
  return new (class extends ClaudeAgentAdapter {
    override args(options: RunOptions): string[] {
      // super supplies model/effort, non-persistence and the conductor's
      // fail-closed verifier sandbox settings (including its Bash fallback).
      const args = super.args(options);
      if (!args.includes("--setting-sources"))
        args.push("--setting-sources", "");
      withDenyRules(args, denyPaths());
      const store = options.env?.AGENTHEAD_BENCH_STORE;
      const agenthead = options.env?.AGENTHEAD_BENCH_CONTEXT === "agenthead";
      args.push(
        "--session-id",
        randomUUID(),
        "--strict-mcp-config",
        "--mcp-config",
        JSON.stringify({
          mcpServers: agenthead
            ? { agenthead: { command: mcp, args: [store] } }
            : {},
        }),
      );
      return args;
    }
  })({ binary });
}

export class RoutedAgentAdapter implements AgentAdapter {
  readonly #adapters: readonly NativeAdapter[];
  #deny: readonly string[] = [];
  constructor(
    readonly name: "team" | "single",
    adapters?: readonly NativeAdapter[],
    readonly signal?: AbortSignal,
  ) {
    // Library callers can still replace the native executors with other/fake adapters.
    this.#adapters = adapters ?? [
      nativeCodex(),
      nativeClaude(() => this.#deny),
    ];
  }

  async run(
    task: Readonly<{ id: string; prompt: string }>,
    context: AttemptContext,
  ): Promise<AgentUsage> {
    const config = context.config;
    validateRoutedConfig(config);
    this.#deny = config.leakGuard?.paths ?? [];
    const contamination: string[] = [];
    const routing = config.routing!;
    const agentNames = new Set(
      this.#adapters.map((adapter) =>
        adapter.name === "claude" ? "claude-code" : adapter.name,
      ),
    );
    for (const role of roles) {
      if (!agentNames.has(routing[role].agent))
        throw new StopRunError(
          `No adapter for routed agent '${routing[role].agent}'`,
        );
    }
    if (
      roles.some((role) => routing[role].agent === "codex") &&
      (await access(join(context.workspace, ".codex")).then(
        () => true,
        () => false,
      ))
    )
      throw new StopRunError(
        "Codex benchmark fixtures must not contain .codex configuration",
      );

    // Conductor snapshots and disposable reviews require a Git repository. Never
    // carry fixture remotes, hooks or local config into a benchmark workspace.
    await rm(join(context.workspace, ".git"), {
      recursive: true,
      force: true,
      maxRetries: 10,
    });
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: context.workspace, stdio: "pipe" });
    git("init", "--quiet", "--template=");
    git("add", "--all");
    git(
      "-c",
      "user.name=AgentHead benchmark",
      "-c",
      "user.email=bench@localhost",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "Benchmark fixture",
    );
    const start = performance.now();
    const timeout = config.attemptTimeoutMs ?? ROUTED_DEFAULT_TIMEOUT_MS;
    let timedOut = false;
    let callTimedOut = false;
    let fatal: StopRunError | undefined;
    const times: number[] = [];
    const thisSignal = this.signal;
    const adapters = this.#adapters.map((adapter): NativeAdapter => ({
      name: adapter.name,
      async run(options) {
        const before = performance.now();
        try {
          if (thisSignal?.aborted)
            throw new StopRunError("Routed benchmark interrupted");
          const remaining = Math.floor(timeout - (before - start));
          if (remaining <= 0) {
            timedOut = true;
            throw new AgentTimeoutError(
              "Routed attempt wall-time limit reached",
            );
          }
          const result = await adapter.run({
            ...options,
            signal: thisSignal,
            timeoutMs: Math.min(options.timeoutMs ?? remaining, remaining),
            permissions:
              config.permissions === "read-only"
                ? "read-only"
                : options.permissions,
            env: {
              ...options.env,
              ...context.agentEnv,
              AGENTHEAD_BENCH_STORE: dirname(context.workspace),
              AGENTHEAD_BENCH_CONTEXT: context.configuration,
            },
          });
          callTimedOut ||= result.timedOut;
          if (config.leakGuard) {
            // Final text and both output tails are all this adapter keeps of a call.
            const seen = [
              result.finalMessage,
              result.stdoutTail,
              result.stderrTail,
            ].join("\n");
            for (const secret of [
              config.leakGuard.canary,
              ...config.leakGuard.paths,
            ])
              if (secret && seen.includes(secret))
                contamination.push(
                  `${options.role ?? "agent"} output names ${secret === config.leakGuard.canary ? "the canary" : "a grading path"}`,
                );
          }
          return result;
        } catch (error) {
          if (error instanceof StopRunError) fatal = error;
          throw error;
        } finally {
          times.push(performance.now() - before);
        }
      },
    }));
    const summary = await runTask(
      {
        task: renderTaskPrompt(task.prompt, context),
        cwd: context.workspace,
        budgetTokens: config.budgetTokens ?? DEFAULT_BUDGET_TOKENS,
        maxRounds: config.maxRounds ?? DEFAULT_MAX_ROUNDS,
        // The benchmarks, unlike a user's run, keep half the budget for
        // implementation: a plan alone must not decide an attempt.
        implementReserve: BENCH_IMPLEMENT_RESERVE,
        ...(config.roleTimeoutsMs
          ? { roleTimeoutsMs: config.roleTimeoutsMs }
          : {}),
        ...(config.repro ? { repro: config.repro } : {}),
      },
      {
        adapters,
        store: context.store,
        routingConfig: {},
        routeTask: (input) =>
          benchRoute(input, routing, this.name === "single"),
        verificationMode: this.name === "single" ? "self" : "independent",
      },
    );
    const calls = summary.attempts.map((call, index) => ({
      ...call,
      cost: calculateCost(call.usage, config.pricing![call.model]!),
      wallTimeMs: times[index] ?? 0,
    }));
    const conductor: RoutedTelemetry = {
      status: summary.status,
      reason: summary.reason,
      fixRounds: summary.fixRounds,
      rounds: new Set(
        calls
          .filter((call) => call.role === "implement")
          .map((call) => call.round),
      ).size,
      tokensByRole: Object.fromEntries(
        roles.map((role) => [
          role,
          calls
            .filter((call) => call.role === role)
            .reduce((sum, call) => sum + call.tokens, 0),
        ]),
      ) as RoutedTelemetry["tokensByRole"],
      estimatedUsage: summary.estimatedUsage,
      planChars: summary.planChars,
      ...(summary.planOverdraft
        ? { planOverdraft: summary.planOverdraft }
        : {}),
      verification: this.name === "single" ? "self" : "independent",
      ...(summary.repro ? { repro: summary.repro } : {}),
      ...(contamination.length ? { contamination } : {}),
      calls,
    };
    const usage: Usage = {
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    };
    for (const call of calls) {
      usage.inputTokens += call.usage.inputTokens;
      usage.outputTokens += call.usage.outputTokens;
      usage.cachedTokens += call.usage.cachedTokens;
      usage.cacheWriteTokens! += call.usage.cacheWriteTokens;
      usage.reasoningTokens! += call.usage.reasoningTokens ?? 0;
    }
    const result = { ...usage, conductor };
    // Preserve usage even when a failed call prevents completion. BLOCK remains
    // a review outcome: only the runner's hidden scoring check decides success.
    if (
      fatal ||
      timedOut ||
      summary.status === "failed" ||
      summary.status === "budget" ||
      summary.status === "unverified_patch"
    ) {
      await context.finish(result);
      if (fatal) throw fatal;
      if (timedOut)
        throw new AgentTimeoutError("Routed attempt wall-time limit reached");
      // A patch the implementer left when it timed out: the attempt is a
      // timeout, and the telemetry's status keeps it apart from a failure.
      if (
        summary.status === "unverified_patch" ||
        (summary.status === "failed" && callTimedOut)
      )
        throw new AgentTimeoutError(summary.reason);
      if (summary.status === "budget")
        throw new AgentBudgetError(summary.reason);
      throw new Error(`Conductor ${summary.status}: ${summary.reason}`);
    }
    return result;
  }
}
