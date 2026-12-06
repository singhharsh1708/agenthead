---
title: Defensive security module
nav_order: 28
---

# Defensive security module

`@agenthead/security` wraps optional installed static scanners for defensive
review of code you own. It installs no scanners and adds no third-party runtime
dependencies. Reports, findings, approvals and remediation checks share the core
evidence store and verification ledger.

```sh
agenthead doctor --json
agenthead security scope init
agenthead security scope show --json
agenthead security scan --tools semgrep,gitleaks,osv-scanner --path . --json
agenthead security scan --fail-on high
agenthead security findings --open --severity high --json
agenthead security show <finding-id-or-fingerprint> --json
agenthead security ingest report.sarif --json
agenthead security sbom --json
agenthead security suppress <finding-id> --reason "Reviewed false positive"
agenthead security fix <finding-id> --max-rounds 2
agenthead security audit --json
agenthead ledger show --task security
```

The general `doctor` includes `security.tools`, listing scanner and Cosign names and paths.
It is `skip` when none are installed or discovery fails, and never causes a
warning or failure. It does not execute scanner binaries or install them.

A default scan skips missing binaries. An explicitly requested missing scanner
(including `security sbom`, which requests Syft) exits 2. Scanner failure,
malformed output, timeout or overflow exits 1. `--fail-on` exits 1 for findings
at or above the selected severity. Approval required, denied, mismatched,
expired or reused exits 3; other usage errors exit 2. Missing or failed scanners
never constitute a clean verification.

## Scope

The canonical file is `.agenthead/security/scope.json`:

```json
{
  "version": 1,
  "paths": ["."],
  "exclude": ["vendor/**"],
  "samples": [],
  "network_targets": [],
  "authorised_by": "project owner",
  "authorisation_note": "own project, local copy",
  "expires": "2027-01-31"
}
```

No file means the project root only, no network targets and no samples. Paths
are project-relative files, directories or globs. Exclusions apply to each
copied file. Scope entries containing `..`, paths outside the project and symlinks
escaping the boundary raise a clear error; unsafe explicit scan paths are also
refused. Unsafe locations in scanner results are dropped. Core's
credential, store and Git metadata exclusions remain authoritative. Results
outside the supplied regular-file set are dropped and counted in the audit.
Expiry empties the permitted paths and blocks scanning and execution targets.
Samples are unavailable in phase 1: a nonempty `samples` list is refused.

Network targets must be HTTP(S) URLs on `localhost`, `127.0.0.0/8` or `::1`, with
no URL credentials. Non-loopback targets are always refused, even if explicitly
listed. Network targets require `authorised_by` and `expires`. Declaring a
loopback target does not expose a network scanner; dynamic scanning, sample
execution and PoCs are unavailable in phase 1. Scanners must operate offline:
online OSV lookups, Semgrep registry rulesets and all remote configs are refused
outright, including loopback config URLs. Approval cannot enable these modes.

The earlier `.agenthead/security-scope.json` is read only when the canonical
file is absent. The normalized scope returned by `scope show` uses the earlier
`allowedPaths`, `allowNetwork` and `networkTargets` names; these aliases are also
accepted in the canonical file. `scope init` writes this normalized form,
exclusively, preserving any existing canonical file. Conflicting aliases and unknown fields are refused.

The following optional scope fields control trusted remediation execution:

```json
{
  "tools": [
    "semgrep",
    "gitleaks",
    "osv-scanner",
    "syft",
    "trivy",
    "bandit",
    "gosec",
    "cosign",
    "sarif",
    "conductor",
    "npm",
    "git",
    "codex",
    "claude",
    "cursor",
    "cursor-agent"
  ],
  "sandbox": {
    "mode": "isolated-copy",
    "timeoutMs": 600000,
    "maxOutputBytes": 67108864,
    "execution": "approval",
    "testCommand": ["npm", "test"]
  }
}
```

