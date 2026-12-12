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
  VERIFIER_BLIND_LIMIT,
  verifierCouldNotRunCommands,
  DEFAULT_BUDGET_TOKENS,
  DEFAULT_MAX_ROUNDS,
  type AgentAdapter as NativeAdapter,
  type LocalModelManager,
  type ReproSummary,
  type RunAttempt,
  type RunOptions,
  type RunSummary,
} from "@agenthead/conductor";
import { packRecord, type PackRecord } from "./context.js";
import { effectivePackSize } from "./runner.js";
import { renderTaskPrompt, sentPack } from "./agent-context.js";
import { calculateCost, equivalentCost, type Usage } from "./pricing.js";
import {
  benchRoute,
  DEFAULT_PACK_ROLES,
  PACK_ROLES,
  roles,
  ROUTED_DEFAULT_TIMEOUT_MS,
  validateRoutedConfig,
} from "./routing-config.js";
import {
  AgentTimeoutError,
  AgentBudgetError,
  InfraError,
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
  /** Whether the Claude verifier ran inside Claude Code's sandbox. Absent in older reports (on). */
  verifierSandbox?: "on" | "off";
  /**
   * The calls that were sent the full pack text; the others got a short summary.
   * Present only when a pack was sent and not every call got it. Each call also
   * says which it got, in `fullTask`.
   */
  packRoles?: string[];
  /** Set when the run stopped because the verifier could not run commands: not a BLOCK. */
  infra?: {
    kind: "verifier_cannot_run_commands";
    calls: number;
    detail: string;
  };
  /** Protection audit; absent in reports from older conductor versions. */
  protection?: RunSummary["protection"];
  /** Present only when the run required a reproduction test. */
  repro?: ReproSummary;
  checkPolicy?: RunSummary["checkPolicy"];
  executedChecks?: RunSummary["executedChecks"];
  /** Present when a call's output named grading-only data (see RunConfig.leakGuard). */
  contamination?: string[];
  repacks?: RunSummary["repacks"];
  repackFallback?: RunSummary["repackFallback"];
  /** The context sent after plan retrieval; pack remains the initial context. */
  implementationPack?: PackRecord;
  calls: (RunAttempt & {
    cost: number;
    /** A local call's tokens at the pricing file's reference cloud rate; its own cost is 0. */
    equivalentCost?: number;
    wallTimeMs: number;
    /** The verifier could not run commands in this call (see infra). */
    infra?: "verifier_cannot_run_commands";
  })[];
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
        if (options.provider) {
          // A local model needs no OpenAI login: a Codex home of its own with
          // nothing copied into it, so no credential can reach the local server.
          const local = { ...process.env, ...env, CODEX_HOME: home };
          if (context === "agenthead")
            await writeFile(
              join(home, "config.toml"),
              `[mcp_servers.agenthead]\ncommand = ${JSON.stringify(mcp)}\nargs = ${JSON.stringify([store])}\n`,
            );
          return await new CodexAgentAdapter({ binary, env: local }).run({
            ...options,
            env: local,
            recordSession: true,
          });
        }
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

/** Drop trailing slashes without a regex (linear time on any input). */
function trimTrailingSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && path[end - 1] === "/") end--;
  return path.slice(0, end);
}

export function denyRules(
  paths: readonly string[],
  /**
   * Also deny Bash commands that name the path. Only for a verifier running
   * without Claude Code's sandbox, which is what keeps Bash out of the paths
   * otherwise. Best effort: it matches the command text, not what it reads.
   */
  bash = false,
): string[] {
  return paths.flatMap((path) => {
    const rule = rulePath(path);
    return [
      ...["Read", "Grep", "Glob", "Edit", "Write"].flatMap((tool) => [
        `${tool}(${rule})`,
        `${tool}(${trimTrailingSlashes(rule)}/**)`,
      ]),
      ...(bash && !/[()*]/.test(path)
        ? [`Bash(*${trimTrailingSlashes(path)}*)`]
        : []),
    ];
  });
}

