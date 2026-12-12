import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export const GIB = 1024 ** 3;

export interface FakeModel {
  name: string;
  size: number;
}

export interface FakeOllamaOptions {
  /** "lmstudio" answers LM Studio's routes instead of Ollama's. */
  flavor?: "ollama" | "lmstudio";
  version?: string;
  models?: FakeModel[];
  /** Already in memory, with the size /api/ps reports. */
  loaded?: FakeModel[];
  /** What a load reports as load_duration, in milliseconds. */
  loadMs?: number;
  /** How long a load really takes, to hold a queue open. */
  loadDelayMs?: number;
  /** Fail loads (POST /api/generate with keep_alive > 0) with this body and status. */
  generateFailure?: { status: number; error: string };
  /** Model architecture reported by /api/show, for the KV-cache estimate. */
  architecture?: Record<string, number>;
}

export interface FakeRequest {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

export interface FakeOllama {
  url: string;
  requests: FakeRequest[];
  loaded: Map<string, number>;
  close(): Promise<void>;
}

async function readBody(
  request: IncomingMessage,
): Promise<Record<string, unknown> | undefined> {
  let text = "";
  for await (const chunk of request) text += chunk;
  return text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
}

/** A tiny HTTP server that answers the routes AgentHead's local model manager uses. */
export async function fakeOllama(
  options: FakeOllamaOptions = {},
): Promise<FakeOllama> {
  const models = options.models ?? [{ name: "qwen3:1.7b", size: 1.4 * GIB }];
  const loaded = new Map<string, number>(
    (options.loaded ?? []).map((m) => [m.name, m.size]),
  );
  const requests: FakeRequest[] = [];
  const lmstudio = options.flavor === "lmstudio";
  const server: Server = createServer(async (request, response) => {
    const path = request.url ?? "";
    const body = await readBody(request);
    requests.push({
      method: request.method ?? "GET",
      path,
      ...(body ? { body } : {}),
    });
    const send = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    const known = (name: unknown) => models.find((m) => m.name === name);
    if (!lmstudio) {
      if (path === "/api/version")
        return send(200, { version: options.version ?? "0.0.0-fake" });
      if (path === "/api/tags")
        return send(200, {
          models: models.map((m) => ({
            name: m.name,
            model: m.name,
            size: m.size,
            details: { parameter_size: "2.0B", quantization_level: "Q4_K_M" },
          })),
        });
      if (path === "/api/ps")
        return send(200, {
          models: [...loaded].map(([name, size]) => ({
            name,
            model: name,
            size,
            context_length: 32768,
          })),
        });
      if (path === "/api/show") {
        if (!known(body?.model))
          return send(404, {
            error: `model '${String(body?.model)}' not found`,
          });
        return send(200, { model_info: options.architecture ?? {} });
      }
      if (path === "/api/generate") {
        const model = String(body?.model);
        if (!known(model))
          return send(404, { error: `model '${model}' not found` });
        if (body?.keep_alive === 0) {
          loaded.delete(model);
          return send(200, { model, done: true, done_reason: "unload" });
        }
        if (options.generateFailure)
          return send(options.generateFailure.status, {
            error: options.generateFailure.error,
          });
        const wasLoaded = loaded.has(model);
        if (options.loadDelayMs && !wasLoaded)
          await new Promise((resolve) =>
            setTimeout(resolve, options.loadDelayMs),
          );
        loaded.set(model, known(model)!.size);
        return send(200, {
          model,
          done: true,
          load_duration: wasLoaded ? 0 : (options.loadMs ?? 1500) * 1e6,
          total_duration: 2e9,
          prompt_eval_count: 0,
          eval_count: 0,
        });
      }
      return send(404, { error: "not found" });
    }
    if (path === "/v1/models")
      return send(200, { data: models.map((m) => ({ id: m.name })) });
    if (path === "/api/v0/models")
      return send(200, {
        data: models.map((m) => ({
          id: m.name,
          type: "llm",
          state: loaded.has(m.name) ? "loaded" : "not-loaded",
          quantization: "Q4_K_M",
        })),
      });
    if (path === "/v1/chat/completions") {
      const model = String(body?.model);
      if (!known(model))
        return send(404, { error: { message: `model '${model}' not found` } });
      if (options.loadDelayMs)
        await new Promise((resolve) =>
          setTimeout(resolve, options.loadDelayMs),
        );
      loaded.set(model, known(model)!.size);
      return send(200, { choices: [{ message: { content: "ok" } }] });
    }
    return send(404, { error: "not found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    loaded,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
