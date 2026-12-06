import { executablePath, writeNodeExecutable } from "../../../test/helpers.js";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { EvidenceStore } from "@agenthead/core";
import { audit, events, parseSarif, Security } from "@agenthead/security";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  terminal,
  confirmationCode,
  resetTerminal,
} from "../../security/test/terminal.js";
import { run } from "./cli.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agenthead-security-cli-"));
  resetTerminal();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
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
    terminal.reply = (output, input) =>
      input.write(`${confirmationCode(output)}\n`);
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

async function approvalRequest() {
  await command(["scope", "init"]);
  const store = new EvidenceStore(root);
  const request = {
    id: "security-test-request",
    operation: "execute security remediation",
    scopeHash: new Security(root, store).guard().scopeHash,
    binding: "test-binding",
    context: { argv: ["npm", "test"], patchHash: "test-patch-digest" },
    createdAt: Date.now(),
    expiresAt: Date.now() + 15 * 60_000,
  };
  audit(store, "approval_requested", request);
  store.close();
  return request;
}

function approvalLog() {
  const store = new EvidenceStore(root);
  try {
    return {
      events: events(store),
      ledger: store.ledgerEntries("security"),
    };
  } finally {
    store.close();
  }
}

it("requires interactive stdin/stdout and an actual controlling TTY for approval", async () => {
  const request = await approvalRequest();
  for (const [stdin, stdout] of [
    [false, false],
    [false, true],
    [true, false],
  ])
    expect((await command(["approve", request.id], stdin, stdout)).code).toBe(
      3,
    );
  expect(terminal.opens).toBe(0);
  for (const failure of ["unavailable", "not-a-tty"]) {
    terminal.available = failure !== "unavailable";
    terminal.isTTY = failure !== "not-a-tty";
    expect((await command(["approve", request.id], true, true)).code).toBe(3);
  }
  expect(terminal.output).toBe("");
  expect(terminal.closes).toBe(1);
  expect(
    approvalLog().events.some((e) => e.action === "approval_authorised"),
  ).toBe(false);
});

