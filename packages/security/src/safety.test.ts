import { symlinkSync } from "../../../test/helpers.js";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { EvidenceStore, snapshotEvidenceRows } from "@agenthead/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { adapters } from "./adapters.js";
import { ApprovalRequired, events, requireApproval, audit } from "./audit.js";
import { digest, parseSarif } from "./findings.js";
import { cleanEnv, runProcess, scanWorkspace } from "./runner.js";
import {
  ScopeGuard,
  defaultScope,
  initScope,
  scopeFile,
  validateScope,
} from "./scope.js";
import { Security, type ScanOptions } from "./security.js";
import { loadTools, toolsFile } from "./tools.js";
import { authorise } from "../test/approval.js";

let root: string;
let store: EvidenceStore;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agenthead-security-safety-"));
  store = new EvidenceStore(root);
});
afterEach(() => {
  vi.restoreAllMocks();
  store.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});
const write = (path: string, content: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};
const sarif = (
  file = "app.ts",
  line = 1,
  rule = "unsafe",
  snippet = "query(input)",
) =>
  JSON.stringify({
    version: "2.1.0",
    runs: [
      {
        tool: { driver: { name: "semgrep" } },
        results: [
          {
            ruleId: rule,
            message: { text: "unsafe query" },
            level: "error",
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: file },
                  region: {
                    startLine: line,
                    endLine: line,
                    snippet: { text: snippet },
                  },
                },
              },
            ],
          },
        ],
      },
    ],
  });
const binary = async (tool: string) => `/trusted/${tool}`;

