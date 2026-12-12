import {
  LOCAL_PROVIDERS,
  loadRoutingConfig,
  type LocalProvider,
  validateLocalBaseUrl,
} from "@agenthead/core";
import {
  GIB,
  LocalModelError,
  LocalModelManager,
  localEndpoint,
  startCommand,
  type LocalCheck,
  type LocalEndpoint,
} from "@agenthead/conductor";
import {
  CommandError,
  UsageError,
  emit,
  parse,
  type Context,
} from "./context.js";

const gib = (bytes: number) => `${(bytes / GIB).toFixed(1)} GiB`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

function endpointFrom(values: {
  provider?: string;
  url?: string;
}): LocalEndpoint {
  const provider = values.provider ?? "ollama";
  if (!LOCAL_PROVIDERS.includes(provider as LocalProvider))
    throw new UsageError(`--provider must be ${LOCAL_PROVIDERS.join(" or ")}`);
  if (values.url !== undefined)
    try {
      validateLocalBaseUrl(values.url, "--url");
    } catch (error) {
      throw new UsageError((error as Error).message);
    }
  return localEndpoint({
    provider: provider as LocalProvider,
    baseUrl: values.url,
  });
}

function manager(ctx: Context): LocalModelManager {
  // Settings come from .agenthead/routing.json when there is one; a broken file is reported by doctor.
  let settings;
  try {
    settings = loadRoutingConfig(ctx.cwd).local;
  } catch {
    settings = undefined;
  }
  return new LocalModelManager({ settings });
}

function problemLines(check: LocalCheck): string[] {
  return check.problems.flatMap((problem) => [
    `Problem (${problem.kind}): ${problem.message}`,
    ...(problem.fix ? [`Fix: ${problem.fix}`] : []),
  ]);
}

function memoryLine(m: LocalModelManager): string {
  return `Memory: ${gib(m.totalBytes)} RAM, ${gib(m.marginBytes)} safety margin, ${gib(m.totalBytes - m.marginBytes)} budget; assumed context ${m.settings.contextTokens} tokens; ${m.settings.concurrency} local call at a time`;
}

/** `agenthead local list | check <model> | warm <model>`: inspect and prepare local models. */
export async function local(args: string[], ctx: Context): Promise<number> {
  const [action, ...rest] = args;
  if (!action || !["list", "check", "warm"].includes(action))
    throw new UsageError(
      "agenthead local takes list, check <model> or warm <model>",
    );
  const { values, positionals } = parse(rest, {
    provider: { type: "string" },
    url: { type: "string" },
  });
  const endpoint = endpointFrom(values);
  const m = manager(ctx);
  if (action === "list") {
    if (positionals.length)
      throw new UsageError("agenthead local list takes no model");
    const server = await m.server(endpoint);
    if (!server.up) {
      emit(
        ctx,
        values.json,
        { endpoint, server, installed: [], loaded: [] },
        [
          `${endpoint.provider} at ${endpoint.baseUrl}: not reachable${server.error ? ` (${server.error})` : ""}`,
          `Fix: ${startCommand(endpoint.provider)}`,
        ].join("\n"),
      );
      return 1;
    }
    const installed = await m.installed(endpoint);
    const loaded = await m.loaded(endpoint);
    emit(
      ctx,
      values.json,
      {
        endpoint,
        server,
        installed,
        loaded,
        memory: {
          totalBytes: m.totalBytes,
          marginBytes: m.marginBytes,
          budgetBytes: m.totalBytes - m.marginBytes,
          contextTokens: m.settings.contextTokens,
          concurrency: m.settings.concurrency,
        },
      },
      [
        `${endpoint.provider} at ${endpoint.baseUrl}: up${server.version ? ` (version ${server.version})` : ""}`,
        installed.length
          ? "Installed:"
          : "Nothing installed. Pull a model, for example: ollama pull qwen3:1.7b",
        ...installed.map((model) => {
          const resident = loaded.find(
            (l) => l.name.toLowerCase() === model.name.toLowerCase(),
          );
          return `  ${model.name}  ${model.sizeBytes === undefined ? "size unknown" : gib(model.sizeBytes)}${model.parameterSize ? `  ${model.parameterSize}` : ""}${model.quantization ? ` ${model.quantization}` : ""}${resident ? "  [loaded]" : ""}`;
        }),
        memoryLine(m),
      ].join("\n"),
    );
    return 0;
  }
  const [model, ...extra] = positionals;
  if (!model?.trim() || extra.length)
    throw new UsageError(`agenthead local ${action} takes one model name`);
  if (action === "check") {
    const check = await m.check({ ...endpoint, model });
    const ok = check.problems.length === 0;
    emit(
      ctx,
      values.json,
      {
        ok,
        ...check,
        problems: check.problems.map((p) => ({
          kind: p.kind,
          message: p.message,
          fix: p.fix ?? null,
        })),
      },
      [
        `${endpoint.provider} at ${endpoint.baseUrl}: ${check.server.up ? "up" : "not reachable"}`,
        ...(check.installed
          ? [
              `Model ${check.installed.name}: installed${check.installed.sizeBytes === undefined ? "" : `, ${gib(check.installed.sizeBytes)}`}${check.loaded ? ", loaded now" : ", not loaded"}`,
            ]
          : []),
        ...(check.fit ? [`Memory: ${check.fit.message}`] : []),
        ...problemLines(check),
        ok ? "OK: this model can be used." : "Not usable yet.",
      ].join("\n"),
    );
    return ok ? 0 : 1;
  }
  // warm
  try {
    const lease = await m.prepare({ ...endpoint, model });
    lease.release();
    emit(
      ctx,
      values.json,
      {
        endpoint,
        model,
        loadMs: lease.loadMs,
        wasLoaded: lease.wasLoaded,
        unloaded: lease.unloaded,
        notes: lease.notes,
      },
      [
        lease.wasLoaded
          ? `${model} was already loaded; keep-alive refreshed to ${m.settings.keepAlive}.`
          : `${model} loaded in ${seconds(lease.loadMs)} and kept for ${m.settings.keepAlive}.`,
        ...lease.unloaded.map((name) => `Unloaded ${name} to make room`),
        ...lease.notes.map((note) => `Note: ${note}`),
      ].join("\n"),
    );
    return 0;
  } catch (error) {
    if (error instanceof LocalModelError)
      throw new CommandError(
        `${error.message}${error.fix ? `\nFix: ${error.fix}` : ""}`,
      );
    throw error;
  }
}