it.each(["correct", "wrong", "whitespace", "timeout", "eof", "error"])(
  "handles %s terminal confirmation without leaking its code",
  async (response) => {
    const request = await approvalRequest();
    terminal.reply = (output, input) => {
      const code = confirmationCode(output);
      if (response === "correct") input.write(`${code}\n`);
      if (response === "wrong") input.write("wrong-code\n");
      if (response === "whitespace") input.write(` ${code} \n`);
      if (response === "eof") input.end();
      if (response === "error") input.destroy(new Error(`I/O error ${code}`));
    };
    if (response === "timeout") vi.useFakeTimers();
    const pending = command(["approve", request.id], true, true);
    if (response === "timeout") {
      await vi.advanceTimersByTimeAsync(59_999);
      expect(
        approvalLog().events.some((e) => e.action === "approval_authorised"),
      ).toBe(false);
      expect(terminal.input?.destroyed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
    }
    const result = await pending;
    expect(result.code).toBe(response === "correct" ? 0 : 3);
    const code = confirmationCode(terminal.output);
    for (const detail of [
      request.operation,
      request.scopeHash,
      "npm",
      "test-patch-digest",
    ])
      expect(terminal.output).toContain(detail);
    const log = approvalLog();
    expect(
      log.events.filter((e) => e.action === "approval_authorised"),
    ).toHaveLength(response === "correct" ? 1 : 0);
    expect(JSON.stringify(log)).not.toContain(code);
    expect(result.stdout).not.toContain(code);
    expect(result.stderr).not.toContain(code);
    expect(terminal.input?.destroyed).toBe(true);
    if (response === "timeout") expect(vi.getTimerCount()).toBe(0);
  },
);

it.each(["expired", "revoked", "consumed", "changed-scope"])(
  "refuses a request that becomes %s while awaiting confirmation",
  async (change) => {
    const request = await approvalRequest();
    terminal.reply = (output, input) => {
      if (change === "expired") vi.setSystemTime(request.expiresAt);
      else if (change === "changed-scope")
        writeFileSync(
          join(root, ".agenthead/security/scope.json"),
          '{"version":1,"allowedPaths":[]}',
        );
      else {
        const store = new EvidenceStore(root);
        audit(
          store,
          change === "revoked" ? "approval_revoked" : "approval_granted",
          { id: request.id },
        );
        store.close();
      }
      input.write(`${confirmationCode(output)}\n`);
    };
    if (change === "expired") vi.useFakeTimers();
    expect((await command(["approve", request.id], true, true)).code).toBe(3);
    expect(
      approvalLog().events.some((e) => e.action === "approval_authorised"),
    ).toBe(false);
  },
);

it("uses the same terminal rules and confirmation for deny", async () => {
  const request = await approvalRequest();
  for (const [stdin, stdout] of [
    [false, false],
    [false, true],
    [true, false],
  ])
    expect((await command(["deny", request.id], stdin, stdout)).code).toBe(2);
  expect(terminal.opens).toBe(0);
  terminal.available = false;
  expect((await command(["deny", request.id], true, true)).code).toBe(2);
  terminal.available = true;
  terminal.reply = (_output, input) => input.write("wrong-code\n");
  expect((await command(["deny", request.id], true, true)).code).toBe(2);
  expect(
    approvalLog().events.some((e) => e.action === "approval_revoked"),
  ).toBe(false);
  terminal.reply = (output, input) =>
    input.write(`${confirmationCode(output)}\n`);
  const result = await command(["deny", request.id], true, true);
  expect(result.code).toBe(0);
  expect(approvalLog().events).toContainEqual(
    expect.objectContaining({ action: "approval_revoked", id: request.id }),
  );
  const code = confirmationCode(terminal.output);
  expect(JSON.stringify(approvalLog())).not.toContain(code);
  expect(result.stdout + result.stderr).not.toContain(code);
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

it("verifies a blob through an installed fake cosign, records facts and returns pass/fail/missing exit codes", async () => {
  const binaries = mkdtempSync(join(tmpdir(), "agenthead-fake-cosign-"));
  try {
    await command(["scope", "init"]);
    writeFileSync(join(root, "artifact.txt"), "fixture artifact");
    writeFileSync(join(root, "bundle.json"), "{}");
    mkdirSync(join(root, "security-sigstore"));
    writeFileSync(join(root, "security-sigstore/trusted_root.json"), "{}");
    const fake = executablePath(join(binaries, "cosign"));
    writeNodeExecutable(
      fake,
      `const fs = require("node:fs");
const args = process.argv.slice(2);
const value = (flag) => args[args.indexOf(flag) + 1];
const valid = args[0] === "verify-blob" && args.includes("--offline") &&
  value("--certificate-identity") === "expected@example.test" &&
  value("--certificate-oidc-issuer") === "https://issuer.example.test" &&
  fs.readFileSync(value("--bundle"), "utf8") === "{}" &&
  fs.readFileSync(value("--trusted-root"), "utf8") === "{}" &&
  fs.readFileSync(args.at(-1), "utf8") === "fixture artifact";
process.stderr.write(valid ? "Verified OK" : "verification failed");
process.exit(valid ? 0 : 1);
`,
    );
    chmodSync(fake, 0o700);
    vi.stubEnv("PATH", binaries);
    const args = [
      "verify-artifact",
      "artifact.txt",
      "--bundle",
      "bundle.json",
      "--identity",
      "expected@example.test",
      "--issuer",
      "https://issuer.example.test",
    ];
    const passed = await command(args);
    expect(passed.code).toBe(0);
    expect(JSON.parse(passed.stdout).signature.status).toBe("passed");
    const failed = await command(
      args.map((a) =>
        a === "expected@example.test" ? "wrong@example.test" : a,
      ),
    );
    expect(failed.code).toBe(1);
    expect(JSON.parse(failed.stdout).signature.status).toBe("failed");
    writeFileSync(join(root, "attestation.json"), "{}");
    const provenance = await command([
      ...args,
      "--attestation",
      "attestation.json",
    ]);
    expect(provenance.code).toBe(1);
    expect(JSON.parse(provenance.stdout).provenance.status).toBe("failed");
    expect((await command(["verify-artifact", "artifact.txt"])).code).toBe(2);
    vi.stubEnv("PATH", "");
    expect((await command(args)).code).toBe(2);
    const store = new EvidenceStore(root);
    try {
      expect(
        events(store).filter((e) => e.action === "artifact_verification"),
      ).toHaveLength(4);
      expect(
        store
          .ledgerEntries("security")
          .some(
            (e) =>
              e.kind === "fact" && e.text?.includes("artifact_verification"),
          ),
      ).toBe(true);
    } finally {
      store.close();
    }
  } finally {
    rmSync(binaries, { recursive: true, force: true });
  }
});
