import { totalmem } from "node:os";
import {
  localOrigin,
  type LocalProvider,
  type LocalSettings,
} from "@agenthead/core";

/**
 * Management of models that run on this machine (Ollama, LM Studio): find the
 * server, list what is installed and loaded, check a model fits in memory, warm
 * it up before the first call, and keep local calls from piling up. It never
 * pulls a model and never talks to anything but the server the target names.
 */

export const GIB = 1024 ** 3;
export const DEFAULT_LOCAL_CONTEXT_TOKENS = 32_768;
export const DEFAULT_LOCAL_CONCURRENCY = 1;
export const DEFAULT_LOCAL_KEEP_ALIVE = "30m";
/** KV-cache bytes per token when the model does not say (a typical 8B-class model). */
const FALLBACK_KV_BYTES_PER_TOKEN = 160 * 1024;
const PROBE_TIMEOUT_MS = 5_000;
export const DEFAULT_WARM_TIMEOUT_MS = 300_000;

export type LocalFailureKind =
  | "server_down"
  | "model_not_pulled"
  | "out_of_memory"
  | "context_too_small"
  | "timeout"
  | "no_patch"
  | "error";

/** A local model problem, with what the user can do about it. */
export class LocalModelError extends Error {
  constructor(
    readonly kind: LocalFailureKind,
    message: string,
    /** A command or step that fixes it. */
    readonly fix?: string,
  ) {
    super(message);
    this.name = "LocalModelError";
  }

  /** The call never reached the model: it says nothing about the model's quality. */
  get environment(): boolean {
    return (
      this.kind === "server_down" ||
      this.kind === "model_not_pulled" ||
      this.kind === "out_of_memory"
    );
  }
}

export interface LocalEndpoint {
  provider: LocalProvider;
  /** No trailing slash. */
  baseUrl: string;
}

export interface LocalTarget {
  provider: LocalProvider;
  baseUrl?: string;
  model: string;
}

export function localEndpoint(target: {
  provider: LocalProvider;
  baseUrl?: string;
}): LocalEndpoint {
  return {
    provider: target.provider,
    baseUrl: localOrigin(target.provider, target.baseUrl),
  };
}

export interface InstalledModel {
  name: string;
  /** Absent when the server does not report sizes (LM Studio). */
  sizeBytes?: number;
  parameterSize?: string;
  quantization?: string;
}

