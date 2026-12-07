import {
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
  a.agent === b.agent && a.model === b.model;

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
}): void {
  const routing = parseBenchRouting(config.routing);
  if (
    config.agent === "single" &&
    roles.some((role) => !same(routing[role], routing.implement))
  )
    throw new Error(
      "Single routing must use the same agent and model for every role (self-verification)",
    );
  if (config.agent === "team" && same(routing.implement, routing.verify))
    throw new Error(
      "Team routing requires a different agent or model for verification",
    );
  const pricing = parsePricingTable(config.pricing);
  for (const role of roles) {
    if (!pricing[routing[role].model])
      throw new Error(`Missing pricing for model '${routing[role].model}'`);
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
