import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SecretFilter } from "@agenthead/core";
import { audit } from "./audit.js";
import { digest, record } from "./findings.js";
import { cleanEnv, installed, invoke, scanWorkspace } from "./runner.js";
import { scopeHash } from "./scope.js";
import type { Security } from "./security.js";

export interface VerifyArtifactOptions {
  bundle: string;
  identity: string;
  issuer: string;
  attestation?: string;
}
export interface VerificationCheck {
  status: "passed" | "failed" | "unavailable";
  reason?: string;
}
export interface ArtifactVerification {
  file: string;
  sha256: string;
  inputs: Record<string, string>;
  identity: string;
  issuer: string;
  signature: VerificationCheck;
  provenance?: VerificationCheck & {
    builderId?: string;
    /** The separate statement is checked structurally, not authenticated by the blob bundle. */
    authenticated: false;
  };
  evidenceId?: string;
}

function provenanceCheck(text: string, sha256: string, allowed: string[]) {
  try {
    let statement = record(JSON.parse(text));
    if (statement.payload !== undefined) {
      if (
        statement.payloadType !== "application/vnd.in-toto+json" ||
        typeof statement.payload !== "string"
      )
        throw new Error("Expected an in-toto DSSE payload");
      statement = record(
        JSON.parse(Buffer.from(statement.payload, "base64").toString("utf8")),
      );
    }
    const v1 = statement.predicateType === "https://slsa.dev/provenance/v1";
    if (
      ![
        "https://in-toto.io/Statement/v1",
        "https://in-toto.io/Statement/v0.1",
      ].includes(String(statement._type)) ||
      (!v1 && statement.predicateType !== "https://slsa.dev/provenance/v0.2")
    )
      throw new Error("Expected an in-toto SLSA v1 or v0.2 statement");
    const predicate = record(statement.predicate);
    const builderId = record(
      v1 ? record(predicate.runDetails).builder : predicate.builder,
    ).id;
    const subjectMatches =
      Array.isArray(statement.subject) &&
      statement.subject.some((s) => record(record(s).digest).sha256 === sha256);
    if (!subjectMatches)
      throw new Error("SLSA subject SHA-256 does not match artifact");
    if (typeof builderId !== "string" || !allowed.includes(builderId))
      throw new Error("SLSA builder id is outside scope slsa.allowedBuilders");
    return {
      status: "passed" as const,
      builderId,
      authenticated: false as const,
    };
  } catch (error) {
    return {
      status: "failed" as const,
      reason: new SecretFilter().redact(String(error)),
      authenticated: false as const,
    };
  }
}