export interface LoadedModel {
  name: string;
  /** Memory the loaded model takes, context included, when reported. */
  sizeBytes?: number;
  contextTokens?: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;

/** `qwen3` is `qwen3:latest` to Ollama. */
export function sameModelName(a: string, b: string): boolean {
  const norm = (name: string) => {
    const lower = name.toLowerCase();
    const slash = lower.lastIndexOf("/");
    return lower.indexOf(":", slash + 1) === -1 ? `${lower}:latest` : lower;
  };
  return norm(a) === norm(b);
}

export function pullCommand(
  provider: LocalProvider,
  model: string,
): string | undefined {
  return provider === "ollama" ? `ollama pull ${model}` : undefined;
}

/** What to do when a request outgrew the model's loaded context. */
export const CONTEXT_FIX =
  "raise the server's context: for Ollama set OLLAMA_CONTEXT_LENGTH=65536 and restart it (brew services restart ollama), or use a leaner agent setup; agent prompts are large (Codex with a full user config sent 55k tokens in one measured call)";

export function startCommand(provider: LocalProvider): string {
  return provider === "ollama"
    ? "brew services start ollama   (or: ollama serve)"
    : "lms server start   (or start the server in LM Studio's Developer tab)";
}

// ---------------------------------------------------------------- memory fit

export interface MemoryFit {
  /** Undefined when the server reports no model size (LM Studio). */
  fits?: boolean;
  modelBytes?: number;
  /** Estimated KV cache for the assumed context. */
  contextBytes: number;
  contextTokens: number;
  /** modelBytes + contextBytes. */
  requiredBytes?: number;
  totalBytes: number;
  marginBytes: number;
  /** totalBytes - marginBytes. */
  budgetBytes: number;
  message: string;
}

const gib = (bytes: number) => `${(bytes / GIB).toFixed(1)} GiB`;

/**
 * RAM, or this process's cgroup limit when that is lower. A server in another
 * container with a different limit needs local.memoryGb.
 */
export function machineMemoryBytes(): number {
  const total = totalmem();
  const limit = process.constrainedMemory?.() ?? 0;
  return limit > 0 && limit < total ? limit : total;
}

/** A quarter of RAM, at least 6 GiB: roughly what macOS leaves outside the GPU limit. */
export function defaultMarginBytes(totalBytes: number): number {
  return Math.max(6 * GIB, Math.round(totalBytes * 0.25));
}

export function checkFit(input: {
  modelBytes?: number;
  contextTokens: number;
  kvBytesPerToken?: number;
  totalBytes: number;
  marginBytes: number;
}): MemoryFit {
  const contextBytes = Math.round(
    input.contextTokens *
      (input.kvBytesPerToken ?? FALLBACK_KV_BYTES_PER_TOKEN),
  );
  const budgetBytes = Math.max(0, input.totalBytes - input.marginBytes);
  const base = {
    contextBytes,
    contextTokens: input.contextTokens,
    totalBytes: input.totalBytes,
    marginBytes: input.marginBytes,
    budgetBytes,
  };
  if (input.modelBytes === undefined)
    return {
      ...base,
      message: `model size unknown, so the memory check is skipped (budget ${gib(budgetBytes)})`,
    };
  const requiredBytes = input.modelBytes + contextBytes;
  const fits = requiredBytes <= budgetBytes;
  return {
    ...base,
    fits,
    modelBytes: input.modelBytes,
    requiredBytes,
    message: `${gib(input.modelBytes)} model + ${gib(contextBytes)} for a ${input.contextTokens}-token context = ${gib(requiredBytes)}; ${fits ? "fits in" : "exceeds"} the ${gib(budgetBytes)} budget (${gib(input.totalBytes)} RAM minus ${gib(input.marginBytes)} safety margin)`,
  };
}

/** KV-cache bytes per token from Ollama's /api/show model_info, when it has the numbers. */
export function kvBytesPerToken(info: unknown): number | undefined {
  if (!isObject(info)) return undefined;
  const find = (suffix: string): number | undefined => {
    for (const [key, value] of Object.entries(info)) {
      if (!key.endsWith(suffix)) continue;
      if (Array.isArray(value)) {
        const counts = value.filter((v): v is number => typeof v === "number");
        return counts.length ? Math.max(...counts) : undefined;
      }
      return num(value);
    }
    return undefined;
  };
  const layers = find(".block_count");
  const kvHeads =
    find(".attention.head_count_kv") ?? find(".attention.head_count");
  const heads = find(".attention.head_count");
  const keyLength =
    find(".attention.key_length") ??
    (find(".embedding_length") && heads
      ? find(".embedding_length")! / heads
      : undefined);
  if (!layers || !kvHeads || !keyLength) return undefined;
  // Keys and values, 2 bytes each (f16 cache).
  return 2 * layers * kvHeads * keyLength * 2;
}

// --------------------------------------------------------------- HTTP access

type Fetch = typeof fetch;

interface Reply {
  status: number;
  json: unknown;
  text: string;
}

/** Collapse any text the server sent into one short line. */
const brief = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 300);

const OUT_OF_MEMORY =
  /requires more (?:system )?memory|out of memory|insufficient (?:system )?memory|not enough memory|failed to allocate|cudaMalloc|ggml_metal.*alloc/i;
/** The request was longer than the context the server loaded the model with. */
const CONTEXT_TOO_SMALL =
  /exceeds the available context size|context (?:length|window|size) (?:exceeded|is too small)|prompt is too long/i;