These are the defaults. `tools` narrows scanner, agent and test executable
names; no executable paths or arguments are accepted there. `execution: "deny"`
blocks remediation. `testCommand` is a trusted local configuration argv array,
not a scanner argument interface. `timeoutMs` ranges from 1 to 600000 and
`maxOutputBytes` from 1 to 67108864. Scanners inherit these limits. Stdout and
stderr share one cap; file reports have the same cap. Processes are terminated
as a group on timeout or overflow. Executables found inside the project are
refused, including project-local PATH substitutions.

## Scanner configuration and execution

`.agenthead/security/tools.json` narrows shipped adapters and accepts only these
options:

```json
{
  "allow": [
    "semgrep",
    "gitleaks",
    "osv-scanner",
    "syft",
    "trivy",
    "bandit",
    "gosec"
  ],
  "pins": { "semgrep": ">=1.90 <2" },
  "semgrep": { "configs": ["rules/security.yaml"] },
  "osv-scanner": { "offline": true }
}
```

Absent configuration allows all seven adapters with offline defaults. Pins use
space-separated `=`, `>=`, `>`, `<=` or `<` comparisons against numeric versions;
a mismatch or unparseable version blocks the scan. Local Semgrep rule files
must be in the copied scan scope. `p/…` and `r/…` registry rulesets, remote
configs and `auto` are refused in phase 1. Unknown options,
free-form `args`/`argv`, alternate executables and shell options are refused.
CLI and MCP callers can select tools and paths; they cannot supply scanner argv.

Each adapter constructs a fixed template:

| Tool          | Fixed scan argv                                                                                                                                                                                                                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Semgrep       | `scan --oss-only --sarif --metrics=off --disable-version-check --config <local-rules> --no-git-ignore .`                                                                                                                                                                                             |
| Gitleaks 8    | `dir --no-banner --redact=100 --report-format json --report-path <temporary-report> .`                                                                                                                                                                                                               |
| OSV-Scanner 2 | `scan source --offline --format=json --recursive .`                                                                                                                                                                                                                                                  |
| Syft          | `scan dir:. --config <empty-config> -o cyclonedx-json --quiet`                                                                                                                                                                                                                                       |
| Trivy         | `fs --format json --scanners vuln,misconfig,secret --offline-scan --skip-db-update --skip-java-db-update --skip-check-update --skip-version-check --config <empty-config> --cache-dir <temporary-cache> --ignorefile <empty-file> --secret-config <empty-config> --skip-dirs security-trivy-cache .` |
| Bandit        | `-r . -f json -c <empty-config>`                                                                                                                                                                                                                                                                     |
| Gosec         | `-fmt sarif -out <temporary-report> -stdout -verbose json ./...`                                                                                                                                                                                                                                     |

Multiple configured Semgrep rulesets repeat `--config`. Without configuration,
a small first-party local SQL-concatenation ruleset is used. This is a limited
starting ruleset. Gitleaks scans current files, excluding Git history. OSV
requires manually provisioned offline databases under the scoped
`security-osv-db/osv-scalibr/<ecosystem>/all.zip` directory. Setting
`osv-scanner.offline` to `false` is a configuration error, before any scanner
process starts. CLI and MCP enforce the same offline-only scanner policy.
There is no approval-gated scanner network path. MCP cannot grant approvals.

Scanners run without a shell on disposable copies of permitted regular files.
Git metadata, node_modules, credentials, storage and automatically discovered
scanner configuration files are omitted. HOME and temporary/config/cache paths
point to empty temporary directories. The inherited environment is stripped;
only PATH, platform necessities and fixed offline/config controls are supplied.
No API keys, proxy credentials, NODE_OPTIONS or arbitrary caller environment
variables are inherited. Raw report bytes and diagnostics are secret-filtered
and archived before finding parsing, including failed scanner output. Gitleaks
`Secret` and `Match` values and Trivy secret `Match` values become exact patterns for the core filter before
report or diagnostic storage. Source lines identified by fully redacted Gitleaks
reports also extend the shared in-memory evidence/ledger filter before
remediation, keeping those lines out of conductor diffs. Malformed secret
reports withhold diagnostics.
Syft inventory documents use evidence kind `doc` and produce no findings.

