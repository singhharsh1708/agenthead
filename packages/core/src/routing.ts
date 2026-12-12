import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { TaskClass } from "./router.js";
import { WorkspaceBoundary } from "./workspace-boundary.js";

export type RoutingRole = "plan" | "implement" | "verify";
export type RoutingEffort = "low" | "medium" | "high" | "xhigh";
export type RoutingProfile = "small" | "coding" | "strongest";
export type ChangeSize = "tiny" | "small" | "medium" | "large";
export type ChangeRisk = "low" | "medium" | "high";

/** Local model servers a target can name. Both run on the user's machine. */
export const LOCAL_PROVIDERS = ["ollama", "lmstudio"] as const;
export type LocalProvider = (typeof LOCAL_PROVIDERS)[number];
/** Where each provider listens by default. */
export const LOCAL_PROVIDER_URLS: Readonly<Record<LocalProvider, string>> =
  Object.freeze({
    ollama: "http://localhost:11434",
    lmstudio: "http://localhost:1234",
  });
/** Agents that can drive a local model. Others have no local mode. */
export const LOCAL_AGENTS = ["codex", "claude-code"] as const;

export interface RoutingTarget {
  agent: string;
  model: string;
  effort: RoutingEffort;
  /** Run the model on this machine through this server, not a cloud API. */
  provider?: LocalProvider;
  /** The local server's address; loopback only. Needs provider. */
  baseUrl?: string;
}

export interface LocalSettings {
  /** Local calls running at once per server (default 1). */
  concurrency?: number;
  /** Context length assumed for the memory check, in tokens (default 32768). */
  contextTokens?: number;
  /** RAM the memory check assumes, in GiB (default: RAM, or this process's cgroup limit when lower). Set it when the server runs under a different limit. */
  memoryGb?: number;
  /** Memory kept free for the system, in GiB (default: a quarter of RAM, at least 6). */
  memoryMarginGb?: number;
  /** How long Ollama keeps a model loaded after a call, e.g. "30m" (default). */
  keepAlive?: string;
  /** Cloud model in the pricing table whose rates price local tokens as "equivalent cloud cost". */
  referenceModel?: string;
}

export const isLocalTarget = (
  target: Pick<RoutingTarget, "provider">,
): target is { provider: LocalProvider } => target.provider !== undefined;

export interface AvailableAgent {
  agent: string;
  /** Omission means available. Health is supplied by the caller, never probed. */
  status?: "available" | "unavailable" | "rate_limited";
  /** Omission allows every configured model for this agent; [] allows none. */
  models?: readonly string[];
  /** Supported execution roles; omission permits every role. */
  roles?: readonly RoutingRole[];
}

export interface RoutingConfig {
  /** Per-call timeouts by role, in milliseconds. */
  roleTimeoutsMs?: Partial<Record<RoutingRole, number>>;
  /** Limits and defaults for targets that name a local provider. */
  local?: LocalSettings;
  /** CLI inventory; routeTask's explicit agents input takes precedence. */
  agents?: readonly AvailableAgent[];
  /** Each supplied list replaces that profile's default list, in priority order. */
  profiles?: Partial<Record<RoutingProfile, readonly RoutingTarget[]>>;
  /** Role preferences are tried before the profile lists. */
  classes?: Partial<
    Record<TaskClass, Partial<Record<RoutingRole, readonly RoutingTarget[]>>>
  >;
}

export interface RoutingInput {
  task: string;
  taskClass: TaskClass;
  size?: ChangeSize;
  risk?: ChangeRisk;
  agents: readonly AvailableAgent[];
}

export interface RoutingChoice extends RoutingTarget {
  reason: string;
}

export interface RoutingDecision extends RoutingChoice {
  role: RoutingRole;
  fallbacks: RoutingChoice[];
}

// These are shipped configuration values, not inferred model capabilities.
export const DEFAULT_ROUTING_PROFILES: Readonly<
  Record<RoutingProfile, readonly Readonly<RoutingTarget>[]>