/** Plain substring checks: a regex with two unbounded wildcards backtracks polynomially on long server output. */
const modelNotFound = (text: string): boolean => {
  const lower = text.toLowerCase();
  return (
    lower.includes("no such model") ||
    lower.includes("unknown model") ||
    // Codex, for a model --oss cannot find in the server's library.
    lower.includes("pull model manifest: file does not exist") ||
    // Claude Code, for a model the endpoint does not serve. Either apostrophe.
    /there.s an issue with the selected model/.test(lower) ||
    // On one line, and "model" as a word rather than part of a path or name
    // (src/model.ts): a failure of the agent's own work is not a missing model.
    lower
      .split("\n")
      .some(
        (line) => line.includes("not found") && /\bmodel(?![\w./-])/.test(line),
      )
  );
};

/** Map a failed local call's text to what went wrong, or undefined when it is not local-specific. */
export function classifyLocalFailure(
  text: string,
): LocalFailureKind | undefined {
  if (OUT_OF_MEMORY.test(text)) return "out_of_memory";
  if (CONTEXT_TOO_SMALL.test(text)) return "context_too_small";
  if (
    // Error codes match case-sensitively as words, so FileNotFoundError or a
    // test's own ConnectionError is not read as the server being down.
    /\b(?:ECONNREFUSED|ENOTFOUND)\b/.test(text) ||
    /connection refused|error sending request|failed to connect|fetch failed|Unable to connect|is not responding|Cannot reach|No running (?:Ollama|LM Studio)/i.test(
      text,
    ) ||
    // Older Claude Code wording when it cannot reach the server; a backstop,
    // case-sensitive and with its full stop so prose like "no connection errors" stays out.
    /\bConnection error\./.test(text)
  )
    return "server_down";
  if (modelNotFound(text)) return "model_not_pulled";
  return undefined;
}

export interface LocalModelManagerOptions {
  settings?: LocalSettings;
  /** Total RAM in bytes; the machine's by default. */
  totalMemoryBytes?: number;
  fetch?: Fetch;
  warmTimeoutMs?: number;
}

export interface LocalCheck {
  endpoint: LocalEndpoint;
  model: string;
  server: { up: boolean; version?: string; error?: string };
  installed?: InstalledModel;
  loaded?: LoadedModel;
  fit?: MemoryFit;
  /** Why the model cannot be used now, in the order they were found. */
  problems: LocalModelError[];
}

export interface WarmResult {
  /** Time the server spent loading the model; 0 when it was already loaded. */
  loadMs: number;
  /** The model was loaded before this call. */
  wasLoaded: boolean;
  /** LM Studio does not time its loads: loadMs is the wall time of the warm-up request. */
  approximate?: true;
  loaded?: LoadedModel;
}

export interface LocalLease {
  endpoint: LocalEndpoint;
  model: string;
  /** Milliseconds spent waiting for another local call to finish. */
  queuedMs: number;
  loadMs: number;
  wasLoaded: boolean;
  /** Models unloaded to make room. */
  unloaded: string[];
  fit?: MemoryFit;
  notes: string[];
  release(): void;
}

// -------------------------------------------------------------- the queue

interface Waiter {
  model: string;
  limit: number;
  wake(): void;
}

/**
 * One gate per server, shared by every runTask in the process. At most `limit`
 * local calls run at once, and only calls for the same model overlap: a call for
 * a different model waits until the running ones are done.
 */
class Gate {
  readonly #active = new Map<string, number>();
  readonly #waiters: Waiter[] = [];

  #canRun(model: string, limit: number): boolean {
    const running = [...this.#active.values()].reduce((a, b) => a + b, 0);
    return (
      running < limit && (this.#active.size === 0 || this.#active.has(model))
    );
  }

  #take(model: string): void {
    this.#active.set(model, (this.#active.get(model) ?? 0) + 1);
  }

