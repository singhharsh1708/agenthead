import { slashPath } from "../../../test/helpers.js";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { EvidenceStore } from "@agenthead/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { events } from "./audit.js";
import { digest, parseBandit, parseSarif, parseTrivy } from "./findings.js";
import { cleanEnv, type ProcessRunner } from "./runner.js";
import { defaultScope, scopeFile, validateScope } from "./scope.js";
import { Security } from "./security.js";
import type { VerifyArtifactOptions } from "./verification.js";

const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
let root: string;
let store: EvidenceStore;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agenthead-phase2-"));
  store = new EvidenceStore(root);
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});
function write(path: string, content: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}
function sources() {
  for (const file of ["app.py", "main.go", "main.tf", "package-lock.json"])
    write(file, "fixture\n");
  write("security-trivy-cache/db/trivy.db", "fixture database");
  write("security-trivy-cache/db/metadata.json", "{}");
}
const binary = async (tool: string) => `/trusted/${tool}`;
const options: VerifyArtifactOptions = {
  bundle: "bundle.json",
  identity: "builder@example.test",
  issuer: "https://issuer.example.test",
  attestation: "attestation.json",
};
function verificationInputs(version = "v1", dsse = false) {
  write("artifact.bin", "artifact bytes");
  write("bundle.json", '{"fixture":"fake cosign bundle"}');
  write("security-sigstore/trusted_root.json", '{"fixture":"trusted root"}');
  write(
    scopeFile,
    JSON.stringify({
      version: 1,
      slsa: { allowedBuilders: ["https://builder.example.test"] },
    }),
  );
  const builder = { id: "https://builder.example.test" };
  const statement = {
    _type: "https://in-toto.io/Statement/v1",
    predicateType: `https://slsa.dev/provenance/${version}`,
    subject: [
      { name: "artifact.bin", digest: { sha256: digest("artifact bytes") } },
    ],
    predicate: version === "v1" ? { runDetails: { builder } } : { builder },
  };
  write(
    "attestation.json",
    JSON.stringify(
      dsse
        ? {
            payloadType: "application/vnd.in-toto+json",
            payload: Buffer.from(JSON.stringify(statement)).toString("base64"),
            signatures: [],
          }
        : statement,
    ),
  );
}

it("normalizes the three recorded scanner outputs and preserves fingerprints across line shifts", () => {
  const trivy = parseTrivy(fixture("trivy.json"));
  expect(trivy).toHaveLength(3);
  expect(trivy[0]).toMatchObject({
    tool: "trivy",
    file: "package-lock.json",
    severity: "critical",
    cve: ["CVE-2024-12345"],
    cwe: ["CWE-79"],
  });
  expect(trivy[1]).toMatchObject({
    file: "main.tf",
    startLine: 3,
    endLine: 5,
    severity: "high",
  });
  expect(trivy[2]).toMatchObject({ file: "app.py", cwe: ["CWE-798"] });
  const bandit = parseBandit(fixture("bandit.json"))[0]!;
  expect(bandit).toMatchObject({
    tool: "bandit",
    rule: "B608",
    severity: "medium",
    cwe: ["CWE-89"],
    startLine: 3,
    endLine: 4,
  });
  const moved = JSON.parse(fixture("bandit.json"));
  moved.results[0].line_number = 30;
  moved.results[0].code = moved.results[0].code
    .replace("3 query", "30 query")
    .replace("4 cursor", "31 cursor");
  expect(parseBandit(JSON.stringify(moved))[0]?.fingerprint).toBe(
    bandit.fingerprint,
  );
  expect(parseSarif(fixture("gosec.sarif"), "gosec")[0]).toMatchObject({
    tool: "gosec",
    rule: "G204",
    file: "main.go",
    cwe: ["CWE-78"],
    severity: "high",
  });
});

