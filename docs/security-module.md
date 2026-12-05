---
title: Defensive security module
nav_order: 26
---

# Defensive security module

`@agenthead/security` provides local, defensive source review. It normalizes
scanner findings, archives filtered reports and SBOMs as core evidence, and
appends actions to the existing verification ledger under task `security`.
It adds no third-party runtime dependencies and does not install tools for you.

```sh
agenthead security scope init
agenthead security scope show --json
agenthead security scan --tools semgrep,gitleaks,osv-scanner --json
agenthead security findings --severity high --json
agenthead security sbom --json
agenthead security fix <finding-id>
agenthead ledger show --task security
```

Missing binaries are reported as **skipped**, never as a clean scan. A scanner
failure, invalid output, timeout or output overflow is an error; the CLI exits 1.
Findings are historical observations, not a continuously updated vulnerability
status. Repeated scans append evidence and deduplicate the findings view by
fingerprint. A clean subsequent scan does not erase an older observation.

## Scope schema, version 1

`.agenthead/security-scope.json` is JSON with the following complete default:

```json
{
  "version": 1,
  "allowedPaths": ["."],
  "allowNetwork": false,
  "networkTargets": [],
  "tools": [
    "semgrep",
    "gitleaks",
    "osv-scanner",
    "syft",
    "sarif",
    "conductor",
    "npm",
    "git",
    "codex",
    "claude",
    "cursor"
  ],
  "sandbox": {
    "mode": "isolated-copy",
    "timeoutMs": 120000,
    "maxOutputBytes": 4194304,
    "execution": "approval",
    "testCommand": ["npm", "test"]
  }
}
```

A missing file uses these defaults. `scope init` creates it exclusively and
preserves an existing file. Unknown fields and invalid values are refused.
`allowedPaths` is a nonempty list of files or directories inside the core
`WorkspaceBoundary`; `.` denotes the project root, never its parent. All paths
are checked again against the real workspace, credential exclusions, store
exclusion and symlink boundaries. Git metadata is excluded too. Narrowing the
scope also restricts the findings view. Scanner locations outside their supplied
file set are refused, including absolute paths and encoded SARIF paths.

`allowNetwork` is a boolean. Enabling it requires a nonempty `networkTargets`
list of exact HTTPS origins, such as `https://api.anthropic.com`, with no paths,
credentials or wildcards. A declared target does not grant approval. Native
remediation agents require this network authorization plus execution approval.
Phase 1 scanner adapters always use offline modes; no remote rules, downloads,
container image pulls, URL scans or online OSV queries are exposed.

`tools` lists executable names and built-in capabilities (`sarif`, `conductor`).
Every requested scanner, remediation agent and test executable must be listed.
Installed scanner and test binaries must resolve outside the project, preventing
project-local PATH entries from substituting a sample for a tool. A missing
disallowed tool is refused rather than silently skipped.

`sandbox.mode` currently accepts only `isolated-copy`. Scans receive copies of
permitted regular source files, without Git metadata, node_modules, credential
files, store contents, directory symlinks or auto-discovered scanner configs.
Scanners use a temporary HOME and explicit offline settings, and inherit no
credentials. `timeoutMs` is an integer from 1 to 600000;
`maxOutputBytes` is from 1 to 16777216, covering combined stdout/stderr and
report files. Overflow and timeout kill the process group and invalidate results.
`execution` is `approval` or `deny`; `deny` refuses remediation and project test
execution. `testCommand` is a nonempty argv array beginning with an allow-listed
binary, executed without a shell. It defaults to `npm test`.

**Limits:** this policy is input isolation, not a kernel sandbox. Installed
binaries, agent adapters, local override modules and project tests must be
trusted; they run with the user's OS access. Offline flags and explicit origins
are policy controls, not a firewall against a compromised binary or agent.
Use an OS sandbox or isolated environment when stronger containment is required.
Core's assumptions about concurrent directory swaps and hard links still apply.
The module never intentionally gives a scanner paths outside the boundary.

## Audit and human approval

Actions append facts with observed provenance to the existing ledger: scan
starts and finishes, tool invocations with argv and exit codes, skipped tools,
findings, approvals and remediation attempts. Executed tool results also append
checks with executed provenance. Raw reports and SBOMs use evidence and its blob
archive. No database schema or storage audit exception is introduced. All stored
bytes pass through the existing secret filter. Gitleaks-identified `Secret` and
`Match` values also become exact patterns for that same filter, covering formats
unknown to its built-ins. Filtering is not a guarantee that every secret is found.