  async acquire(
    model: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<() => void> {
    const key = model.toLowerCase();
    signal?.throwIfAborted();
    if (this.#waiters.length === 0 && this.#canRun(key, limit)) this.#take(key);
    else
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          const at = this.#waiters.indexOf(waiter);
          if (at >= 0) this.#waiters.splice(at, 1);
          reject(signal!.reason);
        };
        const waiter: Waiter = {
          model: key,
          limit,
          wake: () => {
            signal?.removeEventListener("abort", abort);
            resolve();
          },
        };
        signal?.addEventListener("abort", abort, { once: true });
        this.#waiters.push(waiter);
      });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.#active.get(key) ?? 1) - 1;
      if (left > 0) this.#active.set(key, left);
      else this.#active.delete(key);
      this.#drain();
    };
  }

  /** Wake waiters in arrival order while the one at the head can run. */
  #drain(): void {
    for (
      let head = this.#waiters[0];
      head && this.#canRun(head.model, head.limit);
      head = this.#waiters[0]
    ) {
      this.#waiters.shift();
      // Take the slot before waking, so the next waiter sees it taken.
      this.#take(head.model);
      head.wake();
    }
  }
}

const gates = new Map<string, Gate>();
function gateFor(endpoint: LocalEndpoint): Gate {
  // Only loopback addresses are allowed, so localhost, 127.0.0.1 and [::1] on
  // one port are the same server and share one queue.
  const key = `${endpoint.provider}@loopback:${new URL(endpoint.baseUrl).port}`;
  let gate = gates.get(key);
  if (!gate) gates.set(key, (gate = new Gate()));
  return gate;
}
/** Forget every gate; for tests. */
export function resetLocalGates(): void {
  gates.clear();
}

// ------------------------------------------------------------- the manager

export class LocalModelManager {
  readonly settings: Required<
    Pick<LocalSettings, "concurrency" | "contextTokens" | "keepAlive">
  > &
    LocalSettings;
  readonly totalBytes: number;
  readonly marginBytes: number;
  readonly #fetch: Fetch;
  readonly #warmTimeoutMs: number;

  constructor(options: LocalModelManagerOptions = {}) {
    const s = options.settings ?? {};
    this.settings = {
      ...s,
      concurrency: s.concurrency ?? DEFAULT_LOCAL_CONCURRENCY,
      contextTokens: s.contextTokens ?? DEFAULT_LOCAL_CONTEXT_TOKENS,
      keepAlive: s.keepAlive ?? DEFAULT_LOCAL_KEEP_ALIVE,
    };
    this.totalBytes =
      options.totalMemoryBytes ??
      (s.memoryGb === undefined
        ? machineMemoryBytes()
        : Math.round(s.memoryGb * GIB));
    this.marginBytes =
      s.memoryMarginGb === undefined
        ? defaultMarginBytes(this.totalBytes)
        : Math.round(s.memoryMarginGb * GIB);
    this.#fetch = options.fetch ?? fetch;
    this.#warmTimeoutMs = options.warmTimeoutMs ?? DEFAULT_WARM_TIMEOUT_MS;
  }

