import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetLocalGates } from "@agenthead/conductor";
import {
  GIB,
  fakeOllama,
  type FakeOllama,
  type FakeOllamaOptions,
} from "../../../test/fake-ollama.js";
import { run } from "./cli.js";
import { localLines } from "./run-command.js";

let project: string;
const servers: FakeOllama[] = [];
beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "agenthead-local-cli-"));
});
afterEach(async () => {
  resetLocalGates();
  await Promise.all(servers.splice(0).map((s) => s.close()));
  rmSync(project, { recursive: true, force: true, maxRetries: 10 });
});
/** Pin the RAM the memory check assumes, so results do not depend on the machine. */
function pinMemory(memoryGb = 32, extra: object = {}) {
  mkdirSync(join(project, ".agenthead"), { recursive: true });
  writeFileSync(
    join(project, ".agenthead", "routing.json"),
    JSON.stringify({ local: { memoryGb, ...extra } }),
  );
}
async function server(options?: FakeOllamaOptions) {
  const fake = await fakeOllama(options);
  servers.push(fake);
  return fake;
}
async function agenthead(args: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(args, {
    cwd: project,
    stdin: Readable.from([]),
    stdout: { write: (chunk) => void (stdout += chunk.toString()) },
    stderr: { write: (chunk) => void (stderr += chunk.toString()) },
  });
  return { code, stdout, stderr };
}

describe("agenthead local list", () => {
  it("shows the server, installed models with sizes, what is loaded and the memory budget", async () => {
    const fake = await server({
      version: "0.40.21",
      models: [
        { name: "qwen3:1.7b", size: 1.4 * GIB },
        { name: "big:27b", size: 18 * GIB },
      ],
      loaded: [{ name: "qwen3:1.7b", size: 3 * GIB }],
    });
    const result = await agenthead(["local", "list", "--url", fake.url]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      "ollama at " + fake.url + ": up (version 0.40.21)",
    );
    expect(result.stdout).toContain(
      "qwen3:1.7b  1.4 GiB  2.0B Q4_K_M  [loaded]",
    );
    expect(result.stdout).toContain("big:27b  18.0 GiB");
    expect(result.stdout).toMatch(
      /Memory: .* RAM, .* safety margin, .* budget; assumed context 32768 tokens; 1 local call at a time/,
    );
  });

  it("emits JSON", async () => {
    const fake = await server();
    const result = await agenthead([
      "local",
      "list",
      "--url",
      fake.url,
      "--json",
    ]);
    const data = JSON.parse(result.stdout) as {
      installed: { name: string }[];
      memory: { concurrency: number };
    };
    expect(data.installed.map((m) => m.name)).toEqual(["qwen3:1.7b"]);
    expect(data.memory.concurrency).toBe(1);
  });

  it("exits 1 with the start command when the server is down", async () => {
    const result = await agenthead([
      "local",
      "list",
      "--url",
      "http://127.0.0.1:9",
    ]);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("not reachable");
    expect(result.stdout).toContain("brew services start ollama");
  });

  it("suggests a pull when nothing is installed", async () => {
    const fake = await server({ models: [] });
    const result = await agenthead(["local", "list", "--url", fake.url]);
    expect(result.stdout).toContain("ollama pull");
  });

  it("uses the routing config's local settings", async () => {
    const fake = await server();
    mkdirSync(join(project, ".agenthead"));
    writeFileSync(
      join(project, ".agenthead", "routing.json"),
      JSON.stringify({ local: { contextTokens: 65536, concurrency: 2 } }),
    );
    const result = await agenthead(["local", "list", "--url", fake.url]);
    expect(result.stdout).toContain(
      "assumed context 65536 tokens; 2 local call at a time",
    );
  });
});

