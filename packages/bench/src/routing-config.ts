import {
  routeTask,
  validateRoutingConfig,
  type RoutingInput,
  type RoutingRole,
  type RoutingTarget,
} from "@agenthead/core";
import { validateAttemptLimits } from "./codex-config.js";
import { parsePricingTable, type PricingTable } from "./pricing.js";

export const roles = ["plan", "implement", "verify"] as const;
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