  async #request(
    endpoint: LocalEndpoint,
    path: string,
    init: { body?: unknown; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<Reply> {
    const signals = [AbortSignal.timeout(init.timeoutMs ?? PROBE_TIMEOUT_MS)];
    if (init.signal) signals.push(init.signal);
    let response: Response;
    try {
      response = await this.#fetch(`${endpoint.baseUrl}${path}`, {
        method: init.body === undefined ? "GET" : "POST",
        headers:
          init.body === undefined
            ? undefined
            : { "content-type": "application/json" },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.any(signals),
      });
    } catch (error) {
      if (init.signal?.aborted) throw init.signal.reason;
      const timedOut =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      throw new LocalModelError(
        timedOut ? "timeout" : "server_down",
        timedOut
          ? `${endpoint.provider} at ${endpoint.baseUrl} did not answer ${path} in time`
          : `${endpoint.provider} is not reachable at ${endpoint.baseUrl}`,
        timedOut ? undefined : startCommand(endpoint.provider),
      );
    }
    const text = await response.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: response.status, json, text };
  }

  /** Is the server there? Never throws. */
  async server(
    endpoint: LocalEndpoint,
  ): Promise<{ up: boolean; version?: string; error?: string }> {
    try {
      const reply = await this.#request(
        endpoint,
        endpoint.provider === "ollama" ? "/api/version" : "/v1/models",
      );
      if (reply.status !== 200)
        return {
          up: false,
          error: `HTTP ${reply.status}: ${brief(reply.text)}`,
        };
      const version =
        isObject(reply.json) && typeof reply.json.version === "string"
          ? reply.json.version
          : undefined;
      return { up: true, ...(version ? { version } : {}) };
    } catch (error) {
      return {
        up: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** Installed models with their sizes. Throws LocalModelError when the server is down. */
  async installed(endpoint: LocalEndpoint): Promise<InstalledModel[]> {
    if (endpoint.provider === "ollama") {
      const reply = await this.#request(endpoint, "/api/tags");
      const models =
        isObject(reply.json) && Array.isArray(reply.json.models)
          ? reply.json.models
          : [];
      return models.flatMap((entry): InstalledModel[] => {
        if (!isObject(entry) || typeof entry.name !== "string") return [];
        const details = isObject(entry.details) ? entry.details : {};
        const size = num(entry.size);
        return [
          {
            name: entry.name,
            ...(size === undefined ? {} : { sizeBytes: size }),
            ...(typeof details.parameter_size === "string"
              ? { parameterSize: details.parameter_size }
              : {}),
            ...(typeof details.quantization_level === "string"
              ? { quantization: details.quantization_level }
              : {}),
          },
        ];
      });
    }
    return (await this.#lmStudioModels(endpoint)).map((m) => ({
      name: m.name,
      ...(m.quantization ? { quantization: m.quantization } : {}),
    }));
  }

  async #lmStudioModels(endpoint: LocalEndpoint): Promise<
    {
      name: string;
      loaded: boolean;
      quantization?: string;
      contextTokens?: number;
    }[]
  > {
    const rich = await this.#request(endpoint, "/api/v0/models");
    if (
      rich.status === 200 &&
      isObject(rich.json) &&
      Array.isArray(rich.json.data)
    )
      return rich.json.data.flatMap((entry) => {
        if (!isObject(entry) || typeof entry.id !== "string") return [];
        if (entry.type === "embeddings") return [];
        const context = num(entry.loaded_context_length);
        return [
          {
            name: entry.id,
            loaded: entry.state === "loaded",
            ...(typeof entry.quantization === "string"
              ? { quantization: entry.quantization }
              : {}),
            ...(context === undefined ? {} : { contextTokens: context }),
          },
        ];
      });
    const plain = await this.#request(endpoint, "/v1/models");
    return isObject(plain.json) && Array.isArray(plain.json.data)
      ? plain.json.data.flatMap((entry) =>
          isObject(entry) && typeof entry.id === "string"
            ? [{ name: entry.id, loaded: false }]
            : [],
        )
      : [];
  }

  /** Models the server has in memory now. */
  async loaded(endpoint: LocalEndpoint): Promise<LoadedModel[]> {
    if (endpoint.provider === "ollama") {
      const reply = await this.#request(endpoint, "/api/ps");
      const models =
        isObject(reply.json) && Array.isArray(reply.json.models)
          ? reply.json.models
          : [];
      return models.flatMap((entry): LoadedModel[] => {
        if (!isObject(entry) || typeof entry.name !== "string") return [];
        const size = num(entry.size);
        const context = num(entry.context_length);
        return [
          {
            name: entry.name,
            ...(size === undefined ? {} : { sizeBytes: size }),
            ...(context === undefined ? {} : { contextTokens: context }),
          },
        ];
      });
    }
    return (await this.#lmStudioModels(endpoint))
      .filter((m) => m.loaded)
      .map((m) => ({
        name: m.name,
        ...(m.contextTokens === undefined
          ? {}
          : { contextTokens: m.contextTokens }),
      }));
  }

  /** KV-cache bytes per token for an installed Ollama model, when it can be read. */
  async #kvBytes(
    endpoint: LocalEndpoint,
    model: string,
  ): Promise<number | undefined> {
    if (endpoint.provider !== "ollama") return undefined;
    try {
      const reply = await this.#request(endpoint, "/api/show", {
        body: { model },
      });
      return reply.status === 200 && isObject(reply.json)
        ? kvBytesPerToken(reply.json.model_info)
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** Everything that decides whether the model can be used, without loading it. */
  async check(target: LocalTarget): Promise<LocalCheck> {
    const endpoint = localEndpoint(target);
    const result: LocalCheck = {
      endpoint,
      model: target.model,
      server: await this.server(endpoint),
      problems: [],
    };
    if (!result.server.up) {
      result.problems.push(
        new LocalModelError(
          "server_down",
          `${endpoint.provider} is not reachable at ${endpoint.baseUrl}${result.server.error ? ` (${result.server.error})` : ""}`,
          startCommand(endpoint.provider),
        ),
      );
      return result;
    }
    const installed = await this.installed(endpoint);
    result.installed = installed.find((m) =>
      sameModelName(m.name, target.model),
    );
    if (!result.installed) {
      const pull = pullCommand(endpoint.provider, target.model);
      result.problems.push(
        new LocalModelError(
          "model_not_pulled",
          `Model '${target.model}' is not installed in ${endpoint.provider}; AgentHead never pulls models for you.${installed.length ? ` Installed: ${installed.map((m) => m.name).join(", ")}.` : " Nothing is installed."}`,
          pull ??
            `download '${target.model}' in LM Studio (or: lms get ${target.model})`,
        ),
      );
      return result;
    }
    const kv = await this.#kvBytes(endpoint, result.installed.name);
    result.fit = checkFit({
      modelBytes: result.installed.sizeBytes,
      contextTokens: this.settings.contextTokens,
      kvBytesPerToken: kv,
      totalBytes: this.totalBytes,
      marginBytes: this.marginBytes,
    });
    if (result.fit.fits === false)
      result.problems.push(
        new LocalModelError(
          "out_of_memory",
          `Model '${target.model}' does not fit in memory: ${result.fit.message}`,
          "use a smaller or more quantized model, or lower local.contextTokens / lower local.memoryMarginGb (or set local.memoryGb in a container) in .agenthead/routing.json only if you know the machine has room",
        ),
      );
    const loaded = await this.loaded(endpoint);
    result.loaded = loaded.find((m) => sameModelName(m.name, target.model));
    return result;
  }

  /** Load the model and keep it resident. Records the load time apart from any later generation. */
  async warm(target: LocalTarget, signal?: AbortSignal): Promise<WarmResult> {
    const endpoint = localEndpoint(target);
    const before = (await this.loaded(endpoint)).find((m) =>
      sameModelName(m.name, target.model),
    );
    if (before) {
      // Refresh keep_alive without reloading.
      if (endpoint.provider === "ollama")
        await this.#generate(
          endpoint,
          target.model,
          this.settings.keepAlive,
          signal,
        );
      return { loadMs: 0, wasLoaded: true, loaded: before };
    }
    const started = performance.now();
    let loadMs: number | undefined;
    let approximate = false;
    if (endpoint.provider === "ollama") {
      const reply = await this.#generate(
        endpoint,
        target.model,
        this.settings.keepAlive,
        signal,
      );
      const nanoseconds = isObject(reply.json)
        ? num(reply.json.load_duration)
        : undefined;
      loadMs = nanoseconds === undefined ? undefined : nanoseconds / 1e6;
    } else {
      const reply = await this.#request(endpoint, "/v1/chat/completions", {
        body: {
          model: target.model,
          messages: [{ role: "user", content: "ok" }],
          max_tokens: 1,
          stream: false,
        },
        timeoutMs: this.#warmTimeoutMs,
        signal,
      });
      this.#raiseFor(endpoint, target.model, reply);
      approximate = true;
    }
    const wall = performance.now() - started;
    const loaded = (await this.loaded(endpoint).catch(() => [])).find((m) =>
      sameModelName(m.name, target.model),
    );
    return {
      loadMs: Math.round(loadMs ?? wall),
      wasLoaded: false,
      ...(approximate || loadMs === undefined
        ? { approximate: true as const }
        : {}),
      ...(loaded ? { loaded } : {}),
    };
  }

  async #generate(
    endpoint: LocalEndpoint,
    model: string,
    keepAlive: string | number,
    signal?: AbortSignal,
  ): Promise<Reply> {
    const reply = await this.#request(endpoint, "/api/generate", {
      body: { model, prompt: "", stream: false, keep_alive: keepAlive },
      timeoutMs: this.#warmTimeoutMs,
      signal,
    });
    this.#raiseFor(endpoint, model, reply);
    return reply;
  }

  #raiseFor(endpoint: LocalEndpoint, model: string, reply: Reply): void {
    if (reply.status >= 200 && reply.status < 300) return;
    const detail = brief(
      isObject(reply.json) && typeof reply.json.error === "string"
        ? reply.json.error
        : isObject(reply.json) &&
            isObject(reply.json.error) &&
            typeof reply.json.error.message === "string"
          ? reply.json.error.message
          : reply.text,
    );
    if (OUT_OF_MEMORY.test(detail))
      throw new LocalModelError(
        "out_of_memory",
        `${endpoint.provider} could not load '${model}': ${detail}`,
        "use a smaller or more quantized model, or free memory by quitting other apps",
      );
    if (reply.status === 404 || modelNotFound(detail))
      throw new LocalModelError(
        "model_not_pulled",
        `${endpoint.provider} does not have '${model}': ${detail}`,
        pullCommand(endpoint.provider, model),
      );
    throw new LocalModelError(
      "error",
      `${endpoint.provider} failed to load '${model}' (HTTP ${reply.status}): ${detail}`,
    );
  }

  /** Free a model's memory now (Ollama only). */
  async unload(endpoint: LocalEndpoint, model: string): Promise<void> {
    if (endpoint.provider !== "ollama") return;
    await this.#request(endpoint, "/api/generate", {
      body: { model, prompt: "", stream: false, keep_alive: 0 },
    });
  }

  /**
   * Everything before a local call: check the model, wait for the server's turn,
   * make room by unloading other large models, warm the model up. The caller
   * must release() the lease when its call ends, whatever the outcome.
   */
  async prepare(
    target: LocalTarget,
    signal?: AbortSignal,
  ): Promise<LocalLease> {
    const checked = await this.check(target);
    if (checked.problems.length) throw checked.problems[0]!;
    const endpoint = checked.endpoint;
    const queueStart = performance.now();
    const release = await gateFor(endpoint).acquire(
      target.model,
      this.settings.concurrency,
      signal,
    );
    try {
      const queuedMs = Math.round(performance.now() - queueStart);
      const notes: string[] = [];
      const unloaded: string[] = [];
      const others = (await this.loaded(endpoint)).filter(
        (m) => !sameModelName(m.name, target.model),
      );
      // Models already in memory are left alone, including the user's own, as
      // long as this one fits beside them. Only when it does not are they
      // unloaded, largest first, until it does.
      const room =
        this.totalBytes - this.marginBytes - (checked.fit?.requiredBytes ?? 0);
      let resident = others.reduce((sum, m) => sum + (m.sizeBytes ?? 0), 0);
      const bySize = [...others].sort(
        (a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0),
      );
      for (const other of bySize) {
        if (resident <= room) break;
        if (endpoint.provider === "ollama") {
          await this.unload(endpoint, other.name);
          unloaded.push(other.name);
          resident -= other.sizeBytes ?? 0;
        } else {
          notes.push(
            `${other.name} is loaded in LM Studio and AgentHead cannot unload it; turn on LM Studio's JIT auto-evict or unload it there`,
          );
          break;
        }
      }
      const warm = await this.warm(target, signal);
      if (
        warm.loaded?.sizeBytes !== undefined &&
        warm.loaded.sizeBytes > this.totalBytes - this.marginBytes
      )
        notes.push(
          `loaded size ${gib(warm.loaded.sizeBytes)} (context ${warm.loaded.contextTokens ?? "unknown"} tokens) is above the ${gib(this.totalBytes - this.marginBytes)} budget; expect swapping`,
        );
      return {
        endpoint,
        model: target.model,
        queuedMs,
        loadMs: warm.loadMs,
        wasLoaded: warm.wasLoaded,
        unloaded,
        ...(checked.fit ? { fit: checked.fit } : {}),
        notes,
        release,
      };
    } catch (error) {
      release();
      throw error;
    }
  }
}

