import {
  independenceKey,
  routeTask,
  validateRoutingConfig,
  type RoutingInput,
  type RoutingRole,
  type RoutingTarget,
} from "@agenthead/core";
import { TASK_CALLS, type TaskCall } from "@agenthead/conductor";
import { validateAttemptLimits } from "./codex-config.js";
import { parsePricingTable, type PricingTable } from "./pricing.js";

export const roles = ["plan", "implement", "verify"] as const;
/**
 * The conductor calls that can receive the AgentHead pack text: the planner, the
 * first implement call, fix rounds (implement calls after a BLOCK) and the verifier.
 */
export type PackRole = TaskCall;
export const PACK_ROLES: readonly PackRole[] = TASK_CALLS;
/** What a routed AgentHead run sends the full pack to; the other calls get a short summary. */
export const DEFAULT_PACK_ROLES: readonly PackRole[] = ["plan", "implement"];

/** "plan,implement", repeated or comma-separated, or "all" for every call (the old behaviour). */
export function parsePackRoles(value: string): PackRole[] {
  const names = value
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (names.length === 1 && names[0] === "all") return [...PACK_ROLES];
  if (
    names.length === 0 ||
    names.some((name) => !PACK_ROLES.includes(name as PackRole))
  )
    throw new Error(
      `--pack-roles must be 'all' or a comma-separated list of ${PACK_ROLES.join(", ")}`,
    );
  return PACK_ROLES.filter((role) => names.includes(role));
}

export type VerifierSandboxSetting = "on" | "off";
export function parseVerifierSandbox(value: string): VerifierSandboxSetting {
  if (value !== "on" && value !== "off")
    throw new Error("--verifier-sandbox must be on or off");
  return value;
}
export const ROUTED_DEFAULT_TIMEOUT_MS = 1_800_000;
export const ROUTED_MAX_TIMEOUT_MS = 3_600_000;
/** A fixed role assignment, independent of task classification. No implicit fallback. */
export type BenchRouting = Record<RoutingRole, RoutingTarget>;
export const isRoutedAgent = (agent: string) =>
  agent === "team" || agent === "single";
const same = (a: RoutingTarget, b: RoutingTarget) =>
  a.agent === b.agent &&
  a.model === b.model &&
  (a.provider ?? null) === (b.provider ?? null);

export function parseBenchRouting(value: unknown): BenchRouting {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !roles.includes(key as RoutingRole))
  )
    throw new Error(
      "Benchmark routing must contain only plan, implement and verify targets",
    );
  const routing = value as BenchRouting;
  // Reuse core's target validation, including the verifier effort constraint.
  validateRoutingConfig({
    classes: {
      feature: Object.fromEntries(roles.map((role) => [role, [routing[role]]])),
    },
  });
  return Object.fromEntries(
    roles.map((role) => [role, { ...routing[role] }]),
  ) as BenchRouting;
}

