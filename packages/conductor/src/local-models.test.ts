import { afterEach, describe, expect, it } from "vitest";
import {
  GIB,
  fakeOllama,
  type FakeOllama,
  type FakeOllamaOptions,
} from "../../../test/fake-ollama.js";
import {
  LocalModelError,
  LocalModelManager,
  checkFit,
  classifyLocalFailure,
  defaultMarginBytes,
  kvBytesPerToken,
  localEndpoint,
  resetLocalGates,
  sameModelName,
  summarizeLocal,
} from "./local-models.js";

const servers: FakeOllama[] = [];
async function server(options?: FakeOllamaOptions) {
  const fake = await fakeOllama(options);
  servers.push(fake);
  return fake;
}
afterEach(async () => {
  resetLocalGates();
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
const manager = (settings = {}, totalMemoryBytes = 32 * GIB) =>
  new LocalModelManager({ settings, totalMemoryBytes });
const target = (fake: FakeOllama, model = "qwen3:1.7b") => ({
  provider: "ollama" as const,
  baseUrl: fake.url,
  model,
});

describe("pure helpers", () => {
  it("treats a model without a tag as :latest", () => {
    expect(sameModelName("qwen3", "qwen3:latest")).toBe(true);
    expect(sameModelName("Qwen3:1.7B", "qwen3:1.7b")).toBe(true);
    expect(sameModelName("qwen3:1.7b", "qwen3:4b")).toBe(false);
    expect(sameModelName("hf.co/org/m", "hf.co/org/m:latest")).toBe(true);
  });

  it("keeps a quarter of RAM free, at least 6 GiB", () => {
    expect(defaultMarginBytes(32 * GIB)).toBe(8 * GIB);
    expect(defaultMarginBytes(16 * GIB)).toBe(6 * GIB);
  });

  it("adds a context estimate to the model size and compares it with RAM minus the margin", () => {
    const fit = checkFit({
      modelBytes: 18 * GIB,
      contextTokens: 32768,
      kvBytesPerToken: 100 * 1024,
      totalBytes: 32 * GIB,
      marginBytes: 8 * GIB,
    });
    expect(fit.contextBytes).toBe(32768 * 100 * 1024);
    expect(fit.requiredBytes).toBe(18 * GIB + 32768 * 100 * 1024);
    expect(fit.budgetBytes).toBe(24 * GIB);
    expect(fit.fits).toBe(true);
    expect(
      checkFit({
        modelBytes: 22 * GIB,
        contextTokens: 32768,
        kvBytesPerToken: 100 * 1024,
        totalBytes: 32 * GIB,
        marginBytes: 8 * GIB,
      }).fits,
    ).toBe(false);
  });

  it("skips the memory check when the server reports no size", () => {
    const fit = checkFit({
      contextTokens: 8192,
      totalBytes: 32 * GIB,
      marginBytes: 8 * GIB,
    });
    expect(fit.fits).toBeUndefined();
    expect(fit.message).toContain("size unknown");
  });

  it("reads KV bytes per token from model_info, and nothing from a model that lacks it", () => {
    expect(
      kvBytesPerToken({
        "general.architecture": "qwen3",
        "qwen3.block_count": 28,
        "qwen3.attention.head_count": 16,
        "qwen3.attention.head_count_kv": 8,
        "qwen3.attention.key_length": 128,
      }),
    ).toBe(2 * 28 * 8 * 128 * 2);
    expect(kvBytesPerToken({})).toBeUndefined();
    expect(kvBytesPerToken(undefined)).toBeUndefined();
  });

  it.each([
    [
      "model requires more system memory (30.0 GiB) than is available (20.0 GiB)",
      "out_of_memory",
    ],
    ["Error: connect ECONNREFUSED 127.0.0.1:11434", "server_down"],
    [
      "No running Ollama server detected. Start it with: `ollama serve`",
      "server_down",
    ],
    [
      "request (55480 tokens) exceeds the available context size (32768 tokens)",
      "context_too_small",
    ],
    ["model 'qwen3:9' not found", "model_not_pulled"],
    ["Error: unrelated failure", undefined],
  ])("classifies %j as %s", (text, kind) => {
    expect(classifyLocalFailure(text)).toBe(kind);
  });

  it("sums local calls with an overall tokens per second", () => {
    const local = (generationMs: number, tokensPerSecond: number) => ({
      provider: "ollama" as const,
      baseUrl: "http://localhost:11434",
      model: "m",
      queuedMs: 5,
      loadMs: 100,
      wasLoaded: false,
      generationMs,
      tokensPerSecond,
    });
    const summary = summarizeLocal([
      { usage: { inputTokens: 100, outputTokens: 50 }, local: local(1000, 50) },
      {
        usage: { inputTokens: 10, outputTokens: 150 },
        local: local(3000, 50),
        localFailure: {},
      },
    ]);
    expect(summary).toEqual({
      calls: 2,
      failed: 1,
      inputTokens: 110,
      outputTokens: 200,
      queuedMs: 10,
      loadMs: 200,
      generationMs: 4000,
      tokensPerSecond: 50,
    });
  });
});

describe("the server and its models", () => {
  it("lists installed models with sizes and the models loaded now", async () => {
    const fake = await server({
      version: "0.40.21",
      models: [
        { name: "qwen3:1.7b", size: 1.4 * GIB },
        { name: "big:27b", size: 18 * GIB },
      ],
      loaded: [{ name: "qwen3:1.7b", size: 3 * GIB }],
    });
    const m = manager();
    const endpoint = localEndpoint({ provider: "ollama", baseUrl: fake.url });
    expect(await m.server(endpoint)).toEqual({ up: true, version: "0.40.21" });
    expect(await m.installed(endpoint)).toEqual([
      {
        name: "qwen3:1.7b",
        sizeBytes: 1.4 * GIB,
        parameterSize: "2.0B",
        quantization: "Q4_K_M",
      },
      {
        name: "big:27b",
        sizeBytes: 18 * GIB,
        parameterSize: "2.0B",
        quantization: "Q4_K_M",
      },
    ]);
    expect(await m.loaded(endpoint)).toEqual([
      { name: "qwen3:1.7b", sizeBytes: 3 * GIB, contextTokens: 32768 },
    ]);
  });

  it("reports a down server with the command that starts it", async () => {
    const fake = await server();
    const url = fake.url;
    await fake.close();
    servers.length = 0;
    const check = await manager().check({
      provider: "ollama",
      baseUrl: url,
      model: "x",
    });
    expect(check.server.up).toBe(false);
    expect(check.problems[0]).toBeInstanceOf(LocalModelError);
    expect(check.problems[0]!.kind).toBe("server_down");
    expect(check.problems[0]!.environment).toBe(true);
    expect(check.problems[0]!.fix).toContain("ollama");
    await expect(
      manager().prepare({ provider: "ollama", baseUrl: url, model: "x" }),
    ).rejects.toMatchObject({
      kind: "server_down",
    });
  });

  it("says the exact pull command for a model that is not installed, and never pulls", async () => {
    const fake = await server();
    const m = manager();
    const check = await m.check(target(fake, "qwen3.8:27b-mlx"));
    expect(check.problems).toHaveLength(1);
    expect(check.problems[0]).toMatchObject({
      kind: "model_not_pulled",
      fix: "ollama pull qwen3.8:27b-mlx",
    });
    expect(check.problems[0]!.message).toContain("never pulls");
    await expect(
      m.prepare(target(fake, "qwen3.8:27b-mlx")),
    ).rejects.toMatchObject({
      kind: "model_not_pulled",
    });
    expect(fake.requests.some((r) => r.path.includes("pull"))).toBe(false);
    expect(fake.requests.some((r) => r.path === "/api/generate")).toBe(false);
  });

  it("refuses a model that does not fit and loads nothing", async () => {
    const fake = await server({
      models: [{ name: "huge:70b", size: 40 * GIB }],
    });
    const m = manager();
    const check = await m.check(target(fake, "huge:70b"));
    expect(check.fit?.fits).toBe(false);
    expect(check.problems[0]).toMatchObject({ kind: "out_of_memory" });
    expect(check.problems[0]!.message).toContain("40.0 GiB");
    await expect(m.prepare(target(fake, "huge:70b"))).rejects.toMatchObject({
      kind: "out_of_memory",
    });
    expect(fake.requests.some((r) => r.path === "/api/generate")).toBe(false);
  });

  it("uses the model's own KV-cache size for the context estimate", async () => {
    const fake = await server({
      architecture: {
        "qwen3.block_count": 28,
        "qwen3.attention.head_count": 16,
        "qwen3.attention.head_count_kv": 8,
        "qwen3.attention.key_length": 128,
      },
    });
    const check = await manager({ contextTokens: 1000 }).check(target(fake));
    expect(check.fit?.contextBytes).toBe(1000 * 2 * 28 * 8 * 128 * 2);
  });

  it("honours memoryGb over the machine's RAM", async () => {
    const fake = await server({
      models: [{ name: "mid:14b", size: 17 * GIB }],
    });
    const check = async (memoryGb: number) =>
      (
        await new LocalModelManager({ settings: { memoryGb } }).check(
          target(fake, "mid:14b"),
        )
      ).fit;
    expect((await check(64))?.fits).toBe(true);
    expect((await check(64))?.totalBytes).toBe(64 * GIB);
    expect((await check(8))?.fits).toBe(false);
  });

  it("classifies model-not-found text without a backtracking regex", () => {
    expect(classifyLocalFailure('model "x" not found, try pulling it')).toBe(
      "model_not_pulled",
    );
    expect(classifyLocalFailure("Error: no such model")).toBe(
      "model_not_pulled",
    );
    // A header naming the model must not pair with an unrelated "not found" line.
    expect(
      classifyLocalFailure(
        "model: qwen3:1.7b\nsandbox: workspace-write\nbash: rg: command not found",
      ),
    ).toBeUndefined();
    for (const text of [
      "fatal: path 'src/model.ts' not found",
      "src/model.ts: not found",
      "FileNotFoundError: [Errno 2] No such file or directory: 'x'",
      "requests.exceptions.ConnectionError: HTTPSConnectionPool(host='x')",
    ])
      expect(classifyLocalFailure(text), text).toBeUndefined();
    expect(classifyLocalFailure("404 Not Found: model")).toBe(
      "model_not_pulled",
    );
    expect(classifyLocalFailure("Error: getaddrinfo ENOTFOUND localhost")).toBe(
      "server_down",
    );
    const start = Date.now();
    classifyLocalFailure("model ".repeat(50_000));
    expect(Date.now() - start).toBeLessThan(500);
  });

  it.each([
    "Error: pull model manifest: file does not exist",
    "ERROR: Pull Model Manifest: File Does Not Exist\n",
    "There's an issue with the selected model (qwen3:1.7b). It may not exist or you may not have access to it.",
    "There\u2019s an issue with the selected model (qwen3:1.7b).",
  ])("reads %j as a model that is not pulled", (text) => {
    expect(classifyLocalFailure(text)).toBe("model_not_pulled");
  });

  it.each([
    "fatal: could not pull manifest: network is unreachable",
    "pull model: ok\nmanifest: file does exist",
    "There is an issue with the build, selected files differ",
    "There's an issue with the selected file (src/a.ts)",
    "the selected model is fine",
  ])("does not read %j as a model that is not pulled", (text) => {
    expect(classifyLocalFailure(text)).toBeUndefined();
  });

  it("reads Claude Code's 'Connection error.' as the server being down, and nothing near it", () => {
    expect(classifyLocalFailure("API Error: Connection error.")).toBe(
      "server_down",
    );
    expect(classifyLocalFailure("Connection error.")).toBe("server_down");
    for (const text of [
      "Connection error",
      "Connection errors.",
      "ConnectionError.",
      "connection error.",
      "no Connection error: retrying",
      "Connection  error.",
    ])
      expect(classifyLocalFailure(text), text).toBeUndefined();
  });

  it("stays linear on long text for the new patterns", () => {
    const start = Date.now();
    for (const unit of [
      "There's an issue ",
      "pull model manifest: ",
      "Connection error ",
      "Connection ",
    ])
      classifyLocalFailure(unit.repeat(50_000));
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("honours memoryMarginGb", async () => {
    const fake = await server({
      models: [{ name: "mid:14b", size: 17 * GIB }],
    });
    expect((await manager({}).check(target(fake, "mid:14b"))).fit?.fits).toBe(
      true,
    );
    expect(
      (await manager({ memoryMarginGb: 12 }).check(target(fake, "mid:14b"))).fit
        ?.fits,
    ).toBe(false);
  });
});

describe("warm-up and load time", () => {
  it("loads the model with keep_alive and records the server's load time", async () => {
    const fake = await server({ loadMs: 1234 });
    const lease = await manager({ keepAlive: "45m" }).prepare(target(fake));
    expect(lease.loadMs).toBe(1234);
    expect(lease.wasLoaded).toBe(false);
    const warmup = fake.requests.find((r) => r.path === "/api/generate")!;
    expect(warmup.body).toMatchObject({
      model: "qwen3:1.7b",
      prompt: "",
      keep_alive: "45m",
      stream: false,
    });
    expect(fake.loaded.has("qwen3:1.7b")).toBe(true);
    lease.release();
  });

  it("reports 0 load time when the model is already in memory", async () => {
    const fake = await server({
      loaded: [{ name: "qwen3:1.7b", size: 3 * GIB }],
    });
    const lease = await manager().prepare(target(fake));
    expect(lease.loadMs).toBe(0);
    expect(lease.wasLoaded).toBe(true);
    lease.release();
  });

  it("maps a load that runs out of memory to out_of_memory", async () => {
    const fake = await server({
      generateFailure: {
        status: 500,
        error:
          "model requires more system memory (30.0 GiB) than is available (20.0 GiB)",
      },
    });
    await expect(manager().prepare(target(fake))).rejects.toMatchObject({
      kind: "out_of_memory",
    });
  });

  it("falls back to the wall time when the server gives no load duration", async () => {
    const fake = await server({ loadDelayMs: 30 });
    const m = manager();
    // A fake that omits load_duration: wrap fetch.
    const patched = new LocalModelManager({
      totalMemoryBytes: 32 * GIB,
      fetch: async (input, init) => {
        const response = await fetch(input, init);
        if (String(input).endsWith("/api/generate")) {
          const body = (await response.json()) as Record<string, unknown>;
          delete body.load_duration;
          return new Response(JSON.stringify(body), { status: 200 });
        }
        return response;
      },
    });
    void m;
    const lease = await patched.prepare(target(fake));
    expect(lease.loadMs).toBeGreaterThanOrEqual(25);
    lease.release();
  });
});

describe("one local call at a time", () => {
  it("queues a second call for the same model until the first is released", async () => {
    const fake = await server();
    const m = manager();
    const first = await m.prepare(target(fake));
    let secondReady = false;
    const second = m.prepare(target(fake)).then((lease) => {
      secondReady = true;
      return lease;
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(secondReady).toBe(false);
    first.release();
    const lease = await second;
    expect(secondReady).toBe(true);
    expect(lease.queuedMs).toBeGreaterThanOrEqual(50);
    lease.release();
  });

  it("lets calls for the same model overlap only when concurrency allows it", async () => {
    const fake = await server();
    const m = manager({ concurrency: 2 });
    const a = await m.prepare(target(fake));
    const b = await m.prepare(target(fake));
    let third = false;
    const pending = m.prepare(target(fake)).then((l) => ((third = true), l));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(third).toBe(false);
    a.release();
    (await pending).release();
    b.release();
  });

  it("never runs two different models at once, whatever the concurrency", async () => {
    const fake = await server({
      models: [
        { name: "a:7b", size: 4 * GIB },
        { name: "b:7b", size: 4 * GIB },
      ],
    });
    const m = manager({ concurrency: 4 });
    const a = await m.prepare(target(fake, "a:7b"));
    let b = false;
    const pending = m
      .prepare(target(fake, "b:7b"))
      .then((l) => ((b = true), l));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(b).toBe(false);
    a.release();
    (await pending).release();
    expect(b).toBe(true);
  });

  it("stops waiting when the caller aborts", async () => {
    const fake = await server();
    const m = manager();
    const first = await m.prepare(target(fake));
    const controller = new AbortController();
    const waiting = m.prepare(target(fake), controller.signal);
    controller.abort(new Error("stop"));
    await expect(waiting).rejects.toThrow("stop");
    first.release();
    // The gate still works afterwards.
    (await m.prepare(target(fake))).release();
  });

  it("unloads another model only when this one does not fit beside it", async () => {
    const fake = await server({
      models: [
        { name: "big:27b", size: 18 * GIB },
        { name: "other:14b", size: 12 * GIB },
      ],
      loaded: [{ name: "other:14b", size: 12 * GIB }],
    });
    // 32 GiB machine: 24 GiB budget; 18 GiB plus context leaves no room for 12 GiB.
    const lease = await manager().prepare(target(fake, "big:27b"));
    expect(lease.unloaded).toEqual(["other:14b"]);
    expect(fake.loaded.has("other:14b")).toBe(false);
    expect(fake.loaded.has("big:27b")).toBe(true);
    const unload = fake.requests.find(
      (r) => r.path === "/api/generate" && r.body?.keep_alive === 0,
    );
    expect(unload?.body?.model).toBe("other:14b");
    lease.release();
  });

  it("leaves the user's loaded models alone on a big machine, however large they are", async () => {
    // The review's case: 128 GiB, a 9 GiB model of the user's resident, a small model to load.
    const fake = await server({
      models: [
        { name: "qwen3:1.7b", size: 1.3 * GIB },
        { name: "users-chat:14b", size: 9 * GIB },
        { name: "users-big:70b", size: 40 * GIB },
      ],
      loaded: [
        { name: "users-chat:14b", size: 9 * GIB },
        { name: "users-big:70b", size: 40 * GIB },
      ],
    });
    const m = manager({}, 128 * GIB);
    const lease = await m.prepare(target(fake));
    expect(lease.unloaded).toEqual([]);
    expect(
      fake.requests.filter(
        (r) => r.path === "/api/generate" && r.body?.keep_alive === 0,
      ),
    ).toEqual([]);
    expect(fake.loaded.has("users-chat:14b")).toBe(true);
    expect(fake.loaded.has("users-big:70b")).toBe(true);
    lease.release();
  });

  it("leaves a small model loaded when both fit", async () => {
    const fake = await server({
      models: [
        { name: "big:14b", size: 9 * GIB },
        { name: "tiny:1b", size: 1 * GIB },
      ],
      loaded: [{ name: "tiny:1b", size: 1 * GIB }],
    });
    const lease = await manager().prepare(target(fake, "big:14b"));
    expect(lease.unloaded).toEqual([]);
    expect(fake.loaded.has("tiny:1b")).toBe(true);
    lease.release();
  });

  it("unloads the largest resident model first and stops as soon as this one fits", async () => {
    const fake = await server({
      models: [
        { name: "new:14b", size: 9 * GIB },
        { name: "a:3b", size: 2 * GIB },
        { name: "b:14b", size: 9 * GIB },
        { name: "c:3b", size: 2 * GIB },
      ],
      loaded: [
        { name: "a:3b", size: 2 * GIB },
        { name: "b:14b", size: 9 * GIB },
        { name: "c:3b", size: 2 * GIB },
      ],
    });
    // Budget 24 GiB, required 9 + 5 = 14: 10 GiB of room. Resident 13 GiB: drop b (9) and it fits.
    const lease = await manager().prepare(target(fake, "new:14b"));
    expect(lease.unloaded).toEqual(["b:14b"]);
    expect(fake.loaded.has("a:3b")).toBe(true);
    expect(fake.loaded.has("c:3b")).toBe(true);
    lease.release();
  });

  it("shares one queue between localhost and 127.0.0.1", async () => {
    const fake = await server();
    const port = new URL(fake.url).port;
    const m = manager();
    const first = await m.prepare({
      provider: "ollama",
      baseUrl: `http://localhost:${port}/`,
      model: "qwen3:1.7b",
    });
    let second = false;
    const waiting = m
      .prepare({
        provider: "ollama",
        baseUrl: `http://127.0.0.1:${port}`,
        model: "qwen3:1.7b",
      })
      .then((lease) => ((second = true), lease));
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(second).toBe(false);
    first.release();
    (await waiting).release();
    expect(second).toBe(true);
  });

  it("reports the server's origin, whatever path the target spelled", async () => {
    const fake = await server();
    const lease = await manager().prepare({
      provider: "ollama",
      baseUrl: `${fake.url}/some/path/`,
      model: "qwen3:1.7b",
    });
    expect(lease.endpoint.baseUrl).toBe(fake.url);
    lease.release();
  });
});

describe("LM Studio", () => {
  it("detects the server, lists models without sizes and warms with a one-token chat", async () => {
    const fake = await server({
      flavor: "lmstudio",
      models: [{ name: "qwen/qwen3-4b", size: 0 }],
    });
    const m = manager();
    const endpoint = localEndpoint({ provider: "lmstudio", baseUrl: fake.url });
    expect((await m.server(endpoint)).up).toBe(true);
    expect(await m.installed(endpoint)).toEqual([
      { name: "qwen/qwen3-4b", quantization: "Q4_K_M" },
    ]);
    const lease = await m.prepare({
      provider: "lmstudio",
      baseUrl: fake.url,
      model: "qwen/qwen3-4b",
    });
    expect(lease.fit?.fits).toBeUndefined();
    expect(
      fake.requests.some(
        (r) => r.path === "/v1/chat/completions" && r.body?.max_tokens === 1,
      ),
    ).toBe(true);
    lease.release();
    const missing = await m.check({
      provider: "lmstudio",
      baseUrl: fake.url,
      model: "nope",
    });
    expect(missing.problems[0]).toMatchObject({ kind: "model_not_pulled" });
    expect(missing.problems[0]!.fix).toContain("lms get nope");
  });
});