This is host execution with input isolation, not a kernel sandbox or firewall.
Installed scanner binaries, agents, override modules and project tests are
trusted code running with the user's OS permissions. Container isolation and
dynamic analysis belong to later phases. Core's concurrent directory-swap and
hard-link assumptions still apply.

## Phase 2: offline scanners and supply-chain checks

Phase 2 adds Trivy filesystem scanning, Bandit Python SAST, Gosec Go SAST and
Cosign artifact verification. All binaries remain optional and must be installed
separately. `agenthead doctor --json` includes all eight tools in `security.tools`
without executing them. The same scope, tool allow-list, isolated copies,
stripped environment, timeouts, shared stdout/stderr cap, report cap, secret
filter, fingerprints and append-only records apply. Existing remediation and
patch approvals retain their exact binding and single-use rules. These static,
read-only checks need no execution approval and cannot enable network access.

```sh
agenthead security scan --tools trivy,bandit,gosec --json
agenthead security verify-artifact dist/release.tar.gz \
  --bundle dist/release.sigstore.json \
  --identity release@example.org --issuer https://issuer.example.org --json
agenthead security verify-artifact dist/release.tar.gz \
  --bundle dist/release.sigstore.json \
  --identity release@example.org --issuer https://issuer.example.org \
  --attestation dist/provenance.json --json
```