// ------------------------------------------------------- what a call records

/** What running one call locally took. Tokens are on the attempt's usage. */
export interface LocalCallMetrics {
  provider: LocalProvider;
  baseUrl: string;
  model: string;
  /** Waiting for another local call to finish (the concurrency limit). */
  queuedMs: number;
  /** Loading the model into memory before the call; 0 when it was already loaded. */
  loadMs: number;
  wasLoaded: boolean;
  /** Models unloaded to make room. */
  unloaded?: string[];
  /** The call itself, load and queue excluded. An agent's own tool time is in it. */
  generationMs?: number;
  /** Output tokens over generationMs: a floor for the model's decode speed. */
  tokensPerSecond?: number;
  /** Model plus assumed context, and the memory budget it was checked against. */
  requiredBytes?: number;
  budgetBytes?: number;
  notes?: string[];
}

export interface LocalSummary {
  calls: number;
  /** Local calls that failed (including ones that never reached the model). */
  failed: number;
  inputTokens: number;
  outputTokens: number;
  queuedMs: number;
  loadMs: number;
  generationMs: number;
  /** Output tokens over generation time, across the calls that reported both. */
  tokensPerSecond?: number;
}

/** Sum local attempts: tokens, times and an overall tokens-per-second. */
export function summarizeLocal(
  attempts: readonly {
    usage: { inputTokens: number; outputTokens: number };
    estimated?: boolean;
    local?: LocalCallMetrics;
    localFailure?: unknown;
  }[],
): LocalSummary {
  const sum: LocalSummary = {
    calls: attempts.length,
    failed: attempts.filter((a) => a.localFailure).length,
    inputTokens: 0,
    outputTokens: 0,
    queuedMs: 0,
    loadMs: 0,
    generationMs: 0,
  };
  let rateTokens = 0;
  let rateMs = 0;
  for (const a of attempts) {
    sum.inputTokens += a.usage.inputTokens;
    sum.outputTokens += a.usage.outputTokens;
    sum.queuedMs += a.local?.queuedMs ?? 0;
    sum.loadMs += a.local?.loadMs ?? 0;
    sum.generationMs += a.local?.generationMs ?? 0;
    if (a.local?.tokensPerSecond !== undefined && a.local.generationMs) {
      rateTokens += a.usage.outputTokens;
      rateMs += a.local.generationMs;
    }
  }
  if (rateMs > 0)
    sum.tokensPerSecond = Math.round((rateTokens / (rateMs / 1000)) * 10) / 10;
  return sum;
}