> = Object.freeze({
  small: Object.freeze([
    Object.freeze({
      agent: "claude-code",
      model: "claude-haiku-5-5",
      effort: "low",
    }),
    Object.freeze({ agent: "codex", model: "gpt-6.1-sol", effort: "low" }),
  ]),
  coding: Object.freeze([
    Object.freeze({
      agent: "claude-code",
      model: "claude-sonnet-5-5",
      effort: "high",
    }),
    Object.freeze({ agent: "codex", model: "gpt-6.1-sol", effort: "high" }),
  ]),
  strongest: Object.freeze([
    Object.freeze({ agent: "codex", model: "gpt-6.2-astra", effort: "xhigh" }),
    Object.freeze({
      agent: "claude-code",
      model: "claude-opus-5-5",
      effort: "high",
    }),
  ]),
});

export const DEFAULT_ROUTING_AGENTS: readonly Readonly<AvailableAgent>[] =
  Object.freeze([
    Object.freeze({ agent: "claude-code" }),
    Object.freeze({ agent: "codex" }),
  ]);

const roles: readonly RoutingRole[] = ["plan", "implement", "verify"];
const taskClasses: readonly TaskClass[] = [
  "question",
  "bug_fix",
  "feature",
  "architecture",
  "security_review",
  "learning",
  "refactor",
];
const profiles: readonly RoutingProfile[] = ["small", "coding", "strongest"];
const efforts: readonly RoutingEffort[] = ["low", "medium", "high", "xhigh"];
const sizes: readonly ChangeSize[] = ["tiny", "small", "medium", "large"];
const risks: readonly ChangeRisk[] = ["low", "medium", "high"];

function record(value: unknown, path: string): Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    throw new TypeError(`${path} must be a plain object`);
  }
  return value as Record<string, unknown>;
}

function keys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key))
      throw new TypeError(`${path}.${key}: unknown field`);
  }
}

function nonblank(value: unknown, path: string): void {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    throw new TypeError(`${path} must be a nonblank, trimmed string`);
  }
}

function oneOf(value: unknown, allowed: readonly string[], path: string): void {
  if (typeof value !== "string" || !allowed.includes(value)) {
    throw new TypeError(`${path} must be one of ${allowed.join(", ")}`);
  }
}

function validateAgents(value: unknown, path: string): void {
  if (!Array.isArray(value)) throw new TypeError(`${path} must be an array`);
  const seen = new Set<string>();
  for (const [index, item] of value.entries()) {
    const at = `${path}[${index}]`;
    const entry = record(item, at);
    keys(entry, ["agent", "status", "models", "roles"], at);
    nonblank(entry.agent, `${at}.agent`);
    if (seen.has((entry.agent as string).toLowerCase()))
      throw new TypeError(`${at}.agent: duplicate agent`);
    seen.add((entry.agent as string).toLowerCase());
    if (Object.hasOwn(entry, "status")) {
      oneOf(
        entry.status,
        ["available", "unavailable", "rate_limited"],
        `${at}.status`,
      );
    }
    if (Object.hasOwn(entry, "roles")) {
      if (!Array.isArray(entry.roles))
        throw new TypeError(`${at}.roles must be an array`);
      entry.roles.forEach((role, i) => oneOf(role, roles, `${at}.roles[${i}]`));
    }
    if (Object.hasOwn(entry, "models")) {
      if (!Array.isArray(entry.models))
        throw new TypeError(`${at}.models must be an array`);
      entry.models.forEach((model, i) => nonblank(model, `${at}.models[${i}]`));
    }
  }
}

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;
const LOCAL_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/;

