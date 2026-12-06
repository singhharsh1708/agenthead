import { symlinkSync } from "../../../test/helpers.js";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EvidenceStore } from "@agenthead/core";
import {
  snapshotStorage,
  storageChanges,
  CommandAgentAdapter,
  type AgentAdapter,
  type RunDependencies,
} from "@agenthead/conductor";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApprovalRequired, events, requireApproval } from "./audit.js";
import { outputFilter } from "./adapters.js";
import { parseGitleaks, parseOsv, parseSarif, parseSbom } from "./findings.js";
import { fixFinding } from "./fix.js";
import {
  cleanEnv,
  runProcess,
  scanWorkspace,
  type ProcessRunner,
} from "./runner.js";
import {
  defaultScope,
  initScope,
  ScopeGuard,
  scopeFile,
  validateScope,
} from "./scope.js";
import { Security } from "./security.js";
import { authorise, withApprovals } from "../test/approval.js";

const fixture = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)),
    "utf8",
  );
let root: string;
let store: EvidenceStore;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agenthead-security-test-"));
  store = new EvidenceStore(root);
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});
function source(path: string, content = "fixture\n") {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}
function configure(update: (scope: ReturnType<typeof defaultScope>) => void) {
  const scope = defaultScope();
  update(scope);
  mkdirSync(dirname(join(root, scopeFile)), { recursive: true });
  writeFileSync(join(root, scopeFile), JSON.stringify(scope));
}
const fakeBinary = async (tool: string) => `/trusted/${tool}`;
const fixtureRunner: ProcessRunner = async (request) => {
  const tool = request.binary.split("/").at(-1)!;
  const names: Record<string, string> = {
    semgrep: "semgrep.sarif",
    gitleaks: "gitleaks.json",
    "osv-scanner": "osv.json",
    syft: "syft.json",
  };
  if (tool === "gitleaks")
    writeFileSync(
      request.argv[request.argv.indexOf("--report-path") + 1]!,
      fixture(names[tool]!),
    );
  return {
    stdout: fixture(names[tool]!),
    stderr: "",
    exitCode: tool === "syft" ? 0 : 1,
  };
};
function sources() {
  source("packages/bench/tasks/security/sql-injection/app.py");
  source("packages/bench/tasks/security/fake-secret/app.py");
  source("package-lock.json", "{}\n");
}

describe("authorization scope", () => {
  it("defaults to workspace only, offline, with validated sandbox limits", () => {
    expect(initScope(root)).toEqual(defaultScope());
    expect(() => new ScopeGuard(root).path("../outside")).toThrow();
    expect(() => new ScopeGuard(root).path(".env")).toThrow();
    expect(() =>
      new ScopeGuard(root).path(".agenthead/agenthead.db"),
    ).toThrow();
    expect(() => new ScopeGuard(root).path(".git/config")).toThrow();
    expect(() => new ScopeGuard(root).network(["https://example.com"])).toThrow(
      /Network refused/,
    );
    expect(() =>
      validateScope({ ...defaultScope(), allowNetwork: true }, root),
    ).toThrow(/explicit/);
    expect(() =>
      validateScope({ ...defaultScope(), bogus: true }, root),
    ).toThrow(/Unknown/);
    expect(() =>
      validateScope(
        {
          ...defaultScope(),
          sandbox: { ...defaultScope().sandbox, timeoutMs: 0 },
        },
        root,
      ),
    ).toThrow(/timeoutMs/);
  });
  it("refuses paths outside narrowed scope, escaping links and redirected config", async () => {
    source("src/good.ts");
    source("other.ts");
    configure((scope) => {
      scope.allowedPaths = ["src"];
    });
    const service = new Security(root, store, {
      findBinary: fakeBinary,
      runner: fixtureRunner,
    });
    await expect(service.scan({ paths: ["other.ts"] })).rejects.toThrow(
      /outside security scope/,
    );
    await expect(service.scan({ paths: ["../outside"] })).rejects.toThrow();
    symlinkSync(tmpdir(), join(root, "escape"));
    expect(() => service.guard().path("escape/file")).toThrow();
    rmSync(join(root, scopeFile));
    symlinkSync(join(root, "other.ts"), join(root, scopeFile));
    expect(() => service.guard()).toThrow(/symbolic link/i);
  });
  it("copies only allowed regular files and refuses unlisted tools", () => {
    source("src/ok.py");
    source(".env", "credential");
    source("unapproved.py");
    source("src/.syft.yaml", "malicious: config");
    configure((scope) => {
      scope.allowedPaths = ["src"];
      scope.tools = ["semgrep"];
    });
    const guard = new ScopeGuard(root);
    const w = scanWorkspace(guard, ["src"]);
    try {
      expect(w.files).toEqual(["src/ok.py"]);
    } finally {
      w.dispose();
    }
    expect(() => guard.tool("gitleaks")).toThrow(/allow-list/);
  });
  it("requires exact declared network targets", () => {
    configure((scope) => {
      scope.allowNetwork = true;
      scope.networkTargets = ["http://127.0.0.1:3000"];
      scope.expires = "2099-01-01";
      scope.authorised_by = "test owner";
    });
    const guard = new ScopeGuard(root);
    expect(() => guard.network(["http://127.0.0.1:3000"])).not.toThrow();
    expect(() => guard.network(["https://third-party.invalid"])).toThrow(
      /Network refused/,
    );
  });
});