it("runs installed adapters through scoped copies, offline env, caps, audit and filtered evidence", async () => {
  sources();
  write(".bandit", "[bandit]\nskips=B608");
  write("trivy.yaml", "malicious: config");
  const runner = vi.fn<ProcessRunner>(async (request) => {
    const name = request.binary.split("/").at(-1)!;
    expect(request.cwd).not.toBe(root);
    expect(readdirSync(request.cwd)).not.toContain(".bandit");
    expect(readdirSync(request.cwd)).not.toContain("trivy.yaml");
    expect(request.env).toMatchObject({
      GOPROXY: "off",
      GOSUMDB: "off",
      GOTOOLCHAIN: "local",
    });
    expect(request.timeoutMs).toBe(600_000);
    expect(request.maxOutputBytes).toBe(67108864);
    if (name === "trivy") {
      expect(request.argv).toEqual(
        expect.arrayContaining([
          "--offline-scan",
          "--skip-db-update",
          "--skip-java-db-update",
          "--skip-check-update",
        ]),
      );
      expect(
        readFileSync(
          join(
            request.argv[request.argv.indexOf("--cache-dir") + 1]!,
            "db/trivy.db",
          ),
          "utf8",
        ),
      ).toBe("fixture database");
    }
    if (name === "gosec")
      writeFileSync(
        request.argv[request.argv.indexOf("-out") + 1]!,
        fixture("gosec.sarif"),
      );
    return {
      stdout: fixture(
        name === "gosec" ? "gosec-diagnostics.json" : `${name}.json`,
      ),
      stderr: name === "trivy" ? "synthetic-short-token" : "",
      exitCode: name === "bandit" || name === "gosec" ? 1 : 0,
    };
  });
  const service = new Security(root, store, { runner, findBinary: binary });
  const result = await service.scan({ tools: ["trivy", "bandit", "gosec"] });
  expect(result.tools.map((t) => t.status)).toEqual([
    "completed",
    "completed",
    "completed",
  ]);
  expect(result.findings).toHaveLength(5);
  expect(service.findings()).toHaveLength(5);
  expect(runner).toHaveBeenCalledTimes(3);
  for (const report of result.tools)
    expect(
      store.getOriginal(report.evidenceId!).bytes.toString(),
    ).not.toContain("synthetic-short-token");
  expect(
    events(store).filter((e) => e.action === "scan_tool_finished"),
  ).toHaveLength(3);
  expect(
    store.ledgerEntries("security").filter((entry) => entry.kind === "check"),
  ).toHaveLength(3);
  expect(cleanEnv(root).GOWORK).toBe("off");
});

it("refuses Trivy before any process without a scoped DB, including a DB excluded from target paths", async () => {
  const runner = vi.fn();
  const service = new Security(root, store, { runner, findBinary: binary });
  expect((await service.scan({ tools: ["trivy"] })).tools[0]).toMatchObject({
    status: "error",
    reason: expect.stringMatching(/local offline DB/),
  });
  sources();
  expect(
    (await service.scan({ tools: ["trivy"], paths: ["app.py"] })).tools[0]
      ?.status,
  ).toBe("error");
  expect(runner).not.toHaveBeenCalled();
});

it.each(["trivy", "bandit", "gosec"])(
  "skips absent %s, errors when explicit, and fails closed on invalid or bounded output",
  async (tool) => {
    sources();
    const missing = new Security(root, store, {
      findBinary: async () => undefined,
    });
    expect(
      (await missing.scan()).tools.find((t) => t.tool === tool)?.status,
    ).toBe("skipped");
    expect((await missing.scan({ tools: [tool] })).tools[0]?.status).toBe(
      "error",
    );
    for (const response of [
      { stdout: "{}" },
      { timedOut: true },
      { capped: true },
      { exitCode: 2 },
    ]) {
      const service = new Security(root, store, {
        findBinary: binary,
        runner: async (request) => {
          if (tool === "gosec")
            writeFileSync(
              request.argv[request.argv.indexOf("-out") + 1]!,
              fixture("gosec.sarif"),
            );
          return {
            stdout: fixture(
              tool === "gosec" ? "gosec-diagnostics.json" : `${tool}.json`,
            ),
            stderr: "",
            exitCode: 0,
            ...response,
          };
        },
      });
      expect((await service.scan({ tools: [tool] })).tools[0]?.status).toBe(
        "error",
      );
    }
  },
);

it("refuses Bandit analysis errors rather than recording a clean scan", () => {
  expect(() =>
    parseBandit('{"errors":[{"reason":"syntax error"}],"results":[]}'),
  ).toThrow(/analyze/);
});

it.each([
  ["v1", false],
  ["v0.2", true],
] as const)(
  "verifies artifact and SLSA %s%s with fake cosign and appends facts",
  async (version, dsse) => {
    verificationInputs(version, dsse);
    const runner = vi.fn<ProcessRunner>(async (request) => {
      expect(
        request.argv.map((a) =>
          slashPath(a.replaceAll(request.cwd, "<source>")),
        ),
      ).toEqual([
        "verify-blob",
        "--offline",
        "--bundle",
        "<source>/bundle.json",
        "--certificate-identity",
        options.identity,
        "--certificate-oidc-issuer",
        options.issuer,
        "--trusted-root",
        "<source>/security-sigstore/trusted_root.json",
        "<source>/artifact.bin",
      ]);
      expect(readFileSync(request.argv.at(-1)!, "utf8")).toBe("artifact bytes");
      expect(request.env.HOME).not.toBe(process.env.HOME);
      return { stdout: "", stderr: "Verified OK", exitCode: 0 };
    });
    const report = await new Security(root, store, {
      runner,
      findBinary: binary,
    }).verifyArtifact("artifact.bin", options);
    expect(report.signature.status).toBe("passed");
    expect(report.provenance).toMatchObject({
      status: "passed",
      builderId: "https://builder.example.test",
      authenticated: false,
    });
    expect(report.sha256).toBe(digest("artifact bytes"));
    expect(report.inputs["attestation.json"]).toMatch(/^[a-f0-9]{64}$/);
    expect(runner).toHaveBeenCalledOnce();
    expect(
      store
        .ledgerEntries("security")
        .some(
          (e) =>
            e.kind === "fact" &&
            e.text?.includes('"action":"artifact_verification"'),
        ),
    ).toBe(true);
  },
);