/** Validate a loopback http(s) base URL: no credentials, query or fragment. */
export function validateLocalBaseUrl(value: unknown, path: string): void {
  nonblank(value, path);
  let url: URL;
  try {
    url = new URL(value as string);
  } catch {
    throw new TypeError(`${path} must be an http(s) URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new TypeError(`${path} must be an http(s) URL`);
  if (url.username || url.password || url.search || url.hash)
    throw new TypeError(
      `${path} must not contain credentials, a query or a fragment`,
    );
  if (!LOOPBACK.test(url.hostname))
    throw new TypeError(
      `${path} must point at this machine (localhost, 127.x.x.x or [::1]): local models never receive prompts over the network`,
    );
}

/**
 * The address a local call uses: the validated base URL reduced to its origin
 * (no path), or the provider's default. Callers pass this on, never the raw
 * string, so every spelling of one server (localhost, 127.0.0.1, a stray path)
 * reaches the same place.
 */
export function localOrigin(provider: LocalProvider, baseUrl?: string): string {
  if (baseUrl === undefined) return LOCAL_PROVIDER_URLS[provider];
  validateLocalBaseUrl(baseUrl, "baseUrl");
  return new URL(baseUrl).origin;
}

/** The provider, baseUrl and model checks for a target that names a local provider. */
function validateLocalFields(entry: Record<string, unknown>, at: string): void {
  if (Object.hasOwn(entry, "baseUrl") && !Object.hasOwn(entry, "provider"))
    throw new TypeError(`${at}.baseUrl needs ${at}.provider`);
  if (!Object.hasOwn(entry, "provider")) return;
  oneOf(entry.provider, LOCAL_PROVIDERS, `${at}.provider`);
  oneOf(entry.agent, LOCAL_AGENTS, `${at}.agent (with a local provider)`);
  if (!LOCAL_MODEL.test(entry.model as string))
    throw new TypeError(
      `${at}.model must be a local model name such as qwen3:1.7b (letters, digits and . _ : / @ + -, not starting with a dash)`,
    );
  if (Object.hasOwn(entry, "baseUrl"))
    validateLocalBaseUrl(entry.baseUrl, `${at}.baseUrl`);
}

function validateLocalSettings(value: unknown, path: string): void {
  const settings = record(value, path);
  keys(
    settings,
    [
      "concurrency",
      "contextTokens",
      "memoryGb",
      "memoryMarginGb",
      "keepAlive",
      "referenceModel",
    ],
    path,
  );
  for (const [name, minimum, maximum] of [
    ["concurrency", 1, 8],
    ["contextTokens", 512, 2 ** 24],
  ] as const) {
    const n = settings[name];
    if (
      Object.hasOwn(settings, name) &&
      (typeof n !== "number" ||
        !Number.isSafeInteger(n) ||
        n < minimum ||
        n > maximum)
    )
      throw new TypeError(
        `${path}.${name} must be a whole number from ${minimum} to ${maximum}`,
      );
  }
  const memory = settings.memoryGb;
  if (
    Object.hasOwn(settings, "memoryGb") &&
    (typeof memory !== "number" ||
      !Number.isFinite(memory) ||
      memory <= 0 ||
      memory > 65536)
  )
    throw new TypeError(`${path}.memoryGb must be above 0 and at most 65536`);
  const margin = settings.memoryMarginGb;
  if (
    Object.hasOwn(settings, "memoryMarginGb") &&
    (typeof margin !== "number" ||
      !Number.isFinite(margin) ||
      margin < 0 ||
      margin > 1024)
  )
    throw new TypeError(`${path}.memoryMarginGb must be from 0 to 1024`);
  if (Object.hasOwn(settings, "keepAlive")) {
    const alive = settings.keepAlive;
    if (typeof alive !== "string" || !/^(?:\d+(?:ms|s|m|h)|-1|0)$/.test(alive))
      throw new TypeError(
        `${path}.keepAlive must be a duration such as 30m, or -1 or 0`,
      );
  }
  if (Object.hasOwn(settings, "referenceModel"))
    nonblank(settings.referenceModel, `${path}.referenceModel`);
}

function validateTargets(value: unknown, path: string, verify = false): void {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError(`${path} must be a nonempty array`);
  }
  for (const [index, item] of value.entries()) {
    const at = `${path}[${index}]`;
    const entry = record(item, at);
    keys(entry, ["agent", "model", "effort", "provider", "baseUrl"], at);
    nonblank(entry.agent, `${at}.agent`);
    nonblank(entry.model, `${at}.model`);
    oneOf(entry.effort, efforts, `${at}.effort`);
    validateLocalFields(entry, at);
    if (verify && entry.effort !== "medium" && entry.effort !== "high") {
      throw new TypeError(
        `${at}.effort must be medium or high for verification`,
      );
    }
  }
}

/** Every target in a config: profile lists, then class preferences. */
function allTargets(config: RoutingConfig): RoutingTarget[] {
  return [
    ...Object.values(config.profiles ?? {}).flatMap((targets) => [
      ...(targets ?? []),
    ]),
    ...Object.values(config.classes ?? {}).flatMap((roles) =>
      Object.values(roles ?? {}).flatMap((targets) => [...(targets ?? [])]),
    ),
  ];
}

/** Every target a config names, profile lists first, then class preferences. */
export function routingTargets(config: RoutingConfig): RoutingTarget[] {
  return allTargets(config);
}

/** The distinct local targets a config names, in profile then class order. */
export function localTargetsOf(config: RoutingConfig): RoutingTarget[] {
  const found = new Map<string, RoutingTarget>();
  for (const target of allTargets(config))
    if (target.provider)
      found.set(
        JSON.stringify([target.provider, target.baseUrl ?? "", target.model]),
        target,
      );
  return [...found.values()];
}

/** Local model names the config routes to this agent; they need no cloud login. */
export function localModelsFor(config: RoutingConfig, agent: string): string[] {
  return [
    ...new Set(
      localTargetsOf(config)
        .filter((target) => target.agent.toLowerCase() === agent.toLowerCase())
        .map((target) => target.model),
    ),
  ];
}

/** Validate the whole project config, including preferences for unused classes. */
export function validateRoutingConfig(
  value: unknown,
): asserts value is RoutingConfig {
  const config = record(value, "routing");
  keys(
    config,
    ["agents", "profiles", "classes", "roleTimeoutsMs", "local"],
    "routing",
  );
  if (Object.hasOwn(config, "local"))
    validateLocalSettings(config.local, "routing.local");
  if (Object.hasOwn(config, "roleTimeoutsMs")) {
    const timeouts = record(config.roleTimeoutsMs, "routing.roleTimeoutsMs");
    keys(timeouts, roles, "routing.roleTimeoutsMs");
    for (const [role, timeout] of Object.entries(timeouts))
      if (
        typeof timeout !== "number" ||
        !Number.isSafeInteger(timeout) ||
        timeout < 1 ||
        timeout >= 2 ** 31
      )
        throw new TypeError(
          `routing.roleTimeoutsMs.${role} must be a positive integer below 2^31`,
        );
  }
  if (Object.hasOwn(config, "agents"))
    validateAgents(config.agents, "routing.agents");
  if (Object.hasOwn(config, "profiles")) {
    const entries = record(config.profiles, "routing.profiles");
    keys(entries, profiles, "routing.profiles");
    for (const [profile, targets] of Object.entries(entries)) {
      validateTargets(targets, `routing.profiles.${profile}`);
    }
  }
  if (Object.hasOwn(config, "classes")) {
    const entries = record(config.classes, "routing.classes");
    keys(entries, taskClasses, "routing.classes");
    for (const [taskClass, value] of Object.entries(entries)) {
      const at = `routing.classes.${taskClass}`;
      const preferences = record(value, at);
      keys(preferences, roles, at);
      for (const [role, targets] of Object.entries(preferences)) {
        validateTargets(targets, `${at}.${role}`, role === "verify");
      }
    }
  }
}

/** Read JSON only. Never create a store, execute project code, or follow config symlinks. */
export function loadRoutingConfig(project: string): RoutingConfig {
  const boundary = new WorkspaceBoundary(project);
  const path = boundary.resolveStorage(join(".agenthead", "routing.json"));
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    for (const name of ["routing.yaml", "routing.yml"]) {
      if (existsSync(boundary.resolveStorage(join(".agenthead", name)))) {
        throw new TypeError(
          `${name} is not supported; use .agenthead/routing.json`,
          { cause: error },
        );
      }
    }
    return {};
  }
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch (cause) {
    throw new TypeError(".agenthead/routing.json must contain valid JSON", {
      cause,
    });
  }
  validateRoutingConfig(config);
  return config;
}

function profileFor(input: RoutingInput): {
  profile: RoutingProfile;
  reason: string;
} {
  if (
    input.taskClass === "architecture" ||
    input.taskClass === "security_review" ||
    input.risk === "high" ||
    input.size === "large"
  ) {
    return {
      profile: "strongest",
      reason: `Class ${input.taskClass}, size ${input.size ?? "unspecified"}, risk ${input.risk ?? "unspecified"}: architecture, security, high risk or large changes use the strongest profile.`,
    };
  }
  const mechanical =
    /^(?:(?:please\s+)?(?:fix|correct)\s+(?:(?:a|the)\s+)?typos?\b|(?:please\s+)?(?:format|reformat)\b)/i.test(
      input.task.trim(),
    );
  if (
    input.risk !== "medium" &&
    input.size !== "medium" &&
    (input.size === "tiny" ||
      input.size === "small" ||
      mechanical ||
      input.taskClass === "question" ||
      input.taskClass === "learning")
  ) {
    return {
      profile: "small",
      reason: `Class ${input.taskClass}, size ${input.size ?? "unspecified"}, risk ${input.risk ?? "unspecified"}: small, mechanical or explanatory work uses the fast small profile.`,
    };
  }
  return {
    profile: "coding",
    reason: `Class ${input.taskClass}, size ${input.size ?? "unspecified"}, risk ${input.risk ?? "unspecified"}: code writing uses the coding profile at high effort by default.`,
  };
}

const profileOrder: Record<RoutingProfile, readonly RoutingProfile[]> = {
  small: ["small", "coding", "strongest"],
  coding: ["coding", "strongest", "small"],
  strongest: ["strongest", "coding", "small"],
};

interface Candidate extends RoutingChoice {
  priority: number;
}

/** Same agent, model and provider: one entry in a list, one cooldown. */
const sameIdentity = (a: RoutingTarget, b: RoutingTarget) =>
  a.agent.toLowerCase() === b.agent.toLowerCase() &&
  a.model.toLowerCase() === b.model.toLowerCase() &&
  (a.provider ?? null) === (b.provider ?? null);

/**
 * What must differ for a review to be independent. A cloud target is its agent
 * and model, as before. A local target is its model name alone: the same weights
 * run through Codex or Claude Code, on Ollama or LM Studio, are the same
 * reviewer and must not verify their own patch. A missing tag means `:latest`
 * (the Ollama rule), so `qwen3` and `qwen3:latest` are one reviewer; `qwen3:8b`
 * stays another.
 */
export function independenceKey(
  target: Pick<RoutingTarget, "agent" | "model" | "provider">,
): string {
  const model = target.model.toLowerCase();
  return target.provider
    ? `local:${withDefaultTag(model)}`
    : `${target.agent.toLowerCase()}/${model}`;
}

/** `name` becomes `name:latest`; a colon before the last slash is a registry port, not a tag. */
function withDefaultTag(model: string): string {
  return model.indexOf(":", model.lastIndexOf("/") + 1) === -1
    ? `${model}:latest`
    : model;
}
const sameWeights = (a: RoutingTarget, b: RoutingTarget) =>
  independenceKey(a) === independenceKey(b);

function candidates(
  role: RoutingRole,
  profile: RoutingProfile,
  input: RoutingInput,
  config: RoutingConfig,
): Candidate[] {
  const groups = [
    {
      targets: config.classes?.[input.taskClass]?.[role] ?? [],
      source: `Project override for ${input.taskClass}.${role}`,
    },
    ...profileOrder[profile].map((name) => ({
      targets: config.profiles?.[name] ?? DEFAULT_ROUTING_PROFILES[name],
      source: `${config.profiles?.[name] ? "Project" : "Default"} ${name} profile`,
    })),
  ];
  const result: Candidate[] = [];
  for (const [priority, group] of groups.entries()) {
    for (const target of group.targets) {
      const agent = input.agents.find(
        (entry) => entry.agent.toLowerCase() === target.agent.toLowerCase(),
      );
      if (
        !agent ||
        (agent.roles && !agent.roles.includes(role)) ||
        (role === "verify" && target.agent.toLowerCase() === "devin") ||
        (agent.status && agent.status !== "available") ||
        (agent.models &&
          !agent.models.some(
            (model) => model.toLowerCase() === target.model.toLowerCase(),
          )) ||
        result.some((entry) => sameIdentity(entry, target))
      )
        continue;
      result.push({
        ...target,
        // Verification has a fixed medium/high floor and ceiling, independent of tier.
        effort:
          role === "verify"
            ? target.effort === "low"
              ? "medium"
              : target.effort === "xhigh"
                ? "high"
                : target.effort
            : target.effort,
        priority,
        reason: `${group.source}; ${role} preference group ${priority} (0 = class override, 1–3 = this role's profile order; lower is preferred).`,
      });
    }
  }
  return result;
}

