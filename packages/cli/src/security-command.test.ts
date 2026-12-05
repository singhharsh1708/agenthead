import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { EvidenceStore } from "@agenthead/core";
import { events, parseSarif, Security } from "@agenthead/security";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { run } from "./cli.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agenthead-security-cli-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});
async function command(args: string[], stdinTTY = false, stdoutTTY = false) {
  let stdout = "";
  let stderr = "";
  const code = await run(["security", ...args, "--json"], {
    cwd: root,
    stdin: Object.assign(Readable.from([]), { isTTY: stdinTTY }),
    stdout: {
      isTTY: stdoutTTY,
      write: (chunk) => {
        stdout += chunk;
      },
    },
    stderr: {
      write: (chunk) => {
        stderr += chunk;
      },
    },
  });
  return { code, stdout, stderr };
}
it("wires security scope, scans, findings and SBOM through the CLI and shared ledger", async () => {
  const initialized = await command(["scope", "init"]);
  expect(initialized.code).toBe(0);
  expect(JSON.parse(initialized.stdout)).toMatchObject({
    allowedPaths: ["."],
    allowNetwork: false,
  });
  expect((await command(["scope", "show"])).stdout).toBe(initialized.stdout);
  vi.stubEnv("PATH", "");
  const scanned = await command(["scan", "--tools", "semgrep,gitleaks"]);
  expect(scanned.code).toBe(2);
  expect(
    JSON.parse(scanned.stdout).tools.map(
      (tool: { status: string }) => tool.status,
    ),
  ).toEqual(["error", "error"]);
  expect(
    JSON.parse((await command(["findings", "--severity", "high"])).stdout),
  ).toEqual([]);
  expect(JSON.parse((await command(["sbom"])).stdout).tools[0]).toMatchObject({
    tool: "syft",
    status: "error",
  });
  const store = new EvidenceStore(root);
  try {
    expect(events(store).map((event) => event.action)).toContain(
      "scan_finished",
    );
  } finally {
    store.close();
  }
});
it("refuses invalid scope, tools, severity and unknown finding IDs", async () => {
  await command(["scope", "init"]);
  expect((await command(["findings", "--severity", "bogus"])).code).toBe(2);
  expect((await command(["scan", "--tools", "curl"])).stderr).toContain(
    "allow-list",
  );
  writeFileSync(join(root, ".agenthead/security/scope.json"), '{"version":2}');
  expect((await command(["scope", "show"])).code).toBe(1);
});

it("does not import an executable agent module before human approval", async () => {
  await command(["scope", "init"]);
  writeFileSync(join(root, "app.py"), "# test source\n");
  writeFileSync(
    join(root, "agents.mjs"),
    'import { writeFileSync } from "node:fs"; writeFileSync(new URL("./module-executed", import.meta.url), "yes"); export const adapters = [];',
  );
  const store = new EvidenceStore(root);
  try {
    const service = new Security(root, store);
    const finding = parseSarif(
      JSON.stringify({
        version: "2.1.0",
        runs: [
          {
            tool: { driver: { name: "semgrep" } },
            results: [
              {
                ruleId: "fixture",
                message: { text: "Synthetic finding" },
                locations: [
                  { physicalLocation: { artifactLocation: { uri: "app.py" } } },
                ],
              },
            ],
          },
        ],
      }),
      "semgrep",
    )[0]!;
    service.recordFinding(service.guard(), finding, "fixture");
    const result = await command(["fix", finding.id, "--agents", "agents.mjs"]);
    expect(result.code).toBe(3);
    expect(result.stderr).toContain("Human approval required");
    expect(result.stderr).toContain("in your own terminal");
    expect(result.stderr).not.toContain("--approve");
    expect(existsSync(join(root, "module-executed"))).toBe(false);
    const request = events(store).findLast(
      (e) => e.action === "approval_requested",
    )!;
    const id = String(request.id);
    expect(
      (
        await command([
          "fix",
          finding.id,
          "--agents",
          "agents.mjs",
          "--approve",
          id,
        ])
      ).code,
    ).toBe(3);
    for (const [stdin, stdout] of [
      [false, false],
      [false, true],
      [true, false],
    ])
      expect((await command(["approve", id], stdin, stdout)).code).toBe(3);
    expect(events(store).some((e) => e.action === "approval_authorised")).toBe(
      false,
    );
    expect(existsSync(join(root, "module-executed"))).toBe(false);
    expect((await command(["approve", id], true, true)).code).toBe(0);
    const log = events(store);
    expect(
      log.findIndex((e) => e.action === "approval_authorised" && e.id === id),
    ).toBeGreaterThan(
      log.findIndex((e) => e.action === "approval_requested" && e.id === id),
    );
    expect(
      (
        await command([
          "fix",
          finding.id,
          "--agents",
          "agents.mjs",
          "--max-rounds",
          "3",
          "--approve",
          id,
        ])
      ).code,
    ).toBe(3);
    expect(existsSync(join(root, "module-executed"))).toBe(false);
  } finally {
    store.close();
  }
});

it("refuses free-form scanner arguments and non-interactive approval review", async () => {
  await command(["scope", "init"]);
  expect((await command(["scan", "--args", "--config auto"])).code).toBe(2);
  expect((await command(["scan", "--argv", "--verify"])).code).toBe(2);
  expect((await command(["approve", "security-unknown"])).code).toBe(3);
});

it("refuses online scanner configuration even with an approval flag", async () => {
  await command(["scope", "init"]);
  for (const config of [
    { "osv-scanner": { offline: false } },
    { semgrep: { configs: ["p/default"] } },
    { semgrep: { configs: ["https://semgrep.dev/r/default"] } },
  ]) {
    writeFileSync(
      join(root, ".agenthead/security/tools.json"),
      JSON.stringify(config),
    );
    const result = await command(["scan", "--approve", "security-irrelevant"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      "Online scanners are unavailable in phase 1",
    );
  }
});