/** Verify immutable scoped copies, using the existing installed-tool and audit runner. */
export async function verifyArtifact(
  service: Security,
  file: string,
  options: VerifyArtifactOptions,
): Promise<ArtifactVerification> {
  if (
    Object.keys(options).some(
      (key) => !["bundle", "identity", "issuer", "attestation"].includes(key),
    )
  )
    throw new Error("Extra verification arguments are refused");
  for (const value of [options.bundle, options.identity, options.issuer])
    if (
      typeof value !== "string" ||
      !value.trim() ||
      [...value].some((char) => char.charCodeAt(0) < 32)
    )
      throw new Error(
        "Verification requires --bundle, --identity and --issuer",
      );
  const guard = service.guard();
  guard.tool("cosign");
  const paths = [
    file,
    options.bundle,
    ...(options.attestation ? [options.attestation] : []),
  ].map((path) => guard.path(path));
  // All verification inputs must be regular, bounded local files, never directories or URLs.
  for (const path of paths) {
    const stat = lstatSync(guard.boundary.resolveSource(path).absolutePath);
    if (!stat.isFile() || stat.size > guard.scope.sandbox.maxOutputBytes)
      throw new Error(
        "Verification inputs must be regular files within the byte cap",
      );
  }
  const trustedRoot = "security-sigstore/trusted_root.json";
  let hasRoot = false;
  try {
    guard.path(trustedRoot);
    const stat = lstatSync(
      guard.boundary.resolveSource(trustedRoot).absolutePath,
    );
    hasRoot = stat.isFile() && stat.size <= guard.scope.sandbox.maxOutputBytes;
  } catch {
    /* Missing or out-of-scope trust material fails closed below. */
  }
  const w = scanWorkspace(guard, [...paths, ...(hasRoot ? [trustedRoot] : [])]);
  try {
    const inputs = Object.fromEntries(
      w.files.map((path) => [path, digest(readFileSync(join(w.cwd, path)))]),
    );
    if (paths.some((path) => !w.files.includes(path)))
      throw new Error("Verification input omitted by source boundary");
    const report: ArtifactVerification = {
      file: paths[0]!,
      sha256: inputs[paths[0]!]!,
      inputs,
      identity: options.identity,
      issuer: options.issuer,
      signature: { status: "unavailable", reason: "cosign is not installed" },
    };
    if (options.attestation)
      report.provenance = provenanceCheck(
        readFileSync(join(w.cwd, paths[2]!), "utf8"),
        report.sha256,
        guard.scope.slsa.allowedBuilders,
      );
    const binary = await (service.dependencies.findBinary ?? installed)(
      "cosign",
      guard,
    );
    if (binary) {
      report.signature = {
        status: "failed",
        reason:
          "Offline verification requires scoped security-sigstore/trusted_root.json; provision a trusted Sigstore root separately (no downloads are allowed)",
      };
      if (hasRoot) {
        const argv = [
          "verify-blob",
          "--offline",
          "--bundle",
          join(w.cwd, paths[1]!),
          "--certificate-identity",
          options.identity,
          "--certificate-oidc-issuer",
          options.issuer,
          "--trusted-root",
          join(w.cwd, trustedRoot),
          join(w.cwd, paths[0]!),
        ];
        try {
          const result = await invoke(
            service.store,
            guard,
            "cosign",
            {
              binary,
              argv,
              cwd: w.cwd,
              env: cleanEnv(w.home),
              ...guard.scope.sandbox,
            },
            service.dependencies.runner,
          );
          const evidence = service.store.put({
            kind: "tool_output",
            raw: Buffer.from(
              JSON.stringify({ stdout: result.stdout, stderr: result.stderr }),
            ),
            source: {
              type: "command",
              command: JSON.stringify(["cosign", ...argv]),
              exit_code: result.exitCode,
            },
            provenance: "executed",
            produced_by: "@agenthead/security",
            task_id: "security",
          });
          report.evidenceId = evidence.id;
          report.signature =
            result.exitCode === 0 && !result.timedOut && !result.capped
              ? { status: "passed" }
              : {
                  status: "failed",
                  reason: "Cosign failed, timed out or exceeded its output cap",
                };
        } catch {
          report.signature = {
            status: "failed",
            reason: "Cosign verification could not execute",
          };
        }
      }
    }
    let changed = true;
    try {
      changed =
        scopeHash(service.root) !== guard.scopeHash ||
        w.files.some(
          (path) => digest(readFileSync(join(w.cwd, path))) !== inputs[path],
        );
    } catch {
      /* Deleted or unreadable inputs also invalidate verification. */
    }
    if (changed) {
      report.signature = {
        status: "failed",
        reason: "Verification inputs or scope changed during verification",
      };
      if (report.provenance)
        report.provenance = {
          status: "failed",
          authenticated: false,
          reason: "Verification inputs or scope changed",
        };
    }
    // audit() mirrors each result as an observed ledger fact without modifying earlier records.
    const safe = JSON.parse(
      new SecretFilter().redact(JSON.stringify(report)),
    ) as ArtifactVerification;
    audit(service.store, "artifact_verification", {
      ...safe,
      root: guard.boundary.root,
      scopeHash: guard.scopeHash,
    });
    return safe;
  } finally {
    w.dispose();
  }
}