/** List eligible configured models per role, before reserving an independent verifier. */
export function routingCandidates(
  input: RoutingInput,
  config: RoutingConfig = {},
): Record<RoutingRole, RoutingChoice[]> {
  validateRoutingConfig(config);
  validateAgents(input.agents, "agents");
  const { profile } = profileFor(input);
  return Object.fromEntries(
    roles.map((role) => [
      role,
      candidates(
        role,
        role === "verify" ? "strongest" : profile,
        input,
        config,
      ).map(({ agent, model, effort, provider, baseUrl, reason }) => ({
        agent,
        model,
        effort,
        ...(provider ? { provider } : {}),
        ...(baseUrl ? { baseUrl } : {}),
        reason,
      })),
    ]),
  ) as Record<RoutingRole, RoutingChoice[]>;
}

/**
 * Return plan, implement and verify in execution order, without making model calls.
 * Reserve the best independent verification tier before assigning author fallbacks:
 * every verifier is distinct from every possible implementer, even after fallback.
 * Recompute with updated inventory before starting a new plan. Keep this plan's
 * author/verifier pairing when falling back during execution.
 */
export function routeTask(
  input: RoutingInput,
  config: RoutingConfig = {},
): RoutingDecision[] {
  validateRoutingConfig(config);
  if (typeof input.task !== "string" || !input.task.trim()) {
    throw new TypeError("task must be a nonblank string");
  }
  oneOf(input.taskClass, taskClasses, "taskClass");
  if (input.size !== undefined) oneOf(input.size, sizes, "size");
  if (input.risk !== undefined) oneOf(input.risk, risks, "risk");
  validateAgents(input.agents, "agents");
  const { profile, reason } = profileFor(input);
  const implementers = candidates("implement", profile, input, config);
  const author = implementers[0];
  if (!author)
    throw new Error("No available agent/model can implement this task");
  const rejectedOverrides = (config.classes?.[input.taskClass]?.verify ?? [])
    .filter((target) => sameWeights(target, author))
    .map(
      (target) =>
        `Rejected project verifier override ${target.agent}/${target.model}: same agent/model as implementer.`,
    )
    .join(" ");
  const verifiers = candidates("verify", "strongest", input, config).filter(
    (entry) => !sameWeights(entry, author),
  );
  const verifier = verifiers[0];
  if (!verifier)
    throw new Error(
      `No independent verifier available: verification requires a different agent or model from implement (a local model counts by model name alone, whatever agent or server runs it)${rejectedOverrides ? `. ${rejectedOverrides}` : ""}`,
    );
  const reserved = verifiers.filter(
    (entry) => entry.priority === verifier.priority,
  );
  const authors = implementers.filter(
    (entry) => !reserved.some((other) => sameWeights(entry, other)),
  );
  const verification = verifiers.filter(
    (entry) => !authors.some((other) => sameWeights(entry, other)),
  );
  const skipped = input.agents
    .filter((entry) => entry.status && entry.status !== "available")
    .map((entry) => `Skipped ${entry.agent}: ${entry.status}.`)
    .join(" ");
  const choices: Record<RoutingRole, Candidate[]> = {
    plan: candidates("plan", profile, input, config),
    implement: authors,
    verify: verification,
  };
  if (choices.plan.length === 0)
    throw new Error("No available agent/model can plan this task");
  return roles.map((role) => {
    const rationale =
      role === "verify"
        ? "Verification uses the strongest available independent preference at medium or high effort; all implement choices are excluded."
        : reason;
    const ranked = choices[role].map(
      (
        { agent, model, effort, provider, baseUrl, reason: choiceReason },
        index,
      ) => ({
        agent,
        model,
        effort,
        ...(provider ? { provider } : {}),
        ...(baseUrl ? { baseUrl } : {}),
        reason: [
          rationale,
          choiceReason,
          role === "verify" &&
          agent.toLowerCase() === author.agent.toLowerCase()
            ? "same agent as implementer, different model."
            : "",
          provider
            ? `Runs locally on ${provider}${baseUrl ? ` at ${baseUrl}` : ""}: no API cost; AgentHead checks it fits in memory, warms it up and runs one local call at a time; a failed local call falls back to the next choice.`
            : "",
          role === "verify" &&
          sameWeights({ agent, model, effort, provider }, choices.plan[0]!)
            ? "The planner may also verify if it did not implement or modify files."
            : "",
          role === "verify" ? rejectedOverrides : "",
          index ? "Fallback in preference order." : "First eligible choice.",
          skipped,
        ]
          .filter(Boolean)
          .join(" "),
      }),
    );
    return { role, ...ranked[0]!, fallbacks: ranked.slice(1) };
  });
}