/** Add deny rules to the argv, merging into a --settings JSON that is already there. */
export function withDenyRules(
  args: string[],
  paths: readonly string[],
  bash = false,
): void {
  if (paths.length === 0) return;
  const rules = denyRules(paths, bash);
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

/**
 * Keep native authentication, but never inherit settings/MCP. Sessions are
 * fresh and non-persistent unless the conductor asks to keep one (keepSession)
 * and then resume it by id, for the implementer's fix rounds.
 */
export function nativeClaude(
  denyPaths: () => readonly string[],
): NativeAdapter {
  const binary = executable(process.env.AGENTHEAD_BENCH_CLAUDE_BIN || "claude");
  const mcp = executable(
    process.env.AGENTHEAD_BENCH_MCP_BIN || "agenthead-mcp",
  );
  return new (class extends ClaudeAgentAdapter {
    override args(options: RunOptions): string[] {
      // super supplies model/effort, non-persistence and the conductor's
      // fail-closed verifier sandbox settings (including its Bash fallback).
      const args = super.args(options);
      const sources = args.indexOf("--setting-sources");
      // The benchmark reads no settings at all, even the project's: a local
      // call's default of project,local is narrowed to none.
      if (sources < 0) args.push("--setting-sources", "");
      else args[sources + 1] = "";
      withDenyRules(
        args,
        denyPaths(),
        options.verifierSandbox === "off" && options.allowBash === true,
      );
      const store = options.env?.AGENTHEAD_BENCH_STORE;
      const agenthead = options.env?.AGENTHEAD_BENCH_CONTEXT === "agenthead";
      // A resumed call continues the session it names; a new id would fork it.
      if (!options.resume) args.push("--session-id", randomUUID());
      args.push(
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
  // Verify calls over the whole run, to tell a verifier that cannot run commands
  // (a broken sandbox) from one that ran them and found a defect: only the first
  // calls count, and one that ran anything ends the watch.
  #verifierWatch = { calls: 0, blind: 0, settled: false };
  constructor(
    readonly name: "team" | "single",
    adapters?: readonly NativeAdapter[],
    readonly signal?: AbortSignal,
    /** Replaces the local-model manager built from the machine's RAM (tests, custom limits). */
    readonly localModels?: LocalModelManager,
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
    const blindCalls: number[] = [];
    const watch = this.#verifierWatch;
    const verifierSandbox = config.verifierSandbox ?? "on";
    const thisSignal = this.signal;
    const adapters = this.#adapters.map((adapter): NativeAdapter => ({
      name: adapter.name,
      ...(adapter.resumable ? { resumable: true as const } : {}),
      async run(options) {
        const before = performance.now();
        try {
          if (thisSignal?.aborted)
            throw new StopRunError("Routed benchmark interrupted");
          // The verifier is blind: nothing after its last call can be trusted.
          if (fatal instanceof InfraError) throw fatal;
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
            ...(config.verifierSandbox
              ? { verifierSandbox: config.verifierSandbox }
              : {}),
            // Only with the sandbox off: the adapter then runs Bash unsandboxed,
            // limited to bashAllow when it is given.
            ...(config.implementerBash && options.role === "implement"
              ? { allowBash: true }
              : {}),
            ...(config.bashAllow ? { bashAllow: config.bashAllow } : {}),
            env: {
              ...options.env,
              ...context.agentEnv,
              AGENTHEAD_BENCH_STORE: dirname(context.workspace),
              AGENTHEAD_BENCH_CONTEXT: context.configuration,
            },
          });
          callTimedOut ||= result.timedOut;
          if (result.resumeEvent && config.resumeEventPath)
            // The first one only: "wx" leaves an existing file alone.
            await writeFile(
              config.resumeEventPath,
              JSON.stringify(
                {
                  model: options.model,
                  effort: options.effort,
                  role: options.role,
                  event: result.resumeEvent,
                },
                null,
                2,
              ) + "\n",
              { flag: "wx" },
            ).catch((error: NodeJS.ErrnoException) => {
              if (error.code !== "EEXIST") throw error;
            });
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
          if (options.role === "verify" && !watch.settled) {
            watch.calls++;
            if (verifierCouldNotRunCommands(result)) {
              watch.blind++;
              blindCalls.push(times.length);
              if (watch.blind >= VERIFIER_BLIND_LIMIT)
                // The call's usage still counts; the next call stops the run.
                fatal = new InfraError(
                  `Infrastructure failure, not a BLOCK: the first ${watch.blind} verify calls could not run any command (verifier sandbox ${verifierSandbox}). Last verifier message: ${result.finalMessage.slice(0, 300).replace(/\s+/g, " ")}`,
                );
            } else watch.settled = true;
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
    const packRoles = context.config.packRoles ?? DEFAULT_PACK_ROLES;
    const nonce = randomUUID();
    // Plan retrieval can turn an initial noop into a pack. Prepare its short
    // variant too, so later calls still honour packRoles.
    const lean =
      (sentPack(context) !== undefined ||
        (config.repackAfterPlan && context.configuration === "agenthead")) &&
      PACK_ROLES.some((role) => !packRoles.includes(role));
    let implementationPack: PackRecord | undefined;
    const summary = await runTask(
      {
        ...(config.repackAfterPlan && context.configuration === "agenthead"
          ? {
              repackAfterPlan: true,
              repackIterations: config.repackIterations ?? 1,
            }
          : {}),
        promptOrder: config.promptOrder ?? "stable",
        sessionReuse: config.reuseSession === false ? "off" : "implement",
        task: renderTaskPrompt(task.prompt, context, { nonce }),
        ...(lean
          ? {
              shortTask: renderTaskPrompt(task.prompt, context, {
                nonce,
                packText: "summary",
              }),
              fullTaskCalls: packRoles,
            }
          : {}),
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
        ...(config.requiredChecks
          ? { requiredChecks: config.requiredChecks }
          : {}),
      },
      {
        adapters,
        ...(config.repackAfterPlan && context.configuration === "agenthead"
          ? {
              repack: async (plan: string) => {
                if (!context.repack)
                  throw new Error("Missing prepared repack provider");
                const next = await context.repack(plan);
                const updated = { ...context, pack: next.pack };
                implementationPack = packRecord(
                  next.pack,
                  next.pack.budget,
                  effectivePackSize(config),
                );
                return {
                  task: renderTaskPrompt(task.prompt, updated, { nonce }),
                  shortTask: renderTaskPrompt(task.prompt, updated, {
                    nonce,
                    packText: "summary",
                  }),
                  evidence: next.evidence,
                };
              },
            }
          : {}),
        store: context.store,
        routingConfig: {},
        ...(this.localModels ? { localModels: this.localModels } : {}),
        routeTask: (input) =>
          benchRoute(input, routing, this.name === "single"),
        verificationMode: this.name === "single" ? "self" : "independent",
      },
    );
    if (summary.repackFallback) implementationPack = undefined;
    const calls = summary.attempts.map((call, index) => ({
      ...call,
      cost: calculateCost(call.usage, config.pricing![call.model]!),
      ...(call.provider
        ? (() => {
            const equivalent = equivalentCost(
              call.usage,
              config.pricing![call.model]!,
            );
            return equivalent === undefined
              ? {}
              : { equivalentCost: equivalent };
          })()
        : {}),
      wallTimeMs: times[index] ?? 0,
      ...(blindCalls.includes(index)
        ? { infra: "verifier_cannot_run_commands" as const }
        : {}),
    }));
    const conductor: RoutedTelemetry = {
      status: summary.status,
      reason: summary.reason,
      protection: summary.protection,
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
      ...(summary.repacks
        ? { repacks: summary.repacks, implementationPack }
        : {}),
      ...(summary.repackFallback
        ? { repackFallback: summary.repackFallback }
        : {}),
      ...(summary.planOverdraft
        ? { planOverdraft: summary.planOverdraft }
        : {}),
      verification: this.name === "single" ? "self" : "independent",
      verifierSandbox,
      ...(lean ? { packRoles: [...packRoles] } : {}),
      ...(fatal instanceof InfraError
        ? {
            infra: {
              kind: "verifier_cannot_run_commands" as const,
              calls: watch.blind,
              detail: fatal.message,
            },
          }
        : {}),
      ...(summary.repro ? { repro: summary.repro } : {}),
      checkPolicy: summary.checkPolicy,
      executedChecks: summary.executedChecks,
      ...(contamination.length ? { contamination } : {}),
      calls,
    };
    const usage: Usage = {
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      cacheWriteTokensByTtl: { "5m": 0, "1h": 0, unknown: 0 },
    };
    for (const call of calls) {
      usage.inputTokens += call.usage.inputTokens;
      usage.outputTokens += call.usage.outputTokens;
      usage.cachedTokens += call.usage.cachedTokens;
      usage.cacheWriteTokens! += call.usage.cacheWriteTokens;
      for (const key of ["5m", "1h", "unknown"] as const)
        usage.cacheWriteTokensByTtl![key] +=
          call.usage.cacheWriteTokensByTtl?.[key] ??
          (key === "unknown" ? call.usage.cacheWriteTokens : 0);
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