it("snapshots the complete offline argv of every shipped scanner", () => {
  write("security-trivy-cache/db/trivy.db", "fixture");
  write("security-trivy-cache/db/metadata.json", "{}");
  write("app.ts", "query(input)\n");
  const w = scanWorkspace(new ScopeGuard(root), ["."]);
  try {
    const argv = Object.fromEntries(
      Object.entries(adapters).map(([name, adapter]) => [
        name,
        adapter
          .argv(w)
          .map((a) =>
            a.replaceAll(w.directory, "<workspace>").replaceAll("\\", "/"),
          ),
      ]),
    );
    expect(argv).toMatchInlineSnapshot(`
      {
        "bandit": [
          "-r",
          ".",
          "-f",
          "json",
          "-c",
          "<workspace>/empty.yaml",
        ],
        "gitleaks": [
          "dir",
          "--no-banner",
          "--redact=100",
          "--report-format",
          "json",
          "--report-path",
          "<workspace>/gitleaks.json",
          ".",
        ],
        "gosec": [
          "-fmt",
          "sarif",
          "-out",
          "<workspace>/gosec.sarif",
          "-stdout",
          "-verbose",
          "json",
          "./...",
        ],
        "osv-scanner": [
          "scan",
          "source",
          "--offline",
          "--format=json",
          "--recursive",
          ".",
        ],
        "semgrep": [
          "scan",
          "--oss-only",
          "--sarif",
          "--metrics=off",
          "--disable-version-check",
          "--config",
          "<workspace>/rules.yaml",
          "--no-git-ignore",
          ".",
        ],
        "syft": [
          "scan",
          "dir:.",
          "--config",
          "<workspace>/empty.yaml",
          "-o",
          "cyclonedx-json",
          "--quiet",
        ],
        "trivy": [
          "fs",
          "--format",
          "json",
          "--scanners",
          "vuln,misconfig,secret",
          "--offline-scan",
          "--skip-db-update",
          "--skip-java-db-update",
          "--skip-check-update",
          "--skip-version-check",
          "--config",
          "<workspace>/empty.yaml",
          "--cache-dir",
          "<workspace>/trivy-cache",
          "--ignorefile",
          "<workspace>/trivy-ignore",
          "--secret-config",
          "<workspace>/empty.yaml",
          "--skip-dirs",
          "security-trivy-cache",
          ".",
        ],
      }
    `);
  } finally {
    w.dispose();
  }
});
it("refuses arbitrary options from JS and config before spawning", async () => {
  const runner = vi.fn();
  const security = new Security(root, store, { runner, findBinary: binary });
  for (const extra of [
    { args: ["--config", "auto"] },
    { argv: ["--verify"] },
    { shell: true },
  ])
    await expect(security.scan(extra as ScanOptions)).rejects.toThrow(/Extra/);
  for (const config of [
    { args: ["--bad"] },
    { semgrep: { configs: ["auto"] } },
    { semgrep: { configs: ["--config=auto"] } },
    { "osv-scanner": { offline: true, args: ["--online"] } },
  ]) {
    write(toolsFile, JSON.stringify(config));
    expect(() => loadTools(root)).toThrow();
    await expect(security.scan()).rejects.toThrow();
  }
  expect(runner).not.toHaveBeenCalled();
});
it("accepts only local rule files and refuses registry rulesets and remote configs before scanner invocation", async () => {
  write("rules.yaml", "rules: []\n");
  write(toolsFile, JSON.stringify({ semgrep: { configs: ["rules.yaml"] } }));
  const requests: string[][] = [];
  const security = new Security(root, store, {
    findBinary: binary,
    runner: async (request) => {
      requests.push(request.argv);
      expect(
        readFileSync(
          request.argv[request.argv.indexOf("--config") + 1]!,
          "utf8",
        ),
      ).toBe("rules: []\n");
      return {
        stdout: '{"version":"2.1.0","runs":[]}',
        stderr: "",
        exitCode: 0,
      };
    },
  });
  expect((await security.scan({ tools: ["semgrep"] })).tools[0]?.status).toBe(
    "completed",
  );
  for (const config of [
    "p/default",
    "r/python.lang.security",
    "https://semgrep.dev/r/default",
    "http://127.0.0.1/rules.yaml",
    "auto",
  ]) {
    write(toolsFile, JSON.stringify({ semgrep: { configs: [config] } }));
    await expect(security.scan({ tools: ["semgrep"] })).rejects.toThrow(
      /phase 1/,
    );
  }
  expect(requests).toHaveLength(1);
  expect(events(store).some((e) => e.action === "approval_requested")).toBe(
    false,
  );
});
it("refuses OSV online outright without an approval path or scanner invocation", async () => {
  write(toolsFile, JSON.stringify({ "osv-scanner": { offline: false } }));
  const runner = vi.fn();
  const findBinary = vi.fn(binary);
  const security = new Security(root, store, { runner, findBinary });
  await expect(security.scan({ tools: ["osv-scanner"] })).rejects.toThrow(
    /Online scanners are unavailable in phase 1/,
  );
  expect(findBinary).not.toHaveBeenCalled();
  expect(runner).not.toHaveBeenCalled();
  expect(events(store).some((e) => e.action === "approval_requested")).toBe(
    false,
  );
});
it("requires prior TTY authorisation, binds argv, patch digest and exact scope bytes, expires at 15 minutes, and rejects reuse", async () => {
  initScope(root);
  const context = {
    argv: ["osv-scanner", "scan", "source"],
    patchHash: "a".repeat(64),
  };
  const pending = async () => {
    let id = "";
    await expect(
      requireApproval(store, new ScopeGuard(root), "operation", context, {
        onRequest: (r) => {
          id = r.id;
        },
      }),
    ).rejects.toBeInstanceOf(ApprovalRequired);
    return id;
  };
  const id = await pending();
  await expect(
    requireApproval(store, new ScopeGuard(root), "operation", context, {
      approve: id,
    }),
  ).rejects.toThrow(/unauthorised/);
  for (const [stdin, stdout] of [
    [false, false],
    [true, false],
    [false, true],
  ]) {
    const refused = await authorise(root, id, stdin, stdout);
    expect(refused.code).toBe(3);
    expect(refused.stderr).toContain(
      "stdin and stdout must both be interactive TTYs",
    );
    expect(refused.stderr).not.toContain("--approve");
  }
  expect(events(store).some((e) => e.action === "approval_authorised")).toBe(
    false,
  );
  expect((await authorise(root, id)).code).toBe(0);
  for (const changed of [
    { ...context, argv: [...context.argv, "--extra"] },
    { ...context, patchHash: "b".repeat(64) },
  ])
    await expect(
      requireApproval(store, new ScopeGuard(root), "operation", changed, {
        approve: id,
      }),
    ).rejects.toBeInstanceOf(ApprovalRequired);
  await requireApproval(store, new ScopeGuard(root), "operation", context, {
    approve: id,
  });
  await expect(
    requireApproval(store, new ScopeGuard(root), "operation", context, {
      approve: id,
    }),
  ).rejects.toBeInstanceOf(ApprovalRequired);
  const whitespace = await pending();
  expect((await authorise(root, whitespace)).code).toBe(0);
  write(scopeFile, readFileSync(join(root, scopeFile), "utf8") + "\n");
  await expect(
    requireApproval(store, new ScopeGuard(root), "operation", context, {
      approve: whitespace,
    }),
  ).rejects.toBeInstanceOf(ApprovalRequired);
  const expires = await pending();
  expect((await authorise(root, expires)).code).toBe(0);
  const request = events(store).find(
    (e) => e.id === expires && e.action === "approval_requested",
  )!;
  const now = vi
    .spyOn(Date, "now")
    .mockReturnValue(Number(request.createdAt) + 15 * 60_000);
  await expect(
    requireApproval(store, new ScopeGuard(root), "operation", context, {
      approve: expires,
    }),
  ).rejects.toBeInstanceOf(ApprovalRequired);
  expect((await authorise(root, expires)).code).toBe(3);
  now.mockRestore();
});
it("refuses authorisation events written before their request", async () => {
  const id = "security-early-authorisation";
  const guard = new ScopeGuard(root);
  const context = {};
  const binding = digest(
    JSON.stringify({
      root: guard.boundary.root,
      scope: guard.scope,
      scopeHash: guard.scopeHash,
      operation: "operation",
      context,
    }),
  );
  audit(store, "approval_authorised", {
    id,
    binding,
    command: "agenthead security approve",
  });
  audit(store, "approval_requested", {
    id,
    binding,
    expiresAt: Date.now() + 60_000,
  });
  await expect(
    requireApproval(store, guard, "operation", context, { approve: id }),
  ).rejects.toThrow(/unauthorised/);
});
it("refuses third-party targets even when listed, honours expiry/excludes and rejects escaping scope paths", async () => {
  for (const target of [
    "https://example.com",
    "http://192.168.1.2",
    "http://0.0.0.0",
    "http://[::ffff:127.0.0.1]",
    "http://localhost.attacker.test",
  ]) {
    expect(() =>
      validateScope(
        {
          ...defaultScope(),
          allowNetwork: true,
          networkTargets: [target],
          authorised_by: "owner",
          expires: "2099-01-01",
        },
        root,
      ),
    ).toThrow(/non-loopback/);
  }
  write("src/ok.ts", "ok");
  write("src/skip.ts", "skip");
  symlinkSync(tmpdir(), join(root, "outside"));
  for (const key of ["paths", "allowedPaths"]) {
    for (const path of [
      "../outside",
      join(tmpdir(), "outside"),
      "outside/file",
    ]) {
      expect(() =>
        validateScope({ version: 1, [key]: ["src/**", path] }, root),
      ).toThrow(/Invalid security scope path .*inside the project boundary/);
    }
  }
  const scoped = validateScope(
    {
      version: 1,
      paths: ["src/**"],
      exclude: ["**/skip.ts"],
      samples: [],
      network_targets: [],
    },
    root,
  );
  expect(scoped.allowedPaths).toEqual(["src/**"]);
  const w = scanWorkspace(new ScopeGuard(root, scoped), scoped.allowedPaths);
  try {
    expect(w.files).toEqual(["src/ok.ts"]);
  } finally {
    w.dispose();
  }
  write(
    scopeFile,
    JSON.stringify({ version: 1, paths: ["."], expires: "2000-01-01" }),
  );
  expect(() => new ScopeGuard(root).path("src/ok.ts")).toThrow(/expired/);
  await expect(new Security(root, store).scan()).rejects.toThrow(/expired/);
  expect(() =>
    validateScope({ version: 1, samples: ["samples"] }, root),
  ).toThrow(/Samples/);
});
it("keeps fingerprints stable when lines shift and distinct when rule, path or snippet changes", () => {
  const original = parseSarif(sarif())[0]!;
  expect(parseSarif(sarif("app.ts", 70))[0]?.fingerprint).toBe(
    original.fingerprint,
  );
  for (const different of [
    sarif("other.ts"),
    sarif("app.ts", 1, "other"),
    sarif("app.ts", 1, "unsafe", "other(input)"),
  ])
    expect(parseSarif(different)[0]?.fingerprint).not.toBe(
      original.fingerprint,
    );
});
it("archives raw output before a parser fails and drops escaping finding locations", async () => {
  const security = new Security(root, store, {
    findBinary: binary,
    runner: async () => ({ stdout: "{invalid-sarif", stderr: "", exitCode: 2 }),
  });
  const report = (await security.scan({ tools: ["semgrep"] })).tools[0]!;
  expect(report.status).toBe("error");
  expect(store.getOriginal(report.evidenceId!).bytes.toString()).toBe(
    "{invalid-sarif",
  );
  write("app.ts", "query(input)\n");
  symlinkSync(tmpdir(), join(root, "escape"));
  for (const file of ["../outside.ts", "/etc/passwd", "escape/outside.ts"]) {
    write("report.sarif", sarif(file));
    expect(new Security(root, store).ingestSarif("report.sarif")).toEqual([]);
  }
  expect(
    events(store).findLast((e) => e.action === "sarif_ingested")?.dropped,
  ).toBe(1);
});
it("gitleaks secrets never reach findings, database, blobs or returned output, including diagnostics", async () => {
  const secret = "unusual-short-value";
  write("app.ts", "fixture\n");
  const security = new Security(root, store, {
    findBinary: binary,
    runner: async (request) => {
      const raw = JSON.stringify([
        {
          RuleID: "secret",
          Secret: secret,
          Match: `value=${secret}`,
          Description: `Leak ${secret}`,
          File: "app.ts",
          StartLine: 1,
        },
      ]);
      writeFileSync(
        request.argv[request.argv.indexOf("--report-path") + 1]!,
        raw,
      );
      return { stdout: secret, stderr: `found ${secret}`, exitCode: 1 };
    },
  });
  const result = await security.scan({ tools: ["gitleaks"] });
  expect(result.tools[0]?.status).toBe("completed");
  expect(
    JSON.stringify([result, security.findings(), events(store)]),
  ).not.toContain(secret);
  const files = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? files(join(directory, entry.name))
        : [join(directory, entry.name)],
    );
  for (const file of files(join(root, ".agenthead")))
    expect(readFileSync(file).includes(Buffer.from(secret)), file).toBe(false);
});
it("enforces append-only security tables and detects tampering even if triggers are bypassed", () => {
  write("app.ts", "query(input)\n");
  const security = new Security(root, store);
  security.recordFinding(security.guard(), parseSarif(sarif())[0]!, "fixture");
  const path = join(root, ".agenthead/agenthead.db");
  const db = new Database(path);
  try {
    const before = snapshotEvidenceRows(path);
    expect([...before.tables.keys()]).toEqual(
      expect.arrayContaining(["security_audit", "security_findings"]),
    );
    audit(store, "legitimate_append");
    expect(
      snapshotEvidenceRows(path, before).tables.get("security_audit")?.hash,
    ).toBe(before.tables.get("security_audit")?.hash);
    for (const table of ["security_audit", "security_findings"]) {
      expect(() => db.exec(`UPDATE ${table} SET id = id`)).toThrow(
        /append-only/,
      );
      expect(() => db.exec(`DELETE FROM ${table}`)).toThrow(/append-only/);
      expect(() =>
        db.exec(
          `INSERT OR REPLACE INTO ${table} SELECT * FROM ${table} LIMIT 1`,
        ),
      ).toThrow(/append-only/);
      const trigger = db
        .prepare<[string], { sql: string }>(
          "SELECT sql FROM sqlite_schema WHERE name = ?",
        )
        .get(`${table}_no_update`)!.sql;
      db.exec(`DROP TRIGGER ${table}_no_update`);
      db.exec(
        `UPDATE ${table} SET ${table === "security_audit" ? "payload_json = '{}'" : "record_json = '{}'"} WHERE id = 1`,
      );
      db.exec(trigger);
      const after = snapshotEvidenceRows(path, before);
      expect(after.schema).toBe(before.schema);
      expect(after.tables.get(table)?.hash).not.toBe(
        before.tables.get(table)?.hash,
      );
    }
  } finally {
    db.close();
  }
});
it("computes finding state from scans, applied changes and accepted non-stale memory decisions", async () => {
  write("app.ts", "query(input)\n");
  let output = sarif();
  const security = new Security(root, store, {
    findBinary: binary,
    runner: async () => ({ stdout: output, stderr: "", exitCode: 0 }),
  });
  const f = (await security.scan({ tools: ["semgrep"] })).findings[0]!;
  const proposal = security.suppress(f.id, "Reviewed false positive");
  expect(security.findings()[0]?.state).toBe("open");
  store.memory.addDecision({
    title: proposal.title,
    body: proposal.body,
    links: proposal.links,
    supersedes: proposal.id,
    status: "accepted",
  });
  expect(security.findings()[0]?.state).toBe("suppressed");
  write("app.ts", "query(other)\n");
  expect(security.findings()[0]?.state).toBe("open");
  output = '{"version":"2.1.0","runs":[]}';
  await security.scan({ tools: ["semgrep"] });
  expect(security.findings()[0]?.state).toBe("open");
  audit(store, "remediation_applied", { findingId: f.id });
  await security.scan({ tools: ["semgrep"] });
  expect(security.findings()[0]?.state).toBe("fixed");
});
it("spawns literal argv with stripped credentials, a byte cap and no shell expansion", async () => {
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "should-not-inherit");
  try {
    const literal = "$(echo injected); `echo injected`";
    const result = await runProcess({
      binary: process.execPath,
      argv: [
        "-e",
        "process.stdout.write(JSON.stringify([process.argv[1],process.env.AWS_SECRET_ACCESS_KEY,process.env.NODE_OPTIONS]))",
        literal,
      ],
      cwd: root,
      env: cleanEnv(root),
      timeoutMs: 1000,
      maxOutputBytes: 4096,
    });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([literal, null, null]);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("enforces configured version pins before scanning", async () => {
  write(toolsFile, JSON.stringify({ pins: { semgrep: ">=1.90 <2" } }));
  for (const version of ["1.100.0", "2.0.0", "not a version"]) {
    const requests: string[][] = [];
    const security = new Security(root, store, {
      findBinary: binary,
      runner: async (request) => {
        requests.push(request.argv);
        return {
          stdout:
            request.argv[0] === "--version"
              ? version
              : '{"version":"2.1.0","runs":[]}',
          stderr: "",
          exitCode: 0,
        };
      },
    });
    const result = await security.scan({ tools: ["semgrep"] });
    expect(result.tools[0]?.status).toBe(
      version === "1.100.0" ? "completed" : "error",
    );
    expect(requests).toHaveLength(version === "1.100.0" ? 2 : 1);
    expect(requests[0]).toEqual(["--version"]);
  }
});
