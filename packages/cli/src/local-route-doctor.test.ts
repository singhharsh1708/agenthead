import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { AgentStatus, LocalCheck } from "@agenthead/conductor";
import { LocalModelError } from "@agenthead/conductor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "./cli.js";
import { checkDoctor } from "./doctor-command.js";
import {
  doctorProbes,
  routingInventory,
  type DoctorProbes,
} from "./doctor-probes.js";
import { version } from "./version.js";

let root: string;
beforeEach(() => {
  root = realpathSync.native(
    mkdtempSync(join(tmpdir(), "agenthead-local-doctor-")),
  );
  vi.stubEnv("CODEX_HOME", join(root, "user-codex"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});

const GIB = 1024 ** 3;
const agents = (devin?: Partial<AgentStatus>): AgentStatus[] => [
  ...["claude", "codex", "cursor"].map((id) => ({
    id,
    name: id,
    binary: `/bin/${id}`,
    installed: true,
    loggedIn: true as boolean | null,
    status: "available" as const,
  })),
  ...(devin
    ? [
        {
          id: "devin-cli",
          name: "Devin CLI",
          binary: "/bin/devin",
          installed: true,
          loggedIn: true as boolean | null,
          status: "available" as const,
          ...devin,
        },
      ]
    : []),
];
function probes(
  config: unknown,
  overrides: Partial<DoctorProbes> = {},
  clients = agents(),
): DoctorProbes {
  return {
    ...doctorProbes,
    nodeVersion: () => "22.0.0",
    resolveRoot: () => root,
    findBinary: async (name) => `/bin/${name}`,
    version: async () => version,
    storeExists: () => true,
    store: () => ({
      schemaVersion: 6,
      expectedSchemaVersion: 6,
      integrity: ["ok"],
    }),
    git: async () => true,
    workspace() {},
    secrets() {},
    clients: async () => clients,
    codexTrust: () => true,
    config: () => ({ command: "agenthead-mcp", args: [root] }),
    handshake: async () => "ok",
    graph: () => ({ files: 1, stale: [], filesWithErrors: [] }),
    routingConfig: () => config as never,
    ...overrides,
  };
}
const localConfig = {
  profiles: {
    coding: [
      {
        agent: "codex",
        model: "qwen3:1.7b",
        effort: "high",
        provider: "ollama",
      },
    ],
    strongest: [
      { agent: "claude-code", model: "claude-opus-5-5", effort: "high" },
    ],
  },
};
const fit = (fits: boolean) => ({
  fits,
  modelBytes: 18 * GIB,
  contextBytes: 2 * GIB,
  contextTokens: 32768,
  requiredBytes: 20 * GIB,
  totalBytes: 32 * GIB,
  marginBytes: 8 * GIB,
  budgetBytes: 24 * GIB,
  message: `20.0 GiB ${fits ? "fits in" : "exceeds"} the 24.0 GiB budget`,
});
const check = (overrides: Partial<LocalCheck> = {}): LocalCheck => ({
  endpoint: { provider: "ollama", baseUrl: "http://localhost:11434" },
  model: "qwen3:1.7b",
  server: { up: true, version: "0.40.21" },
  installed: { name: "qwen3:1.7b", sizeBytes: 18 * GIB },
  fit: fit(true),
  problems: [],
  ...overrides,
});
const status = (result: Awaited<ReturnType<typeof checkDoctor>>, id: string) =>
  result.checks.find((c) => c.id === id);

describe("doctor and local models", () => {
  it("adds nothing, and probes nothing, when routing names no local model", async () => {
    const localCheck = vi.fn();
    const result = await checkDoctor(root, probes({}, { localCheck }));
    expect(result.checks.some((c) => c.id.startsWith("local."))).toBe(false);
    expect(localCheck).not.toHaveBeenCalled();
  });

  it("reports server up, models present and that they fit", async () => {
    const result = await checkDoctor(
      root,
      probes(localConfig, { localCheck: async () => check() }),
    );
    expect(status(result, "local.server")).toMatchObject({ status: "ok" });
    expect(status(result, "local.server")!.message).toContain(
      "ollama at http://localhost:11434",
    );
    expect(status(result, "local.models")).toMatchObject({ status: "ok" });
    expect(status(result, "local.models")!.message).toContain("qwen3:1.7b");
    expect(status(result, "local.memory")).toMatchObject({ status: "ok" });
    expect(status(result, "local.memory")!.message).toContain("fits in");
  });

  it("warns that a down server means falling back, with the command to start it", async () => {
    const down = check({
      server: { up: false, error: "refused" },
      installed: undefined,
      fit: undefined,
      problems: [
        new LocalModelError(
          "server_down",
          "not reachable",
          "brew services start ollama",
        ),
      ],
    });
    const result = await checkDoctor(
      root,
      probes(localConfig, { localCheck: async () => down }),
    );
    expect(status(result, "local.server")).toMatchObject({
      status: "warn",
      fix: "brew services start ollama",
    });
    expect(status(result, "local.server")!.message).toContain("fall back");
    expect(status(result, "local.models")).toMatchObject({ status: "skip" });
    expect(status(result, "local.memory")).toMatchObject({ status: "skip" });
    expect(result.exitCode).toBe(2);
  });

  it("warns about a model that is not pulled, with the exact pull command", async () => {
    const missing = check({
      installed: undefined,
      fit: undefined,
      problems: [
        new LocalModelError(
          "model_not_pulled",
          "not installed",
          "ollama pull qwen3:1.7b",
        ),
      ],
    });
    const result = await checkDoctor(
      root,
      probes(localConfig, { localCheck: async () => missing }),
    );
    expect(status(result, "local.models")).toMatchObject({
      status: "warn",
      fix: "ollama pull qwen3:1.7b",
    });
  });

  it("fails a model that does not fit in memory", async () => {
    const big = check({
      fit: fit(false),
      problems: [new LocalModelError("out_of_memory", "does not fit")],
    });
    const result = await checkDoctor(
      root,
      probes(localConfig, { localCheck: async () => big }),
    );
    expect(status(result, "local.memory")).toMatchObject({ status: "fail" });
    expect(status(result, "local.memory")!.message).toContain("exceeds");
    expect(result.exitCode).toBe(1);
  });

  it("makes a logged-out agent available for its local models only", () => {
    const loggedOut = agents().map((a) =>
      a.id === "codex" ? { ...a, loggedIn: false } : a,
    );
    const inventory = routingInventory(loggedOut, localConfig as never);
    expect(inventory.find((a) => a.agent === "codex")).toEqual({
      agent: "codex",
      status: "available",
      models: ["qwen3:1.7b"],
    });
    expect(
      routingInventory(loggedOut, {}).find((a) => a.agent === "codex")!.status,
    ).toBe("unavailable");
  });
});

describe("doctor and the Devin CLI", () => {
  const devinConfig = {
    profiles: {
      coding: [{ agent: "devin-cli", model: "default", effort: "high" }],
    },
  };
  it("checks nothing unless routing names devin-cli", async () => {
    const result = await checkDoctor(root, probes({}, {}, agents({})));
    expect(result.checks.some((c) => c.id.startsWith("devin-cli"))).toBe(false);
  });

  it("reports installed with its version and the login state", async () => {
    const ok = await checkDoctor(
      root,
      probes(
        devinConfig,
        { devinVersion: async () => "devin 3000.17.16 (fd34b432f577)" },
        agents({}),
      ),
    );
    expect(status(ok, "devin-cli.installed")).toMatchObject({ status: "ok" });
    expect(status(ok, "devin-cli.installed")!.message).toContain(
      "devin 3000.17.16",
    );
    expect(status(ok, "devin-cli.login")).toMatchObject({ status: "ok" });
  });

  it("tells you to run devin auth login when logged out", async () => {
    const result = await checkDoctor(
      root,
      probes(
        devinConfig,
        { devinVersion: async () => "devin 1" },
        agents({ loggedIn: false }),
      ),
    );
    expect(status(result, "devin-cli.login")).toMatchObject({
      status: "warn",
      fix: "devin auth login",
    });
    expect(status(result, "devin-cli.login")!.message).toContain(
      "devin auth login",
    );
  });

  it("warns when the binary is missing", async () => {
    const result = await checkDoctor(
      root,
      probes(
        devinConfig,
        {},
        agents({
          installed: false,
          binary: null,
          loggedIn: null,
          status: "not-installed",
        }),
      ),
    );
    expect(status(result, "devin-cli.installed")).toMatchObject({
      status: "warn",
    });
    expect(status(result, "devin-cli.login")).toMatchObject({ status: "skip" });
  });
});

describe("agenthead route with a local model", () => {
  async function route(args: string[]) {
    let stdout = "";
    const code = await run(args, {
      cwd: root,
      stdin: Readable.from([]),
      stdout: { write: (chunk) => void (stdout += chunk.toString()) },
      stderr: { write() {} },
    });
    return { code, stdout };
  }
  function setConfig(value: unknown) {
    mkdirSync(join(root, ".agenthead"), { recursive: true });
    writeFileSync(
      join(root, ".agenthead", "routing.json"),
      JSON.stringify(value),
    );
  }
  const cfg = {
    profiles: {
      small: [
        {
          agent: "codex",
          model: "qwen3:1.7b",
          effort: "medium",
          provider: "ollama",
        },
      ],
      coding: [
        {
          agent: "codex",
          model: "qwen3:1.7b",
          effort: "medium",
          provider: "ollama",
        },
        { agent: "claude-code", model: "claude-sonnet-5-5", effort: "high" },
      ],
      strongest: [
        { agent: "claude-code", model: "claude-opus-5-5", effort: "high" },
      ],
    },
  };

  it("says a local model was chosen, that it costs nothing, how it falls back and how to check it", async () => {
    setConfig(cfg);
    const result = await route(["route", "Fix a parser bug"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      "implement: codex / qwen3:1.7b / medium [local: ollama, $0]",
    );
    expect(result.stdout).toContain(
      "fallback: claude-code / claude-sonnet-5-5 / high",
    );
    expect(result.stdout).toContain("Runs locally on ollama: no API cost");
    expect(result.stdout).toContain(
      "Local models in this plan: ollama/qwen3:1.7b",
    );
    expect(result.stdout).toContain("falls back to the next choice");
    expect(result.stdout).toContain("agenthead local check qwen3:1.7b");
    expect(result.stdout).toContain(
      "verify: claude-code / claude-opus-5-5 / high",
    );
    expect(result.stdout).not.toContain(
      "verify: claude-code / claude-opus-5-5 / high [local",
    );
  });

  it("lists the local models in JSON, and stays silent for a cloud-only plan", async () => {
    setConfig(cfg);
    const data = JSON.parse(
      (await route(["route", "Fix a parser bug", "--json"])).stdout,
    ) as { localModels: { provider: string; model: string; baseUrl: null }[] };
    expect(data.localModels).toEqual([
      { provider: "ollama", baseUrl: null, model: "qwen3:1.7b" },
    ]);
    rmSync(join(root, ".agenthead"), { recursive: true });
    const plain = await route(["route", "Fix a parser bug"]);
    expect(plain.stdout).not.toContain("Local models");
    expect(plain.stdout).not.toContain("[local");
  });

  it("rejects an invalid local target in routing.json", async () => {
    setConfig({
      profiles: {
        coding: [
          { agent: "cursor", model: "m", effort: "high", provider: "ollama" },
        ],
      },
    });
    expect((await route(["route", "Fix a bug"])).code).toBe(1);
  });
});