export function validateRoutedConfig(config: {
  agent: string;
  routing?: BenchRouting;
  pricing?: Readonly<PricingTable>;
  attemptTimeoutMs?: number;
  maxAttempts?: number;
  budgetTokens?: number;
  maxRounds?: number;
  roleTimeoutsMs?: Partial<Record<RoutingRole, number>>;
  repro?: unknown;
  stopOnPass?: boolean;
  editTool?: boolean;
  prefixCache?: boolean;
  fakeRecover?: boolean;
  packRoles?: readonly string[];
  verifierSandbox?: string;
  implementerBash?: boolean;
  bashAllow?: readonly string[];
}): void {
  const routing = parseBenchRouting(config.routing);
  if (
    config.agent === "single" &&
    roles.some((role) => !same(routing[role], routing.implement))
  )
    throw new Error(
      "Single routing must use the same agent and model for every role (self-verification)",
    );
  // Independence, not identity: the same local weights through another agent
  // or server are the same reviewer.
  if (
    config.agent === "team" &&
    independenceKey(routing.implement) === independenceKey(routing.verify)
  )
    throw new Error(
      "Team routing requires a different agent or model for verification (a local model counts by model name alone)",
    );
  const pricing = parsePricingTable(config.pricing);
  for (const role of roles) {
    const rates = pricing[routing[role].model];
    if (!rates)
      throw new Error(`Missing pricing for model '${routing[role].model}'`);
    // A local model bills nothing, and its report column needs a cloud rate to
    // price its tokens against: both must be written down, never assumed.
    if (
      routing[role].provider &&
      (rates.input !== 0 ||
        rates.output !== 0 ||
        rates.cached !== 0 ||
        !rates.reference)
    )
      throw new Error(
        `Local model '${routing[role].model}' needs a pricing entry with zero input, output and cached rates and a reference cloud rate (see bench-results/prices/local-qwen3.8.json)`,
      );
  }
  validateAttemptLimits(config, ROUTED_MAX_TIMEOUT_MS, "Routed");
  if (
    config.budgetTokens !== undefined &&
    (!Number.isSafeInteger(config.budgetTokens) || config.budgetTokens < 1)
  )
    throw new Error("Token budget must be a positive safe integer");
  if (config.roleTimeoutsMs !== undefined)
    // Core's own rule: known roles only, positive whole milliseconds below 2^31.
    validateRoutingConfig({ roleTimeoutsMs: config.roleTimeoutsMs });
  if (
    config.maxRounds !== undefined &&
    (!Number.isSafeInteger(config.maxRounds) ||
      config.maxRounds < 0 ||
      config.maxRounds > 2)
  )
    throw new Error("Max rounds must be an integer from 0 to 2");
  if (config.repro !== undefined && config.agent !== "team")
    throw new Error(
      "A required repro needs --agent team: single verifies itself",
    );
  if (
    config.packRoles !== undefined &&
    (!Array.isArray(config.packRoles) ||
      config.packRoles.length === 0 ||
      config.packRoles.some((role) => !PACK_ROLES.includes(role as PackRole)))
  )
    throw new Error(
      `packRoles must be a non-empty list of ${PACK_ROLES.join(", ")}`,
    );
  if (
    config.verifierSandbox !== undefined &&
    config.verifierSandbox !== "on" &&
    config.verifierSandbox !== "off"
  )
    throw new Error("verifierSandbox must be on or off");
  if (config.implementerBash && !config.bashAllow?.length)
    throw new Error(
      "implementerBash needs bashAllow: the implementer's Bash is limited to those commands",
    );
  if (
    config.bashAllow !== undefined &&
    (!Array.isArray(config.bashAllow) ||
      config.bashAllow.some((rule) => typeof rule !== "string" || !rule.trim()))
  )
    throw new Error("bashAllow must be a list of non-empty rule patterns");
  if (
    config.implementerBash &&
    config.verifierSandbox !== "off" &&
    roles.some((role) => routing[role].agent === "claude-code")
  )
    throw new Error(
      "Running Bash in the implementer (--image-exec) needs --verifier-sandbox off: Claude Code's sandbox cannot reach Docker",
    );
  if (
    config.stopOnPass ||
    config.editTool ||
    config.prefixCache ||
    config.fakeRecover
  )
    throw new Error(
      "stopOnPass, editTool, prefixCache and fakeRecover are not routed benchmark options",
    );
}

/**
 * `--image-exec` has agents run commands through Docker from their own Bash. Only
 * Claude Code roles can, and only with its sandbox off (the sandbox cannot reach
 * the Docker socket). Codex's workspace-write sandbox is not expected to either,
 * so a routing with a Codex role is refused rather than given a prompt line that
 * cannot work.
 */
export function validateImageExec(config: {
  routing?: BenchRouting;
  verifierSandbox?: string;
}): void {
  if (process.platform === "win32")
    throw new Error(
      "--image-exec runs a bash wrapper around Docker and is supported on Linux and macOS runners only",
    );
  const routing = parseBenchRouting(config.routing);
  const other = roles.filter((role) => routing[role].agent !== "claude-code");
  if (other.length)
    throw new Error(
      `--image-exec runs commands through Docker from the agents' Bash, which only Claude Code roles can do here; the routing has non-Claude roles (${other.join(", ")}). Use a Claude-only routing, or drop --image-exec`,
    );
  if (config.verifierSandbox !== "off")
    throw new Error(
      "--image-exec needs --verifier-sandbox off: Claude Code's sandbox cannot reach Docker",
    );
}

/** The Bash policy a run used, in a sentence, for run.json and the report header. */
export function toolPolicy(options: {
  verifierSandbox?: string;
  imageExec: boolean;
}): string {
  if (options.verifierSandbox !== "off")
    return "Claude verifier Bash: Claude Code sandbox (no network, writes limited to its copy); implementer: no Bash.";
  const rules =
    "network and container commands (curl, wget, pip, uv, docker, git fetch and similar) denied by rule; the rules match command text and are not a sandbox, on a disposable runner";
  return options.imageExec
    ? `implementer and verifier Bash: the run-in-image wrapper plus Claude Code's built-in read-only commands only; ${rules}.`
    : `verifier Bash: unsandboxed, any command not denied; ${rules}; implementer: no Bash.`;
}

export function benchRoute(
  input: RoutingInput,
  routing: BenchRouting,
  self: boolean,
) {
  if (self)
    return roles.map((role) => ({
      ...routing[role],
      role,
      reason: "Single-model benchmark control: fresh self-verification",
      fallbacks: [],
    }));
  const decisions = routeTask(input, {
    profiles: {
      small: [routing.plan],
      coding: [routing.implement],
      strongest: [routing.verify],
    },
    classes: {
      [input.taskClass]: Object.fromEntries(
        roles.map((role) => [role, [routing[role]]]),
      ),
    },
  });
  // The experiment measures exactly these assignments; never substitute a model.
  return decisions.map((decision) => ({ ...decision, fallbacks: [] }));
}