describe("agenthead local check", () => {
  it("passes for an installed model that fits", async () => {
    pinMemory();
    const fake = await server();
    const result = await agenthead([
      "local",
      "check",
      "qwen3:1.7b",
      "--url",
      fake.url,
    ]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      "Model qwen3:1.7b: installed, 1.4 GiB, not loaded",
    );
    expect(result.stdout).toContain("fits in the");
    expect(result.stdout).toContain("OK: this model can be used.");
  });

  it("prints the exact pull command for a model that is not installed", async () => {
    const fake = await server();
    const result = await agenthead([
      "local",
      "check",
      "qwen3.8:27b-mlx",
      "--url",
      fake.url,
    ]);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("Fix: ollama pull qwen3.8:27b-mlx");
    expect(fake.requests.some((r) => r.path.includes("pull"))).toBe(false);
  });

  it("fails a model that does not fit", async () => {
    const fake = await server({
      models: [{ name: "huge:70b", size: 400 * GIB }],
    });
    const result = await agenthead([
      "local",
      "check",
      "huge:70b",
      "--url",
      fake.url,
      "--json",
    ]);
    expect(result.code).toBe(1);
    const data = JSON.parse(result.stdout) as {
      ok: boolean;
      problems: { kind: string }[];
    };
    expect(data.ok).toBe(false);
    expect(data.problems[0]!.kind).toBe("out_of_memory");
  });

  it("rejects a remote server address and an unknown provider", async () => {
    expect(
      (
        await agenthead([
          "local",
          "check",
          "m",
          "--url",
          "http://10.0.0.5:11434",
        ])
      ).code,
    ).toBe(2);
    expect(
      (await agenthead(["local", "check", "m", "--provider", "vllm"])).code,
    ).toBe(2);
    expect((await agenthead(["local", "check"])).code).toBe(2);
    expect((await agenthead(["local"])).code).toBe(2);
  });
});

describe("agenthead local warm", () => {
  it("loads the model and reports the load time", async () => {
    pinMemory();
    const fake = await server({ loadMs: 2300 });
    const result = await agenthead([
      "local",
      "warm",
      "qwen3:1.7b",
      "--url",
      fake.url,
    ]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      "qwen3:1.7b loaded in 2.3 s and kept for 30m.",
    );
    expect(fake.loaded.has("qwen3:1.7b")).toBe(true);
  });

  it("says so when it was already loaded", async () => {
    pinMemory();
    const fake = await server({
      loaded: [{ name: "qwen3:1.7b", size: 3 * GIB }],
    });
    const result = await agenthead([
      "local",
      "warm",
      "qwen3:1.7b",
      "--url",
      fake.url,
      "--json",
    ]);
    expect(JSON.parse(result.stdout)).toMatchObject({
      wasLoaded: true,
      loadMs: 0,
    });
  });

  it("reports a missing model with the pull command and exits 1", async () => {
    const fake = await server();
    const result = await agenthead([
      "local",
      "warm",
      "nope:1b",
      "--url",
      fake.url,
    ]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Fix: ollama pull nope:1b");
  });

  it("unloads another large model to make room", async () => {
    const fake = await server({
      models: [
        { name: "big:27b", size: 18 * GIB },
        { name: "other:14b", size: 12 * GIB },
      ],
      loaded: [{ name: "other:14b", size: 12 * GIB }],
    });
    // 32 GiB leaves a 24 GiB budget: big:27b (18 + 5 KV) fits only once other:14b goes.
    pinMemory(32);
    const result = await agenthead([
      "local",
      "warm",
      "big:27b",
      "--url",
      fake.url,
    ]);
    expect(result.stdout).toContain("Unloaded other:14b to make room");
  });
});

describe("agenthead run output about local models", () => {
  const attempt = (extra: object) =>
    ({
      role: "implement",
      agent: "codex",
      model: "big:27b",
      provider: "ollama",
      usage: { inputTokens: 1, outputTokens: 1 },
      ...extra,
    }) as never;
  it("prints which models were unloaded to make room, where they were unloaded", () => {
    const lines = localLines({
      attempts: [
        attempt({
          role: "plan",
          local: { unloaded: ["other:14b", "third:3b"] },
        }),
        attempt({ local: { unloaded: [] } }),
        { role: "verify", agent: "claude-code", model: "opus" },
      ],
    } as never);
    expect(lines).toEqual([
      "Unloaded other:14b to make room for big:27b (before the plan call)",
      "Unloaded third:3b to make room for big:27b (before the plan call)",
    ]);
  });

  it("prints nothing about unloads when nothing was unloaded", () => {
    expect(
      localLines({ attempts: [attempt({ local: { unloaded: [] } })] } as never),
    ).toEqual([]);
  });
});