describe("recorded output adapters and benchmark fixtures", () => {
  it("normalizes semgrep SARIF, generic SARIF, gitleaks, OSV and Syft without real tools", () => {
    const semgrep = parseSarif(fixture("semgrep.sarif"), "semgrep")[0]!;
    expect(semgrep).toMatchObject({
      tool: "semgrep",
      severity: "high",
      cwe: ["CWE-89"],
      startLine: 3,
      endLine: 3,
      file: "packages/bench/tasks/security/sql-injection/app.py",
    });
    expect(semgrep.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(parseSarif(fixture("semgrep.sarif"), "semgrep")[0]).toEqual(semgrep);
    expect(parseSarif(fixture("generic.sarif"))[0]).toMatchObject({
      tool: "fixture-scanner",
      rule: "test-rule",
      severity: "medium",
      file: "src/app.ts",
      cwe: ["CWE-79"],
      startLine: 1,
      endLine: 2,
    });
    expect(parseGitleaks(fixture("gitleaks.json"))[0]).toMatchObject({
      tool: "gitleaks",
      file: "packages/bench/tasks/security/fake-secret/app.py",
      startLine: 2,
      cwe: ["CWE-798"],
    });
    expect(parseOsv(fixture("osv.json"))[0]).toMatchObject({
      tool: "osv-scanner",
      severity: "high",
      cve: ["CVE-2026-00001"],
      file: "package-lock.json",
    });
    expect(parseSbom(fixture("syft.json"))).toMatchObject({
      bomFormat: "CycloneDX",
    });
    for (const path of [
      semgrep.file!,
      parseGitleaks(fixture("gitleaks.json"))[0]!.file!,
    ])
      expect(
        readFileSync(
          fileURLToPath(new URL(`../../../${path}`, import.meta.url)),
          "utf8",
        ),
      ).toContain("TEST FIXTURE");
  });
  it("rejects malformed output and remote SARIF locations", () => {
    expect(() => parseSarif('{"version":"1"}')).toThrow();
    expect(() => parseGitleaks("{}")).toThrow();
    expect(() => parseOsv("{}")).toThrow();
    expect(() => parseSbom("{}")).toThrow();
    expect(() =>
      parseSarif(
        fixture("semgrep.sarif").replace(
          "packages/bench/tasks/security/sql-injection/app.py",
          "https://example.com/sample",
        ),
      ),
    ).toThrow(/local file/);
  });
  it("redacts scanner-identified secrets using the existing filter, including unknown formats", () => {
    const raw = JSON.stringify([
      {
        Secret: "unusual-short-value",
        Match: "key=unusual-short-value",
        Description: "unusual-short-value",
      },
    ]);
    expect(outputFilter("gitleaks", raw).redact(raw)).not.toContain(
      "unusual-short-value",
    );
    expect(
      outputFilter("gitleaks", fixture("gitleaks.json")).redact(
        fixture("gitleaks.json"),
      ),
    ).not.toContain("AKIAFAKEFAKEFAKEFAKE");
  });
});

it("ingests generic SARIF as evidence, preserving the originating tool and enforcing locations", () => {
  source("src/app.ts");
  source("report.sarif", fixture("generic.sarif"));
  const service = new Security(root, store);
  expect(service.ingestSarif("report.sarif")[0]).toMatchObject({
    tool: "fixture-scanner",
    file: "src/app.ts",
  });
  expect(
    events(store).find((event) => event.action === "sarif_ingested")
      ?.evidenceId,
  ).toBeDefined();
  source(
    "report.sarif",
    fixture("generic.sarif").replace("src/app.ts", "../outside.ts"),
  );
  expect(service.ingestSarif("report.sarif")).toEqual([]);
});

it("observes actual native agent argv and exit code through the existing adapter", async () => {
  const adapter = new CommandAgentAdapter({
    command: [process.execPath, "-e", "process.stdout.write('done')"],
    name: "fixture-agent",
  });
  const observations: {
    phase: string;
    binary: string;
    argv: readonly string[];
    exitCode?: number | null;
  }[] = [];
  const result = await adapter.run({
    cwd: root,
    prompt: "fixture",
    onProcess: (event) => observations.push(event),
  });
  expect(result.exitCode).toBe(0);
  expect(observations.map((event) => event.phase)).toEqual([
    "started",
    "finished",
  ]);
  expect(observations[0]?.argv).toEqual(["-e", "process.stdout.write('done')"]);
  expect(observations[1]?.exitCode).toBe(0);
});

describe("audit and approval", () => {
  it("appends findings, scanner evidence and events without changing protected storage", async () => {
    sources();
    initScope(root);
    const before = snapshotStorage(root);
    const service = new Security(root, store, {
      findBinary: fakeBinary,
      runner: fixtureRunner,
    });
    const result = await service.scan({
      tools: ["semgrep", "gitleaks", "osv-scanner", "syft"],
    });
    expect(result.tools.map((tool) => tool.status)).toEqual([
      "completed",
      "completed",
      "completed",
      "completed",
    ]);
    expect(service.findings()).toHaveLength(3);
    expect(service.findings("high")).toHaveLength(3);
    expect(events(store).map((event) => event.action)).toEqual(
      expect.arrayContaining([
        "scan_started",
        "scan_finished",
        "tool_invoked",
        "tool_finished",
        "finding_recorded",
        "sbom_recorded",
      ]),
    );
    expect(storageChanges(root, before)).toEqual([]);
    const gitleaks = result.tools.find((tool) => tool.tool === "gitleaks")!;
    expect(
      store.getOriginal(gitleaks.evidenceId!).bytes.toString(),
    ).not.toContain("AKIAFAKEFAKEFAKEFAKE");
  });
  it("skips missing binaries and fails closed on timeout, output cap or invalid output", async () => {
    expect(
      (
        await new Security(root, store, {
          findBinary: async () => undefined,
        }).scan()
      ).tools.every((tool) => tool.status === "skipped"),
    ).toBe(true);
    for (const result of [
      { timedOut: true },
      { capped: true },
      { stdout: "{}" },
      { exitCode: 2 },
    ]) {
      const service = new Security(root, store, {
        findBinary: fakeBinary,
        runner: async () => ({
          stdout: "",
          stderr: "",
          exitCode: 0,
          ...result,
        }),
      });
      expect(
        (await service.scan({ tools: ["semgrep"] })).tools[0]?.status,
      ).toBe("error");
    }
  });
  it("denies non-interactive operations, supports exact prior IDs once, and rejects stale scope", async () => {
    const guard = new ScopeGuard(root);
    let id = "";
    await expect(
      requireApproval(
        store,
        guard,
        "execute sample",
        { sample: "fake" },
        {
          onRequest: (request) => {
            id = request.id;
          },
        },
      ),
    ).rejects.toBeInstanceOf(ApprovalRequired);
    await expect(
      requireApproval(
        store,
        guard,
        "execute sample",
        { sample: "fake" },
        { approve: id },
      ),
    ).rejects.toThrow(/unauthorised/);
    expect((await authorise(root, id)).code).toBe(0);
    await requireApproval(
      store,
      guard,
      "execute sample",
      { sample: "fake" },
      { approve: id },
    );
    await expect(
      requireApproval(
        store,
        guard,
        "execute sample",
        { sample: "fake" },
        { approve: id },
      ),
    ).rejects.toThrow(/consumed/);
    await expect(
      requireApproval(store, guard, "network", {}),
    ).rejects.toBeInstanceOf(ApprovalRequired);
    await expect(
      requireApproval(
        store,
        guard,
        "network",
        {},
        {
          onRequest: (request) => {
            id = request.id;
          },
        },
      ),
    ).rejects.toThrow();
    configure((scope) => {
      scope.tools = [];
    });
    await expect(
      requireApproval(
        store,
        new ScopeGuard(root),
        "network",
        {},
        { approve: id },
      ),
    ).rejects.toThrow(/stale/);
    expect(events(store).map((event) => event.action)).toEqual(
      expect.arrayContaining([
        "approval_requested",
        "approval_denied",
        "approval_authorised",
        "approval_granted",
      ]),
    );
  });
  it("enforces process timeout and byte cap with real local harmless processes", async () => {
    const base = {
      binary: process.execPath,
      cwd: root,
      env: cleanEnv(root),
      timeoutMs: 1000,
      maxOutputBytes: 100,
    };
    expect(
      (
        await runProcess({
          ...base,
          argv: ["-e", "process.stdout.write('x'.repeat(10000))"],
        })
      ).capped,
    ).toBe(true);
    expect(
      (
        await runProcess({
          ...base,
          timeoutMs: 30,
          argv: ["-e", "setInterval(()=>{},1000)"],
        })
      ).timedOut,
    ).toBe(true);
  });
});

function fakeAgents(): RunDependencies {
  const adapter = (name: string): AgentAdapter => ({
    name,
    run: async (request) => {
      const role =
        request.permissions === "read-only"
          ? "plan"
          : request.prompt.includes("VERDICT:")
            ? "verify"
            : "implement";
      if (role === "implement")
        writeFileSync(join(request.cwd, "app.py"), "# parameterized query\n");
      return {
        exitCode: 0,
        changedFiles: [],
        finalMessage:
          role === "plan"
            ? "Use query parameters, then verify."
            : role === "verify"
              ? 'Source is safely parameterized.\nCHECK: {"command":"node check.cjs","exitCode":0,"output":"pass"}\nVERDICT: SHIP'
              : "Replaced unsafe query with parameters.",
        stdoutTail: "",
        stderrTail: "",
        timedOut: false,
      };
    },
  });
  return {
    adapters: [adapter("author"), adapter("reviewer")],
    agents: [{ agent: "author" }, { agent: "reviewer" }],
    routingConfig: {
      profiles: {
        strongest: [
          { agent: "reviewer", model: "review-model", effort: "high" },
          { agent: "author", model: "author-model", effort: "high" },
        ],
        coding: [{ agent: "author", model: "author-model", effort: "high" }],
      },
    },
  };
}
async function fixService(testFails = false) {
  source("app.py", "# unsafe SQL query\n");
  source("check.cjs", testFails ? "process.exit(1)\n" : "process.exit(0)\n");
  configure((scope) => {
    scope.tools.push("node", "author", "reviewer");
    scope.sandbox.testCommand = ["node", "check.cjs"];
  });
  // Only scanner calls are faked. Git and project test execution stay real.
  const runner: ProcessRunner = async (request) =>
    request.binary === "/trusted/semgrep"
      ? {
          stdout:
            '{"version":"2.1.0","runs":[{"tool":{"driver":{"name":"semgrep"}},"results":[]}]}',
          stderr: "",
          exitCode: 0,
        }
      : runProcess(request);
  const service = new Security(root, store, { findBinary: fakeBinary, runner });
  const raw = fixture("semgrep.sarif").replace(
    "packages/bench/tasks/security/sql-injection/app.py",
    "app.py",
  );
  const finding = parseSarif(raw, "semgrep")[0]!;
  service.recordFinding(service.guard(), finding, "fixture");
  return { service, finding };
}
describe("security remediation with fake agents and scanner", () => {
  it("uses conductor routing and review, verifies scanner/tests, defaults deny and resumes a stored patch", async () => {
    const { service, finding } = await fixService();
    const dependencies = fakeAgents();
    const approval = (request: { operation: string }) =>
      request.operation === "execute security remediation";
    let patchApproval = "";
    await expect(
      fixFinding(service, finding.id, dependencies),
    ).rejects.toBeInstanceOf(ApprovalRequired);
    await expect(
      withApprovals(
        root,
        (options) =>
          fixFinding(service, finding.id, dependencies, {
            ...options,
            onRequest: (request) => {
              if (request.operation === "apply security patch")
                patchApproval = request.id;
            },
          }),
        approval,
      ),
    ).rejects.toBeInstanceOf(ApprovalRequired);
    expect(patchApproval).toMatch(/^security-/);
    expect(readFileSync(join(root, "app.py"), "utf8")).toContain("unsafe SQL");
    await expect(
      fixFinding(service, finding.id, dependencies, { approve: patchApproval }),
    ).rejects.toThrow(/unauthorised/);
    expect((await authorise(root, patchApproval)).code).toBe(0);
    await expect(
      fixFinding(service, finding.id, dependencies, {
        approve: patchApproval,
        maxRounds: 3,
      }),
    ).rejects.toThrow(/mismatched/);
    const result = await fixFinding(service, finding.id, dependencies, {
      approve: patchApproval,
    });
    expect(result.status).toBe("applied");
    expect(
      store.taskStatus(`sec-${finding.fingerprint.slice(0, 8)}`).verified,
    ).toBe(true);
    expect(readFileSync(join(root, "app.py"), "utf8")).toContain(
      "parameterized",
    );
    expect(events(store).map((event) => event.action)).toContain(
      "remediation_verified",
    );
    await expect(
      fixFinding(service, finding.id, dependencies, { approve: patchApproval }),
    ).rejects.toThrow();
  });
  it("refuses patches when project tests fail", async () => {
    const { service, finding } = await fixService(true);
    await expect(
      withApprovals(root, (options) =>
        fixFinding(service, finding.id, fakeAgents(), options),
      ),
    ).rejects.toThrow(/Project tests failed/);
    expect(readFileSync(join(root, "app.py"), "utf8")).toContain("unsafe SQL");
  });
  it("does not apply stale candidates", async () => {
    const { service, finding } = await fixService();
    let id = "";
    await expect(
      withApprovals(
        root,
        (options) =>
          fixFinding(service, finding.id, fakeAgents(), {
            ...options,
            onRequest: (request) => {
              id = request.id;
            },
          }),
        (request) => request.operation.startsWith("execute"),
      ),
    ).rejects.toThrow(/approval required/);
    source("check.cjs", "// changed after verification\n");
    await expect(
      fixFinding(service, finding.id, fakeAgents(), { approve: id }),
    ).rejects.toThrow(/Workspace changed/);
  });
});

it("can apply a secret-removal patch without persisting the removed credential", async () => {
  const { service } = await fixService();
  source("app.py", 'api_key = "AKIAFAKEFAKEFAKEFAKE"\n');
  const runner: ProcessRunner = async (request) => {
    if (request.binary === "/trusted/gitleaks") {
      writeFileSync(
        request.argv[request.argv.indexOf("--report-path") + 1]!,
        "[]",
      );
      return { stdout: "", stderr: "", exitCode: 0 };
    }
    return runProcess(request);
  };
  const secretService = new Security(root, store, {
    ...service.dependencies,
    runner,
  });
  const finding = parseGitleaks(
    fixture("gitleaks.json").replace(
      "packages/bench/tasks/security/fake-secret/app.py",
      "app.py",
    ),
  )[0]!;
  secretService.recordFinding(secretService.guard(), finding, "fixture");
  const result = await withApprovals(root, (options) =>
    fixFinding(secretService, finding.id, fakeAgents(), options),
  );
  expect(result.status).toBe("applied");
  expect(store.get(result.evidenceId)?.content).not.toContain(
    "AKIAFAKEFAKEFAKEFAKE",
  );
  expect(readFileSync(join(root, "app.py"), "utf8")).not.toContain(
    "AKIAFAKEFAKEFAKEFAKE",
  );
});

it("keeps a verifier's SHIP unverified when the host rescan still finds the original fingerprint", async () => {
  const { service, finding } = await fixService();
  const raw = fixture("semgrep.sarif").replace(
    "packages/bench/tasks/security/sql-injection/app.py",
    "app.py",
  );
  const security = new Security(root, store, {
    ...service.dependencies,
    runner: async (request) =>
      request.binary === "/trusted/semgrep"
        ? { stdout: raw, stderr: "", exitCode: 1 }
        : runProcess(request),
  });
  await expect(
    withApprovals(root, (options) =>
      fixFinding(security, finding.id, fakeAgents(), options),
    ),
  ).rejects.toThrow(/Originating scanner/);
  expect(
    store.taskStatus(`sec-${finding.fingerprint.slice(0, 8)}`).verified,
  ).toBe(false);
  expect(events(store).some((e) => e.action === "remediation_verified")).toBe(
    false,
  );
  expect(readFileSync(join(root, "app.py"), "utf8")).toContain("unsafe SQL");
});
it("blocks new findings of equal or higher severity in touched files", async () => {
  const { service, finding } = await fixService();
  const original = fixture("semgrep.sarif").replace(
    "packages/bench/tasks/security/sql-injection/app.py",
    "app.py",
  );
  const regression = original.replaceAll(
    "agenthead.python.sql-concatenation",
    "new-regression",
  );
  const security = new Security(root, store, {
    ...service.dependencies,
    runner: async (request) => {
      if (request.binary !== "/trusted/semgrep") return runProcess(request);
      return {
        stdout: readFileSync(join(request.cwd, "app.py"), "utf8").includes(
          "parameterized",
        )
          ? regression
          : original,
        stderr: "",
        exitCode: 1,
      };
    },
  });
  await expect(
    withApprovals(root, (options) =>
      fixFinding(security, finding.id, fakeAgents(), options),
    ),
  ).rejects.toThrow(/regression/);
  expect(
    store.taskStatus(`sec-${finding.fingerprint.slice(0, 8)}`).verified,
  ).toBe(false);
  expect(readFileSync(join(root, "app.py"), "utf8")).toContain("unsafe SQL");
});

it("keeps an unfamiliar secret out of conductor diffs when gitleaks fully redacts its report", async () => {
  const { service } = await fixService();
  const secret = "unusual-short-value";
  source("app.py", `api_key = "${secret}"\n`);
  const secretService = new Security(root, store, {
    ...service.dependencies,
    runner: async (request) => {
      if (request.binary !== "/trusted/gitleaks") return runProcess(request);
      const unsafe = readFileSync(join(request.cwd, "app.py"), "utf8").includes(
        secret,
      );
      writeFileSync(
        request.argv[request.argv.indexOf("--report-path") + 1]!,
        JSON.stringify(
          unsafe
            ? [
                {
                  RuleID: "custom-secret",
                  Description: "Detected credential",
                  Secret: "REDACTED",
                  Match: "REDACTED",
                  File: "app.py",
                  StartLine: 1,
                  EndLine: 1,
                },
              ]
            : [],
        ),
      );
      return { stdout: "", stderr: "", exitCode: unsafe ? 1 : 0 };
    },
  });
  const finding = (await secretService.scan({ tools: ["gitleaks"] }))
    .findings[0]!;
  const result = await withApprovals(root, (options) =>
    fixFinding(secretService, finding.id, fakeAgents(), options),
  );
  expect(result.status).toBe("applied");
  const { readdirSync } = await import("node:fs");
  const files = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? files(join(directory, entry.name))
        : [join(directory, entry.name)],
    );
  for (const file of files(join(root, ".agenthead")))
    expect(readFileSync(file).includes(Buffer.from(secret)), file).toBe(false);
  expect(
    JSON.stringify([result, secretService.findings(), events(store)]),
  ).not.toContain(secret);
});