Trivy requires a manually provisioned local database at
`security-trivy-cache/db/trivy.db` and `security-trivy-cache/db/metadata.json`.
Both must be regular files included in the scan targets and scope; otherwise it
refuses before invoking Trivy and prints a provisioning hint. Optional Java DB
files use `security-trivy-cache/java-db/trivy-java.db` and `metadata.json`.
Only these known files are copied to the temporary cache. Trivy uses bundled
misconfiguration checks, skips all database/check updates and version checks,
and disables online dependency resolution. It reports vulnerabilities, failed
misconfiguration checks and secrets. Local Trivy ignore/config files and Bandit
INI configuration cannot override the fixed options. Go module proxies, checksum
lookups and toolchain downloads are disabled (`GOPROXY=off`, `GOSUMDB=off`,
`GOTOOLCHAIN=local`, `GOENV=off`, `GOWORK=off`, `CGO_ENABLED=0`); dependencies must
already be available in the isolated input. Gosec writes SARIF findings and JSON
diagnostics; any Go analysis errors fail the scan even when SARIF is empty.
Bandit analysis errors likewise fail. No scanner/database installation or
network fetch is performed. See [Trivy air-gap controls](https://trivy.dev/docs/v0.55/guide/advanced/air-gap/).

Cosign runs the fixed template below on scoped copies, with exact certificate
identity and issuer constraints (no regex or key/URL override interface):

```text
verify-blob --offline --bundle <copied-bundle> --certificate-identity <id> --certificate-oidc-issuer <iss> --trusted-root <copied-trusted-root> <copied-artifact>
```

Provision a trusted Sigstore root separately at
`security-sigstore/trusted_root.json` inside scope. This explicit root avoids
implicit TUF network refreshes with an empty HOME. The bundle must contain the
signature, certificate and log/timestamp material needed for offline verification;
missing trust material or an unsupported Cosign version fails closed. AgentHead
does not disable signature, identity, issuer or transparency checks to make a
bundle pass. See [Sigstore verification](https://docs.sigstore.dev/cosign/verifying/verify/)
and [offline trust provisioning](https://github.com/sigstore/cosign#verify-a-container-in-an-air-gapped-environment).

An optional `--attestation <file>` accepts an in-toto statement or a DSSE envelope
with `application/vnd.in-toto+json` payload, using SLSA provenance v1 or v0.2.
The statement must contain a subject SHA-256 matching the artifact bytes and an
exact builder id listed in the scope's optional field:

```json
{
  "version": 1,
  "slsa": {
    "allowedBuilders": ["https://builder.example.org/release"]
  }
}
```

The default builder allow-list is empty. SLSA v1 uses
`predicate.runDetails.builder.id`; v0.2 uses `predicate.builder.id`. The separate
attestation receives a structural digest/builder policy check; its signature is
**not authenticated** by the artifact's blob bundle. The result explicitly sets
`provenance.authenticated: false` and is not a SLSA-level or trusted-builder
certification. Authenticate the statement separately before relying on its
builder claim. See the [SLSA provenance specification](https://slsa.dev/spec/v1.0/provenance).

Every completed verification attempt appends an `artifact_verification` audit
event mirrored as a ledger fact, with independent signature/provenance outcomes,
input SHA-256 hashes, expected identity/issuer, scope hash and diagnostic evidence
handle. A missing Cosign is recorded as `unavailable` and exits 2. Signature or
provenance failure, missing trusted root, timeout, output overflow or changed
copied inputs/scope exits 1. Success requires the signature and every requested
provenance check to pass. Artifact, bundle, trust root and attestation must be
scoped regular files within the configured byte cap. Checks never execute the
artifact. Earlier records are never updated or deleted.

## Records, finding state and approvals

Schema version 7 adds `security_audit` (`id`, `at`, `payload_json`) and
`security_findings` (`id`, `scan_id`, `fingerprint`, `record_json`, `evidence_id`).
Triggers reject UPDATE, DELETE and replacement of existing IDs in both tables.
Core's append-boundary evidence audit hashes their prior rows and trigger
schema, so modifying records after removing triggers is also detectable.
Audit events are additionally mirrored as observed ledger facts. Invocations
record argv, scope hash and exit status; executed results append ledger checks.
`security audit` prints the append-only events; it does not claim an externally
anchored cryptographic log or perform a historical hash-chain verification.
Scope changes are recorded with an exact file-byte hash when next observed.
The tools configuration participates in the same approval binding.

Anyone with write access to `.agenthead/agenthead.db` can INSERT forged audit
rows, including approval authorisations. The triggers protect existing rows;
they do not authenticate inserts. **Database write access equals approval
authority. Agents must not be given direct write access to `.agenthead`.**
During `agenthead run`, the conductor's storage audit detects protected file
writes, schema changes and modifications to existing database rows. It permits
append-only additions, so it cannot authenticate newly inserted approval rows.
This detection is not a substitute for restricting direct storage access.

An agent running as the same OS user can drive a pseudo-terminal, read the
confirmation code and type it back. The interactive check is friction against
accidental or naive self-approval, not authentication. Real separation requires
a different OS user with restricted storage access or an out-of-band approval
channel; a TTY does not establish human identity.

Fingerprints use tool, rule, canonical relative path and a scanner partial
fingerprint or normalized snippet, falling back to the filtered message.
Dependency identities include package name, version and advisory. Line numbers
remain display metadata and do not change fingerprints. Findings reference the
archived report; `show` returns its recovery handle for `agenthead recover`.

State is derived, never updated in a finding row: `open` is the conservative
default; `fixed` requires an applied security change followed by a successful
covering scan without that fingerprint; `suppressed` requires an accepted
memory decision linked to the finding's current evidence. `suppress` creates
only a proposed decision. Accept it through project memory, retaining its title
and evidence links. Stale source evidence stops the suppression from applying.
`findings` defaults to all states; `--open`, `--fixed` and `--all` filter the view.
A clean scan alone does not prove a historical finding was fixed. Partial scans
and scans of disposable candidates do not clear findings elsewhere.

Approvals bind the workspace, operation, exact argv or patch digest, input
snapshot and hash of the exact scope/config bytes. They expire 15 minutes after
request creation and are single-use. A database uniqueness constraint prevents
concurrent consumption. Creating a request does not authorise it, including on
an interactive terminal. Pending operations fail closed with exit 3 and print the request,
including its operation ID, exact context, binding and expiry:

```sh
agenthead security fix <finding-id>
# The user reviews in their own terminal, with stdin AND stdout on a TTY,
# then types the 6-character code shown on /dev/tty within 60 seconds:
agenthead security approve <request-id>
# After authorisation, repeat the exact original operation and arguments:
agenthead security fix <finding-id> --approve <request-id>
agenthead security deny <request-id>  # revoke with the same terminal confirmation
```

The CLI's `agenthead security approve <request-id>` requires both stdin and
stdout to be interactive TTYs and opens `/dev/tty` directly for review and input.
It displays the operation, scope hash and request context (including argv or a
patch digest and file summary), then a random 6-character code generated with
`crypto.randomInt`. Only an exact typed match within 60 seconds lets the CLI
write `approval_authorised`; wrong input, EOF, terminal errors or timeout refuse
approval. The code is printed only to `/dev/tty`, never to the audit, stdout,
stderr or a file. Expiry, scope and revocation are checked again after input.
`security deny` uses the same TTY requirements and confirmation.
A consuming `--approve` call requires the authorisation event after the request, with the same
binding. A printed ID alone never authorises an operation. Non-TTY errors direct
the user to this terminal command and never print a ready-to-paste `--approve`
hint. There is no inline approval during an operation, environment-variable bypass or MCP approval
tool. Changed bytes, inputs, argv, revoked IDs, expiry and reuse fail closed.
Application and execution are separate approvals and each needs terminal
authorisation before its ID can be consumed.

## Remediation

`security fix` uses existing `security_review` routing, strict evidence retention
and the conductor's plan, implement and independent verifier flow. Configure
role targets under `classes.security_review` in `.agenthead/routing.json`.
Defensive prompts require a minimal fix and prohibit third-party targeting,
malware, evasion, credential attacks, samples and PoC execution.

An execution approval binds the finding, input snapshot, configured agents,
routing, test argv and `--max-rounds`. `--agents <local-module>` follows `agenthead run`'s
adapter API; the source must be in scope and its content digest is approved
before executable module code is imported. Native model-agent service traffic
remains the agent's responsibility, as with the conductor; those services are
not network scan targets and cannot be enabled by listing third-party targets.

The module builds a temporary Git baseline containing scoped source files,
without remotes or node_modules. It neither installs dependencies nor changes
the main tree during implementation. Tests must be runnable in this copy.
Remediation currently requires offline scanner configuration, so baseline and
candidate use the same approved local rules and offline database inputs.

After conductor `SHIP`, AgentHead itself rescans the whole scope with the
originating adapter and runs the configured tests on the exact candidate.
Verification requires all of the following:

- The original fingerprint is absent.
- No new finding of equal or higher severity appears in touched files, compared
  with the baseline. Unknown severity is treated conservatively.
- Tests actually pass; timeout, missing tools and output overflow block.
- The independent verifier says `SHIP` and executed ledger checks verify the
  candidate. A reported pass cannot override a failed host rescan or test.
- Verification leaves the candidate source unchanged.

The candidate diff is a ledger change, host results are executed checks and the
fixed claim links those checks under `sec-<fingerprint8>`. Failed verification
stays unverified. A successful UTF-8 patch is archived as immutable evidence.
A separate approval binds that patch digest before applying to the main tree.
Retried application uses the stored candidate, with the original input snapshot,
scope and invocation options rechecked. Its approval must also be authorised by
the user in their terminal. Removed secrets are filtered from the audit diff; exact
safe replacement bytes and base hashes drive application. Binary or
secret-filter-altered replacements are refused. There is no automatic merge
or commit of the user's project. Applying a candidate does not claim that tests
ran on the main tree; scan again to derive the main-tree finding state.

## MCP, tests and phase boundaries

`security_scope`, `security_findings`, `security_show` and `security_scan` return
MCP untrusted-data envelopes. Scan schemas are strict. There is no MCP fix,
free-form execution, sample, approval or patch-application interface.

Tests use recorded SARIF/JSON fixtures, fake agents and scanners, real harmless
processes and local Git/test commands. Coverage includes exact argv snapshots,
argument refusal, scope escapes and expiry, the loopback restriction, approval
binding/reuse/expiry, append-only triggers and audit tampering, shifted-line
fingerprints, secret-free persisted output and fix verification failures. The
existing small seeded benchmark fixtures remain; these checks make no
real-scanner recall, precision or repair-rate claim.

Phase 1 intentionally excludes dynamic scanning, containers, PoCs, malware
analysis, incident investigation, parallel bulk fixes, history scans and
automatic merges. SARIF ingestion is exposed; arbitrary JSON imports from
other scanner families and the broader benchmark corpus are not implemented.