it.each([
  "signature",
  "timeout",
  "cap",
  "digest",
  "builder",
  "malformed",
  "predicate",
  "trust-root",
  "missing",
  "mutation",
  "scope-change",
])("records failed verification for %s with fake cosign", async (failure) => {
  verificationInputs();
  if (failure === "digest") write("artifact.bin", "tampered bytes");
  if (failure === "builder")
    write(scopeFile, '{"version":1,"slsa":{"allowedBuilders":[]}}');
  if (failure === "malformed") write("attestation.json", "not JSON");
  if (failure === "predicate")
    write(
      "attestation.json",
      readFileSync(join(root, "attestation.json"), "utf8").replace(
        "https://slsa.dev/provenance/v1",
        "https://untrusted.example/provenance",
      ),
    );
  if (failure === "trust-root")
    rmSync(join(root, "security-sigstore/trusted_root.json"));
  const runner = vi.fn<ProcessRunner>(async (request) => {
    if (failure === "mutation")
      writeFileSync(request.argv.at(-1)!, "changed by fake cosign");
    if (failure === "scope-change")
      write(scopeFile, readFileSync(join(root, scopeFile), "utf8") + "\n");
    return {
      stdout: "",
      stderr: "",
      exitCode: failure === "signature" ? 1 : 0,
      timedOut: failure === "timeout",
      capped: failure === "cap",
    };
  });
  const service = new Security(root, store, {
    runner,
    findBinary: failure === "missing" ? async () => undefined : binary,
  });
  const report = await service.verifyArtifact("artifact.bin", options);
  if (["digest", "builder", "malformed", "predicate"].includes(failure)) {
    expect(report.signature.status).toBe("passed");
    expect(report.provenance?.status).toBe("failed");
  } else
    expect(report.signature.status).toBe(
      failure === "missing" ? "unavailable" : "failed",
    );
  if (["trust-root", "missing"].includes(failure))
    expect(runner).not.toHaveBeenCalled();
  expect(events(store).at(-1)?.action).toBe("artifact_verification");
});

it("blocks verification outside scope, escaping links, expiry, unlisted cosign and arbitrary argv", async () => {
  verificationInputs();
  const runner = vi.fn();
  const service = new Security(root, store, { runner, findBinary: binary });
  await expect(
    service.verifyArtifact("../artifact.bin", options),
  ).rejects.toThrow();
  symlinkSync(tmpdir(), join(root, "escape"));
  await expect(
    service.verifyArtifact("escape/artifact.bin", options),
  ).rejects.toThrow();
  await expect(
    service.verifyArtifact("artifact.bin", {
      ...options,
      argv: ["--bad"],
    } as VerifyArtifactOptions),
  ).rejects.toThrow(/Extra/);
  for (const scope of [
    { version: 1, expires: "2000-01-01" },
    { version: 1, tools: ["trivy"] },
    { version: 1, paths: ["artifact.bin"] },
  ]) {
    write(scopeFile, JSON.stringify(scope));
    await expect(
      service.verifyArtifact("artifact.bin", options),
    ).rejects.toThrow();
  }
  expect(runner).not.toHaveBeenCalled();
  expect(() =>
    validateScope({ ...defaultScope(), slsa: { allowedBuilders: "*" } }, root),
  ).toThrow();
});

it("rejects Go analysis errors even with valid SARIF findings and exit 1", async () => {
  sources();
  const service = new Security(root, store, {
    findBinary: binary,
    runner: async (request) => {
      writeFileSync(
        request.argv[request.argv.indexOf("-out") + 1]!,
        fixture("gosec.sarif"),
      );
      return {
        stdout: JSON.stringify({
          "Golang errors": {
            "main.go": [{ line: 1, error: "missing offline dependency" }],
          },
        }),
        stderr: "",
        exitCode: 1,
      };
    },
  });
  const report = await service.scan({ tools: ["gosec"] });
  expect(report.tools[0]).toMatchObject({
    status: "error",
    reason: expect.stringContaining("could not analyze all inputs"),
    findings: [],
  });
  expect(
    store.getOriginal(report.tools[0]!.evidenceId!).bytes.toString(),
  ).toContain('"version": "2.1.0"');
});