Sensitive execution, network use and patch application require a human TTY
answer of `yes`, or an explicit prior request ID:

```sh
agenthead security fix <finding-id> --approve security-<request-id>
```

Requests print their operation, scope/input binding and context on stderr and
are appended to the ledger. The default in non-interactive or `--json` mode is
deny. IDs are single-use, bound to the workspace, scope, operation and inputs;
unknown, consumed, mismatched or stale IDs are refused. Denials are recorded.
An agent with direct write access to the SQLite database can forge ledger rows;
this gate authenticates explicit user interaction in a trusted local process,
not the identity of an adversarial caller invoking the CLI with a known ID.
MCP cannot grant approvals and exposes no fix, sample execution or patch tool.

## Supported tools

| Tool                      | Behavior and installation hint                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Semgrep Community Edition | SARIF via the OSS engine with a small first-party local SQL-concatenation rule set; metrics/version checks off. Install with `pipx install semgrep` or follow [Semgrep](https://semgrep.dev/docs/getting-started/). This limited default is not a comprehensive ruleset.                                                                                                                      |
| Gitleaks 8                | Headless directory scan, JSON report, full scanner redaction; current files only, not Git history. `brew install gitleaks` or use [upstream releases](https://github.com/gitleaks/gitleaks/releases).                                                                                                                                                                                         |
| OSV-Scanner 2             | `scan source --offline --format=json --recursive`; provision databases manually under workspace `security-osv-db/osv-scalibr/<ecosystem>/all.zip`, included in allowed paths. No implicit download; missing data is an error. Install from [upstream releases](https://github.com/google/osv-scanner/releases); see [offline mode](https://google.github.io/osv-scanner/usage/offline-mode/). |
| Syft                      | Local directory catalog, CycloneDX JSON stored as evidence; update and remote-license lookups disabled. `brew install syft` or use [upstream releases](https://github.com/anchore/syft/releases).                                                                                                                                                                                             |
| SARIF 2.1.0               | `Security.ingestSarif(path)` accepts a scoped local report from another tool. Supports rule metadata, artifact indexes and URI bases. No process or remote fetch occurs.                                                                                                                                                                                                                      |

Normalized findings carry `id`, `tool`, `rule`, `severity`, `file`, `startLine`,
`endLine`, `message`, `cwe`, `cve` and `fingerprint`. Missing locations are null;
CWE/CVE lists can be empty. Unrecognized severities remain `unknown`. Fingerprints
identify filtered observations; they do not prove a vulnerability is exploitable.
Fixtures under `packages/security/fixtures` and two explicitly vulnerable sample
projects under `packages/bench/tasks/security` test these formats without real
tools or model accounts.

## Remediation

`security fix` uses core's existing `security_review` routing class, project
routing configuration and the conductor's normal planning, implementation and
independent review loop. Security packing stays detailed and strict. The first
approval covers executing trusted model agents and project tests in a scoped
copy. A trusted local module can be supplied with `--agents <module>` using the
same API as `agenthead run`; its adapter names must be in the tool allow-list.
The security command requires the module to be inside scope and binds its content
hash to the request. It imports executable module code only after approval.
Such modules are responsible for declaring any network requirements when using
the programmatic API. They are executable trusted local configuration.

The module creates a disposable Git baseline from permitted files. It does not
install dependencies or copy node_modules; prepare tests that can run in this
copy or verification will fail. After conductor SHIP, it reruns the originating
scanner on changed files and executes `sandbox.testCommand` itself. Missing or
failed scanners, the original rule still firing on the affected file, failing
tests, or source edits left by verification all block application.

A successfully verified UTF-8 patch is stored as immutable evidence. A separate
approval names that exact candidate. Retrying its request ID applies the stored
candidate instead of regenerating it. The whole permitted input snapshot and
scope must still match; changed inputs require a new verification. Applying
appends a normal ledger change. Removed secrets are redacted in the audit diff;
exact safe replacement bytes and base hashes drive application. Binary patches
and replacement source whose bytes would be changed by secret filtering are
refused. Imported findings without a supported originating adapter cannot be
auto-remediated. Verification happens in the copy;
it does not establish that checks ran on the main tree after application.

## MCP and non-goals

`security_scope` views validated scope, `security_findings` reads filtered
findings, and `security_scan` runs the same scope-checked offline scanners.
Results use MCP's existing untrusted-data envelopes.

This module is for defensive review of authorized local projects. Non-goals are
offensive use against third parties, malware creation or evasion, exploit/PoC
execution, automatic merging, remote scanning, and guarantees of complete
vulnerability detection. No sample-execution interface is provided in phase 1.
