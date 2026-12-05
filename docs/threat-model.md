---
title: Threat model
nav_order: 21
---

# Threat model

This document describes what AgentHead protects, where the trust boundaries are, and, for each threat, the defence in the code and the test that covers it. A threat marked **Planned** has no implementation yet. Every code and test reference below was checked against the repository.

`packages/core` holds the evidence store, the secret filter, the workspace boundary, the verification ledger and project memory. `packages/cli` (the `agenthead` command) and `packages/mcp` (the `agenthead-mcp` stdio server) call into it and add no evidence storage of their own; the CLI also appends pack counts to `.agenthead/cli-events.jsonl`. `packages/graph` (the code graph) and `packages/bench` (the benchmark harness) are not covered by this model, except the code graph's optional LSP bridge (`@agenthead/graph/lsp`), which starts language server processes and appears under threats 3, 4, 5 and 8. The CLI's `definitions` and `references` commands and the MCP tools of the same names use it.

`packages/security` reuses core evidence, filtering and boundaries and the
conductor run loop. Its CLI/MCP entry points are covered by the controls and
limits below.

## Scope and assets

AgentHead keeps its state inside the project it serves: a SQLite database at `.agenthead/agenthead.db` and a blob archive under `.agenthead/blobs/`.

| Asset                          | Where it lives                                      | What matters                                         |
| ------------------------------ | --------------------------------------------------- | ---------------------------------------------------- |
| Project source                 | The workspace, outside `.agenthead`                 | AgentHead reads it only to hash file sources         |
| Archived tool output           | `.agenthead/blobs/<xx>/<sha256>`                    | Confidentiality and integrity                        |
| Evidence database              | `.agenthead/agenthead.db`, including the FTS5 index | Confidentiality; records stay tied to their source   |
| Ledger and project memory      | `.agenthead/agenthead.db`, separate tables          | Confidentiality; no credentials or model reasoning   |
| Secrets present in a workspace | `.env*` files, key files, tokens in output          | Must not reach the database, the archive or an agent |

In scope: the agent or tool supplying evidence, the content that comes back out, and the files AgentHead reads and writes. Out of scope: an attacker who can already write to the project directory or to `.agenthead`. Blob corruption is detected (see Credential leakage), but database rows are not integrity-protected. Also out of scope: whether what a caller reports is true. The verification ledger records the checks a caller says it ran; a caller that reports a check it never ran, or marks it `executed` without running it, is not detected.

## Trust boundaries

| Boundary                         | What crosses it                                   | Controls today                                                                                          |
| -------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Agent <-> AgentHead              | Evidence, file paths, blob hashes, search queries | Secret filter on input; boundary check on paths; hash validation; parameterised, quoted queries         |
| AgentHead <-> filesystem         | File sources, the database, blobs                 | `WorkspaceBoundary`: project root, credential exclusions, symlink checks                                |
| Stored content <-> model context | Records and archived bytes returned to the agent  | Filter re-applied on every read; MCP results in an untrusted-data envelope; CLI output is unmarked      |
| Project <-> project              | Evidence and files of other workspaces            | One database and archive per project root; paths outside the root refused                               |
| AgentHead <-> language server    | Queried file text; the locations it returns       | Opt-in (`AGENTHEAD_LSP=on`); executable not looked up in the project; returned paths checked; deadlines |
| Claude Code hooks <-> AgentHead  | Bash commands and output; the stop hook's reply   | Opt-in; secret filter on ingest; the reply holds only AgentHead's own text and ledger entry ids         |

## Threats

### 1. Prompt injection through stored or retrieved content

**What could go wrong.** Stored evidence, such as tool output, a fetched document or a source comment, contains text written to steer the model ("ignore previous instructions"). When AgentHead returns it, the agent treats it as an instruction.

**Defence today.** None against the injection itself: AgentHead does not execute stored content. The MCP server wraps every result that carries stored content (search, recover, pack, ledger and memory tools), and the project paths of the code navigation tools (definitions, references), in a labelled envelope (`untrusted` in `packages/mcp/src/envelope.ts`): a notice that the block is data and not instructions, and delimiters carrying a random nonce that the stored text cannot guess, so it cannot forge the closing line. This lowers the chance that an agent obeys the content; it does not prevent it. The CLI prints stored content (`recover`, `pack`, `ledger show`, `decision show`, `task list`, `links citing`) and the paths `definitions` and `references` find as plain text with no marking. Every record also carries metadata that lets a consumer tell observed output from inference: every record carries `kind`, `provenance`, `source`, `produced_by` and `task_id` (`EvidenceRecord` in `packages/core/src/evidence-store.ts`, with `CHECK` constraints in `packages/core/src/migrations.ts`), so a consumer can tell observed output from inference. Search text is bound as a statement parameter, and `EvidenceStore.search` quotes each token as an FTS5 phrase, so query text cannot change query syntax.

**Tests.** Envelope, in `packages/mcp/src/server.test.ts`: "wraps stored text in a labelled data envelope the text cannot close"; "wraps hostile metadata as well as content"; "wraps stored ledger text in an envelope it cannot close"; "wraps hostile memory text in an envelope it cannot close". Nothing tests the CLI output, which is unmarked. Groundwork: `packages/core/src/evidence-store.test.ts`, "preserves supplied metadata and supports FTS5 phrases and operators"; "search matches tokens literally"; "search never throws on ordinary text: %j".

**Planned.** The CLI marks retrieved content as untrusted data the way the MCP server does. Neither layer can force an agent to treat the content as data.

### 2. Credential leakage

**What could go wrong.** A token, key or password in tool output, a source file or a command line is stored, indexed, archived or returned to the agent, and then leaves the machine in a model request.

**Defence today.**

- `SecretFilter` (`packages/core/src/secret-filter.ts`: `redact`, `redactBytes`) replaces provider credentials, JWTs, PEM private keys, connection-string passwords, `Authorization` values, key-value credentials and high-entropy tokens with typed markers such as `[REDACTED:aws-access-key]`. Projects can add patterns and disable built-ins through `EvidenceStoreOptions.secretFilter`.
- Key-value detector (`assignment` and `scanAssignments`): in env, JSON, YAML and `key: value` form it redacts only the value, under the type `credential`. The key list is closed and the key must end the name: `password`, `passwd`, `pwd`, `passphrase`, `secret`, `token`, `api_key`, `secret_key`, `private_key` or any name ending in `_key` (`token_count` and `password_hash` are not keys). Placeholders (`changeme`, `<...>`, `${...}`, `xxx`), empty values, version strings, `PWD` paths, public-key style names (`sort_key`, `primary_key`) and unquoted code such as `password = getConfig()` are left alone (`isCredential`).
- Authorization detector (`authorization`): the credential after `Bearer` or `Basic` is replaced under the type `authorization`; single-case words and placeholders are not.
- Escaped forms: `redact` also scans a decoded view of the text (`unescapeView`) for `\/`, `\"`, `\uXXXX`, `\xXX` and ASCII `%XX`, and redacts the original characters each match came from. A secret written as `AK%49A...` or inside a JSON-escaped URL is caught.
- Compatibility forms: a further view (`compatibilityView`) replaces each character whose NFKC form is ASCII with that ASCII (fullwidth and mathematical letters, ligatures, superscripts, enclosed and Roman numerals, wide and no-break spaces), on top of the escape view. A key written as `ＡＫＩＡ...` or `\uff21KIA...` is caught.
- Base64: `scanBase64` decodes each base64 or base64url run of 16 to 65,536 characters in the most decoded view. When the bytes are UTF-8 text without control characters, the text and its views go through every detector except the entropy fallback, and a match replaces the whole run with that detector's marker (a Kubernetes secret value, a kubeconfig `client-key-data`, a `data:text/plain;base64,` payload).
- UTF-16: `redactBytes` detects UTF-16LE and BE (`sniffUtf16`: a byte order mark, or mostly-ASCII code units in one byte order), decodes, filters and re-encodes in the same byte order, and keeps lone surrogates and a trailing odd byte. Other bytes are filtered as UTF-8 or Latin-1, unmatched bytes unchanged.
- Long connection-string passwords: the ADO/ODBC and libpq expressions match the first 256 characters of a value, and `extendValue` then extends the match to the value's real end (closing quote or brace, the next `;`, or unescaped whitespace), so the whole password is redacted at any length.
- Exemptions that keep evidence usable: Subresource Integrity and `sha*-` or `sha*=` digests, and `data:` URI payloads, are skipped by the high-entropy fallback only (`digestPrefix`, `digestSeparator`, `dataUri`). Specific detectors still run over them, including over their decoded base64. The fallback never runs on decoded base64, so a digest, an image or an inline source map is not redacted for looking random once decoded.
- `VerificationLedger` (`packages/core/src/verification-ledger.ts`) filters `task_id`, `produced_by`, text, command, diff and the recovery handle before the insert, hashes the filtered diff, archives check output through `BlobArchive.put` (so it is filtered too), and filters entries again on read.
- `EvidenceStore.put` filters content, source metadata, `produced_by`, `task_id`, `extracted_at` and caller-supplied IDs before the SQLite insert (`storeContent`, `filterSource`, `filterMetadata`, `filterId` in `packages/core/src/evidence-store.ts`).
- `BlobArchive.put` filters tool output before hashing and writing, so no original blob exists. The FTS index is built from the filtered text.
- `EvidenceStore.decode` and `BlobArchive.read` filter again on every read, so a stricter policy also covers rows and blobs written earlier. `BlobArchive.reference` rewrites a legacy blob under its filtered digest.
- Error messages from `resolveSource` and `searchRaw` are filtered, so a credential in a path or query is not echoed in an exception.
- Blob temporary files are created with mode `0o600` (`writeBlob` in `packages/core/src/blobs.ts`). No test checks the mode.
- `readBlob` verifies the SHA-256 of a blob on read and throws `BlobCorruptedError` on a mismatch.
- Project memory (`ProjectMemory` in `packages/core/src/project-memory.ts`) refuses a decision or task whose title, body or notes the secret filter would change, or that looks like model reasoning, with `ForbiddenContentError`, which names the field and the detectors but never the value. Fields outside the documented policy (`packages/core/README.md`, "Field policy") are refused, a link stores the evidence row's own id (masked in the evidence table when it looked like a secret on the way in) and is reported as the store reports that id, and reads filter again. The MCP memory tools take strict schemas, so an extra field such as `reasoning` is refused rather than dropped.

**Tests.**

- `packages/core/src/secret-filter.test.ts`: "replaces %s wherever it occurs"; "handles keyword-style connection syntax"; "redacts an entire multiline PEM and preserves the following lines"; "preserves ordinary code, hashes, UUIDs and low-entropy values"; "finds generic tokens embedded in URLs and handles slash-containing Base64"; "honors entropy threshold, minimum length and disabled detector names"; "adds custom patterns globally, coalesces overlaps, and preserves its own markers"; "retains unmatched binary bytes, byte offsets and UTF-8 text".
- `packages/core/src/secret-filter.test.ts`, nested groups:
  - "long connection-string passwords": "redacts ODBC Pwd values of %i characters to their real end" (300 and 1000 characters, quoted, braced and unquoted); "redacts an ADO value with a space after the bound"; "redacts long libpq passwords completely"; "treats pwd as a key but not the working directory"; "does not redact a signature that defaults a password parameter".
  - "key-value secrets": "redacts only the value in printenv-style output"; "handles JSON, YAML and colon forms"; "redacts the credential in Authorization headers"; "does not touch ordinary code and prose"; "is idempotent and can be disabled by label"; "lets specific detectors name a credential they already cover".
  - "escaped forms": "redacts a Slack webhook with escaped slashes"; "redacts a URL-encoded connection string"; "redacts values spelled with \u and \x escapes, even with escaped quotes"; "leaves ordinary escapes, percent signs and plain text alone"; "keeps plain matches and escaped ones in the same text".
  - "base64-encoded credentials": "redacts a run that decodes to %s, padding and all" (AWS key, PEM key, `DB_PASSWORD=`, GitHub token, base64url Slack webhook); "redacts Kubernetes secret and kubeconfig values"; "decodes base64 behind JSON escapes and inside data: URIs"; "keeps base64 that decodes to binary, ordinary text or nothing it recognises" (including an inline source map); "decodes runs of 16 to 65,536 characters, and leaves longer runs to the entropy rule"; "is idempotent and honours disabled detectors in decoded text".
  - "Unicode compatibility forms": "redacts fullwidth and mathematical letters as their ASCII"; "reads wide spaces as spaces and escaped compatibility forms too"; "leaves ordinary non-ASCII text alone" (Japanese with fullwidth punctuation, ligatures, superscripts, Julia identifiers, emoji); "maps offsets back through astral characters and expansions".
  - "UTF-16 output": "redacts UTF-16LE with and without a byte order mark"; "redacts UTF-16BE with and without a byte order mark"; "keeps non-ASCII text, lone surrogates and a trailing odd byte"; "returns untouched UTF-16 and ignores sparse NUL bytes in binary".
  - "digests and data URIs": "leaves a package-lock.json snippet unchanged"; "exempts the digest %s"; "exempts a data: PNG but still scans around it"; "does not exempt the same text without a digest or data prefix".
  - "sk- prefix": "leaves the name %s alone"; "still redacts keys at the start of a token".
- `packages/core/src/evidence-security.test.ts`: "filters each credential before publishing records, search terms and archive bytes" (records, FTS vocabulary, WAL and every blob on disk); "filters base64-encoded and fullwidth credentials in evidence and the ledger"; "filters credentials echoed in source and query diagnostics"; "keeps redacted filenames and IDs distinct for lookup and staleness"; "applies configured patterns to older evidence and new references to its blobs".
- `packages/core/src/blobs.test.ts`: "detects a corrupted blob on read"; "replaces a corrupted blob when the same bytes are archived again".
- `packages/core/src/verification-ledger.test.ts`, "secret filtering": "redacts what it stores, in the database and on the way out"; "hashes the filtered diff, so the hash matches what was stored"; "finds a task whose id needed redacting". `packages/cli/src/cli.test.ts`, "agenthead ledger": "redacts secrets before storing". `packages/mcp/src/server.test.ts`, "verification ledger": "redacts secrets before storing them". `packages/core/src/project-memory.test.ts`: "refuses credentials in every text field without storing or echoing them" (every file under `.agenthead`, WAL included); "refuses model reasoning %j"; "keeps rationale and settings %j" (the allowed forms); "keeps credentials out of the errors for bad field names and links"; "redacts rows written under a weaker policy when read under a stricter one"; "links evidence by the id the store reports, never by a raw secret"; "stores the evidence's own id once, whichever form the caller gives". `packages/cli/src/cli.test.ts`: "refuses credentials and model reasoning without echoing or storing them". `packages/mcp/src/server.test.ts`: "refuses credentials, model reasoning and unknown fields without storing or echoing them".

**Limits.**

- Project memory detects model reasoning by its tags (including tags with spaces inside and HTML-escaped tags), API blocks and fields (in double or single quotes), and transcript labels. It is an accident guard, not a defence: reasoning written as plain prose, under another tag name, in JSON with backslash-escaped quotes or in other encodings is stored. It also refuses honest text that quotes these forms, such as a line starting `Thinking:` or a note that mentions `<reasoning>` (listed in `packages/core/README.md`, "Field policy").
- Detection is pattern and entropy based; a secret in an unrecognised format and low entropy is not redacted. An unquoted, all-letter value after a key (`password: hunter`) is treated as code and kept; the same value with a digit, or in quotes, is redacted.
- Decoding is one level: escapes, then compatibility forms, then base64, and base64 found in decoded base64 is not decoded again. Hex-encoded secrets, double-encoded text such as `%2541`, and UTF-16 without a byte order mark and without mostly-ASCII content are not matched. A UTF-32 mark is not treated as UTF-16.
- Base64 is decoded from the first character of a run of base64 characters. A run glued to a preceding word or path (`/v1/QUtJ...`, `key_QUtJ...`) decodes out of alignment and is missed unless the prefix happens to be a multiple of four characters. Runs shorter than 16 or longer than 65,536 characters, line-wrapped base64 whose secret spans lines, and base64 of non-UTF-8 text are not decoded; the entropy fallback still judges the encoded run. A match redacts the whole run, including the parts that were not secret.
- Only characters whose NFKC form is ASCII are mapped. Lookalikes from other scripts (Cyrillic `А`, Greek `Ο`), zero-width and other invisible characters inside a key, and non-ASCII text inside binary output (read as Latin-1) are not normalised.
- The entropy fallback skips Subresource Integrity values, `sha*-` and `sha*=` digests, and `data:` payloads, so a high-entropy secret placed in one of those positions is not redacted by it. Specific detectors still apply.
- A custom pattern runs as the project wrote it; the timing guarantees in threat 9 cover the built-in detectors only.
- Rows, index terms and blobs written before a pattern was added can still hold the original value on disk (see `packages/core/README.md`).
- `readRaw` returns filtered bytes. For a blob written before the filter or under a weaker policy, the returned bytes are the redacted form and their SHA-256 may not equal the requested digest. Integrity is still checked first: the stored bytes are hashed against their name, and a mismatch raises `BlobCorruptedError`.
- With the Claude Code hooks installed ([Claude Code](integrations/claude-code.md)), the output of every Bash command Claude runs is stored with only the secret filter in front of it. The path exclusions that refuse `agenthead ingest .env` do not apply to the output of `cat .env`.

### 3. Unauthorised file access

**What could go wrong.** An agent names a path, directly or through `..`, an absolute path or a symlink, that makes AgentHead read, hash or record a file outside the project or a credential file inside it. Or a hash or storage path steers AgentHead's own reads and writes out of `.agenthead`.

**Defence today.**

- `WorkspaceBoundary.resolveSource` (`packages/core/src/workspace-boundary.ts`) resolves each path segment by segment against the canonical project root, follows symlinks itself, and throws `OutsideProjectError` for traversal, outside targets, dangling links to an outside destination and the project root itself. It throws `ExcludedPathError` for credential files (`defaultExclusions`: `.env*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, SSH keys (`id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`), `.npmrc`, `.netrc`, `_netrc`, `.git-credentials`, `.pgpass` and `pgpass.conf`, `.kube/config*`, `.docker/config.json`, `*.tfstate` and its backups, `.aws/config`, `.aws/credentials`, `.aws/sso*` and `.aws/cli*`, `config/secrets.yml` and `.yaml`, credentials and service-account JSON) and for project-specific `excludedPaths`. Exclusions are checked on the requested name, every intermediate link and the resolved target.
- It refuses ambiguous paths where `..` follows a symlink, and pins the canonical root when opened.
- `EvidenceStore.put` and `markStale` both go through the boundary (`readSource`), before anything is archived.
- `WorkspaceBoundary.resolveStorage` refuses symlinks anywhere below the root for the database, its journal files and the blob archive, throwing `StorageSymlinkError`.
- `readBlob` accepts only a 64-character lowercase hex digest, so a hash cannot carry a path.
- `LspBridge` (`packages/graph/src/lsp-bridge.ts`) resolves a queried position through the code graph's boundary and sends a language server only text read with `readSource`. It keeps a location the server returns only if it is a `file:` URI whose path passes `resolveSource`, so locations outside the project, in excluded files or in `.agenthead` are dropped.

**Tests.**

- `packages/core/src/workspace-boundary.test.ts`: "excludes %s even before the file exists" (covers each default exclusion above); "still allows %s" (near-misses such as `kube/config`, `.docker/Dockerfile`, `terraform.tfvars`, `aws/config` and `config/secrets-policy.md` stay readable); "checks excluded aliases, intermediate links and their canonical targets"; "applies extra relative-path exclusions to both requested and resolved names"; "refuses traversal, outside links and dangling links to an outside destination"; "refuses paths where .. after a symlink would identify a different source"; "pins the canonical project when opened through a symlink"; "names the root in its stored case when given another case" (case-insensitive filesystems only); "allows missing storage paths and refuses redirected directories and leaves".
- `packages/core/src/evidence-store.test.ts`, "file sources outside the project": "rejects %s"; "accepts paths and symlinks that stay inside the project".
- `packages/core/src/evidence-security.test.ts`: "rejects excluded file sources and their aliases before archiving"; "enforces the same workspace boundary when checking staleness after a file is replaced"; "refuses an archive directory redirected outside the project".
- `packages/core/src/blobs.test.ts`: "rejects malformed digests and reports a missing blob".
- `packages/graph/src/lsp-bridge.test.ts`: "drops results outside the project, in excluded files or malformed"; "refuses positions outside the project, invalid options and use after close".

**Limits.** The checks assume other processes do not swap directory entries between validation and I/O (`packages/core/README.md`). A hard link cannot be detected: a file inside the project that is a hard link to a file outside it, or to an excluded file under another name, looks like any regular file, so neither the exclusions nor the project boundary apply to it (`packages/core/README.md`; no test). Do not index directories that other users or untrusted tools can write hard links into. AgentHead reads a file only to hash it for staleness; evidence content comes from the caller. The boundary governs which file a record may name and be checked against. A language server reads the project itself: the boundary limits what AgentHead reads and returns, not what the server reads (threat 4).

### 4. Malicious plugins or backends

**What could go wrong.** A third-party plugin or storage backend runs with AgentHead's access, reads or exfiltrates evidence, or writes unfiltered data.

**Defence today.** There is no plugin interface. Filtering and boundary checks live inside `EvidenceStore`, not in its callers, so any code that writes through the store gets the same treatment as the callers above.

The one external backend is a language server started by the optional LSP bridge (`LspBridge` in `packages/graph/src/lsp-bridge.ts`, `LspClient` in `packages/graph/src/lsp-client.ts`). Nothing starts unless a caller creates a bridge and queries a TypeScript, JavaScript or Python file. The CLI's `definitions` and `references` commands and the MCP tools of the same names do so only when their environment sets `AGENTHEAD_LSP=on` (`lspOptionsFromEnv`); unset, empty or `off`, they configure both servers off and answer from the graph with reason `disabled`, and any other value stops the command or the server from starting. The server is the configured absolute path or a bare name found on `PATH`; the lookup skips relative entries, and directories and executables that resolve inside the project, so the executable is never one the project provides, and the server's environment has no relative `PATH` entries, which would resolve in its working directory, the project root. Its temporary directory (`TMPDIR`, `TMP`, `TEMP`) is one the bridge creates with `mkdtemp`, private to the user, and removes on `close()`. Its answers are untrusted: a malformed frame or body, a header over 8 KiB or a body over 32 MiB stops it, ranges are validated, and paths are checked as in threat 3. A server that misses its start-up deadline, leaves a cancelled request unanswered for a further deadline (a query that only misses its deadline is cancelled and answered from the graph), exits or closes a stream is stopped with its whole process group, and the bridge does not restart it.

**Tests.** The input-side guarantees are covered by the credential-leakage and file-access tests above. `packages/graph/src/lsp-bridge.test.ts`: "looks servers up on PATH but never runs one from the project"; "falls back when the server does not start in time and stops its process group"; "stops a server that leaves a cancelled request unanswered, with its process group"; "falls back when the server fails (%s) and does not restart it". "reads AGENTHEAD_LSP: servers only when it is on". `packages/cli/src/cli.test.ts`: "asks a language server on PATH only with AGENTHEAD_LSP=on"; "indexes and answers definitions as a child process". `packages/mcp/src/server.test.ts`: "answers from the code graph, updated on each call, by default"; "asks a language server on PATH with AGENTHEAD_LSP=on, keeps it and tells it what changed"; "exits when AGENTHEAD_LSP is neither on nor off".

**Limits.** A language server runs with the user's permissions and environment and is not sandboxed. It can read any file the user can, and it may run code from the project: typescript-language-server prefers the project's own `node_modules/typescript`, whose tsserver loads the plugins `tsconfig.json` names from there; pyright runs `python3` or `python` from `PATH`, and a server script starting `#!/usr/bin/env node` runs the first `node` on `PATH`, either of which can be the project's when `PATH` has an absolute entry inside the project, such as an activated virtual environment. Use the bridge only on trusted projects (`packages/graph/README.md`, "Language servers"), and set `AGENTHEAD_LSP=on` for the CLI or the MCP server only there. The opt-in matters most for the MCP server: its `definitions` and `references` tools carry the MCP `readOnlyHint`, which says they change nothing in the project, not that they run no code, and a client may approve read-only tools without asking.

**Planned.** Plugins and backends declare the capabilities they need, run without network or filesystem access beyond them, and cannot bypass the secret filter or the boundary.

### 5. Dangerous commands

**What could go wrong.** AgentHead or an agent acting through it runs a destructive or exfiltrating command, for example one taken from stored content.

**Defence today.** AgentHead does not run commands taken from stored content. The `command` evidence source (`EvidenceSource` in `packages/core/src/evidence-store.ts`) and the `command` of a ledger check are strings that are filtered and stored, never run. `packages/core`, `packages/cli` and `packages/mcp` do not import `node:child_process`. In `packages/graph` only the LSP client does (`packages/graph/src/lsp-client.ts`, reachable only through the `@agenthead/graph/lsp` entry point, which the CLI and the MCP server import for definitions and references): it starts a language server (threat 4) with fixed arguments (`--stdio` by default) and without a shell. This was checked by search, and no test enforces it. The benchmark harness (`packages/bench/src/tasks.ts`) spawns the check commands of its own bundled tasks; it is not part of the evidence path.

**Tests.** The command string is filtered when stored: `packages/core/src/evidence-security.test.ts`, "filters each credential before publishing records, search terms and archive bytes". The language server lookup and lifecycle are tested under threat 4. Nothing tests that other commands are never executed.

**Planned.** A test that fails if any other module imports `node:child_process`; and, before any general command runner is added, an allow-list with explicit confirmation for anything outside it.

### 6. Stale knowledge

**What could go wrong.** Evidence about a file outlives the file's contents, and the agent acts on code that has changed or no longer exists.

**Defence today.** `EvidenceStore.put` records the SHA-256 of the whole source file (`source_hash`) and a hashed `source_path` key. `EvidenceStore.markStale` re-hashes the file, including a deleted one, and flags records whose hash differs. Staleness is one-way and evidence is immutable, so reverting a file does not revive a record. Every returned record carries its `stale` flag, and search includes stale evidence rather than hiding it. `markStale` uses the same boundary as `put`.

**Tests.** `packages/core/src/evidence-store.test.ts`: "marks older file snapshots stale once and preserves their evidence and search results"; "keeps a record stale even if its source file returns to the old content". `packages/core/src/evidence-security.test.ts`: "keeps redacted filenames and IDs distinct for lookup and staleness"; "enforces the same workspace boundary when checking staleness after a file is replaced".

**Limits.** Staleness is set only when `markStale` is called; nothing watches the filesystem. Only `file` sources are tracked; `command` and `url` evidence is never marked stale.

### 7. Cross-project leakage

**What could go wrong.** Evidence from one project is returned in another, or a project's files are read through it.

**Defence today.** Each `EvidenceStore` opens one project root and keeps its own `.agenthead/agenthead.db` and blob archive inside it (`EvidenceStore` constructor). Nothing is shared between stores, there is no global index, and `WorkspaceBoundary` refuses any file source outside that root, including by symlink and sibling directories with a common name prefix. Project memory lives in the same database: decision and task ids count per project, links must name evidence in the same store, a root opened through a symlink uses the real project's database, and a `.agenthead` that links elsewhere is refused (`StorageSymlinkError`).

The MCP entrypoint and Claude Code hooks share core's `resolveProjectRoot`. For MCP's argument or `AGENTHEAD_PROJECT`, exactly `.` or `./` searches ancestors for the nearest `.agenthead` entry. All other relative and absolute roots stay pinned, including an absolute path equal to the working directory (as `agenthead setup codex` and `generic` write); a missing store never redirects them to a parent. Relative spellings such as `./.` and `../app` stay pinned even when they resolve to cwd. Hooks always search from `CLAUDE_PROJECT_DIR`, or their working directory if it is unset or empty; the variable is a starting directory, including when Claude Code starts in a monorepo subdirectory. Every search stops after checking the first directory containing a `.git` entry, including a worktree's `.git` file. Malformed or linked `.agenthead` entries are validated by the store rather than bypassed. If discovery finds no store, it keeps the starting directory; MCP creates a store there, while hooks require an existing initialized store. MCP requires an argument or `AGENTHEAD_PROJECT` even though core's resolver also supports an omitted root for hooks.

**Tests.** `packages/core/src/evidence-store.test.ts`: "persists complete evidence across reopens and keeps projects independent". `packages/core/src/workspace-boundary.test.ts`: "refuses traversal, outside links and dangling links to an outside destination" (includes the sibling `root-backup`); "pins the canonical project when opened through a symlink". `packages/core/src/project-memory.test.ts`: "keeps %s project's decisions and tasks apart" (sibling and nested); "uses the real project's memory through a symlinked root"; "refuses a store directory that links to another project's". `packages/cli/src/cli.test.ts`: "keeps each project's memory to itself, including through a symlinked root"; "refuses a .agenthead directory that links to another project's store". `packages/mcp/src/server.test.ts`: "keeps each project's memory to itself, including through a symlinked root"; "refuses to serve a project whose store links to another project's".

Root-discovery regressions: `packages/core/src/project-root.test.ts` covers implicit cwd, `.`, `./`, pinned absolute (including absolute equal to cwd) and relative roots, and broken `.git` and `.agenthead` entries. `packages/mcp/src/server.test.ts`, "agenthead-mcp startup", and `packages/cli/src/hook-command.test.ts` cover explicit MCP roots under parent stores, nested Git directories and worktree files, and discovery of a monorepo's repo-root store with `CLAUDE_PROJECT_DIR` set for hooks. The MCP tests also reject file sources outside the explicit root and check that parent evidence stays separate.

**Limits.** A project nested inside another is inside the outer project's boundary. Opening a store on a parent directory exposes its subdirectories as file sources. Without a `.git` boundary or an explicit root, ancestor discovery can select an enclosing project's store.

### 8. Data collection

**What could go wrong.** AgentHead sends usage data, evidence or source to a remote service.

**Defence today.** The code has no telemetry and no network code. `packages/core` depends only on `better-sqlite3`, and no package imports `node:http`, `node:https`, `node:net`, `node:dns`, `node:tls` or `node:dgram`, or calls `fetch`; this was checked by search (`packages/graph/src/lsp-client.ts` imports only the `Socket` type from `node:net`, for its stdio pipes, and the import compiles away). All state is written under the project's `.agenthead` directory, apart from project-local integration configuration and guidance. `agenthead setup claude-code` writes `.mcp.json`, `.claude/settings.json` and `.claude/skills/agenthead/SKILL.md`; `agenthead setup codex` writes `.codex/config.toml` and `AGENTS.md`; `agenthead setup cursor` writes `.cursor/mcp.json` and `.cursor/rules/agenthead.mdc`. Each setup can also write `.bak` backups. See [Claude Code](integrations/claude-code.md), [Codex](integrations/codex.md) and [Cursor](integrations/cursor.md). No test enforces this. The LSP bridge talks to a language server over stdio pipes and asks typescript-language-server to turn off automatic type acquisition, which would download `@types` packages ("answers definitions and references from the language server" in `packages/graph/src/lsp-bridge.test.ts` checks the option is sent). Whether a server uses the network otherwise is up to that server.

**Tests.** None.

**Planned.** A test that fails if any package source imports a network module or calls `fetch`, and a check on the dependency list. Any future network feature stays off unless the user enables it.

### 9. Regex denial of service on stored input

**What could go wrong.** Evidence, tool output or a file name is crafted so that a detector in the secret filter takes more than linear time, for example input that repeats a prefix such as `eyJ`, `Password=` or `host=a password=`. The filter runs synchronously on every `put`, `archiveRaw`, `readRaw`, `get`, `search` result and error message, so one such record could stall the process each time it is written or read.

**Defence today.** The built-in detectors in `packages/core/src/secret-filter.ts` are written so that a failed match start does not rescan the rest of the input:

- Value lengths in the ADO/ODBC and libpq expressions are bounded (`valueMax`, 256). A value that fills the bound is extended to its real end once per match in code (`extendValue`), never by an unbounded loop in the expression. `extendValue` caches the position of the last closing quote or brace, so an unterminated quote does not scan to the end of the input once per match, and overlapping matches are extended only once.
- The JWT, `sk-` and `sk-ant-` expressions are anchored with a lookbehind, so a run of `eyJ` or a kebab-case name cannot start a new scan at every occurrence.
- The key-value expression (`assignment`) is built from loops delimited by whitespace or a quote, and its key list is closed.
- The entropy fallback and the `data:` exemption walk the matches in one pass (a moving index over the data URIs).
- The decoded view for escapes is built in one pass and maps spans back by offset. The compatibility view is built in two passes, one table lookup per non-ASCII character; the table of ASCII forms is computed once per process from every code point, and no form is longer than four characters, so the view is at most four times its input.
- Base64 runs are found with an expression anchored by a lookbehind, so a run is tried once from its start. Each run is decoded once, runs over 65,536 characters are skipped, and decoded text is scanned for everything but base64 and the entropy fallback, so the decoded text adds at most three quarters of the view it came from.
- Matches are walked with `exec` on the filter's own expressions (`matches`) instead of `matchAll`, which copies the expression on every call; this keeps the cost of many short decoded runs in proportion to their length.

**Tests.** `packages/core/src/secret-filter.test.ts`, "adversarial input":

- "redacts 1 MB of %j within the load-tolerant deadline": 66 prefixes (one test each) covering the JWT, connection-string (ADO, ODBC, libpq, including values past the bound and unterminated quotes or braces), PEM, URL, cloud and provider key, `sk-` prefix, escape, `token=`, `Authorization`, `*_key`, `data:` and `sha512-` patterns. Each prefix is repeated to 1 MB bare, space-separated and newline-separated, and the test fails if `redact` takes 5000 ms or more.
- "still redacts anchored tokens that follow a long run": the anchoring does not stop real tokens after a long run of `eyJ` or repeated `;Password=` from being redacted.
- "redacts 1 MB of %s within the load-tolerant deadline" (the decoded views): base64 of the JWT, password, libpq, PEM and AWS prefixes as 76-character lines, short runs that decode to text, runs that decode to keys, runs of 15 characters, runs at and just past the 65,536-character bound, runs split by escapes, fullwidth forms of six prefixes, four-character expansions (`Ⅷ`), ligatures, a character NFKC expands to 18 non-ASCII characters, no-break spaces, escaped fullwidth letters, astral letters, lone surrogates and 1,000 distinct astral characters.
- Project memory checks text only after its length limit (20,000 characters) and then runs the secret filter and its reasoning patterns: `packages/core/src/project-memory.test.ts`, "checks adversarial text at the length limit in under a second %#".

**Limits.**

- The tests cover inputs of 1 MB against a wall-clock threshold. They are not a proof of linear time, and there is no maximum input size.
- Patterns supplied through `secretFilter.patterns` are the project's own and are not checked.
- Filtering repeats on every read, and each decoded view is scanned again: text with escapes, compatibility characters or decodable base64 runs is scanned up to three times plus its decoded runs, so cost scales with the size of what is stored. The first text with a compatibility character also pays for building the table of ASCII forms (tens of milliseconds, once per process).
- SQLite's FTS5 query cost on very large indexes is not covered.

## Summary

| Threat                        | Defence in code                      | Test coverage |
| ----------------------------- | ------------------------------------ | ------------- |
| Prompt injection              | Partial (MCP envelope; CLI unmarked) | MCP only      |
| Credential leakage            | Yes                                  | Yes           |
| Unauthorised file access      | Yes                                  | Yes           |
| Malicious plugins or backends | Partial (language servers)           | Partial       |
| Dangerous commands            | Opt-in language servers only         | Partial       |
| Stale knowledge               | Yes                                  | Yes           |
| Cross-project leakage         | Yes                                  | Yes           |
| Data collection               | None to defend (no network code)     | Planned       |
| Regex denial of service       | Yes (built-in detectors)             | Yes           |

## Defensive security module boundaries

The [defensive security module](security-module.md) validates
`.agenthead/security/scope.json`, with legacy scope compatibility. No file means
project-root static reads only, no network targets and no samples. Expiry blocks
work; exclusions and the core workspace boundary remain authoritative. Escaping
symlinks, paths outside the project and `..` paths in scope entries raise errors;
unsafe scanner result locations are dropped. Non-loopback network targets are hard-coded
refusals even when listed. Phase 1 exposes no dynamic, sample or PoC execution.

Scanners run on host copies of permitted regular files, without a shell,
credentials, Git metadata, node_modules or discovered scanner configuration.
Each shipped adapter constructs fixed argv; callers cannot add arguments.
Semgrep uses local rules, SARIF and metrics off; Gitleaks redacts; OSV is always
offline. Online OSV, Semgrep registry rulesets and all remote configs are refused
outright in phase 1, through both CLI and MCP. Approval cannot enable them. Timeouts and output
caps terminate the process group. Reports are filtered and archived before
finding parsing, including unsuccessful reports. Gitleaks-detected secret values
also filter diagnostics; malformed secret reports withhold diagnostics.

This is input isolation, not a kernel sandbox or firewall. Installed binaries,
agent adapters, override modules and project tests run as trusted local code.
Agent service connections remain the agent's responsibility. Concurrent
directory swaps, hard links and a hostile direct store writer remain outside
core's boundary assumptions.

Security audit and finding records are append-only SQLite tables, with triggers
rejecting UPDATE, DELETE and replacement. Existing append-boundary storage audits
cover their rows and schema. Audit events also appear in the verification
ledger. Approval IDs bind exact argv or patch/input digests plus exact scope and
tool-config bytes, expire after 15 minutes and are consumed once. The CLI's
`agenthead security approve <id>` requires interactive TTYs on both stdin and
stdout and opens `/dev/tty` directly to show the operation, scope hash and argv
or patch summary. It prints a random 6-character `crypto.randomInt` confirmation
code only to `/dev/tty` and reads the reply there. The CLI writes authorisation
only on an exact match within 60 seconds, after rechecking request validity;
wrong input, EOF, terminal errors and timeout fail closed. The code never goes
to the audit, stdout, stderr or a file. `security deny` uses the same terminal
requirements and confirmation. Consumption requires its matching `approval_authorised`
audit event after the request; submitting a printed ID alone is refused.
Requests fail closed with exit 3 and direct the user to authorise in their own
terminal. Remediation execution and stored-patch application each require this
flow, including resumed fixes. IDs do not establish cryptographic human identity.

**Database write access equals approval authority.** Anyone who can write
`.agenthead/agenthead.db` can INSERT forged approval audit rows; triggers prevent
UPDATE and DELETE of existing rows, not forged inserts. Agents must not be given
direct write access to `.agenthead`. During `agenthead run`, the conductor's
storage audit detects protected file writes, schema changes and changes to
existing database rows. Its append boundary permits new rows and cannot
authenticate forged inserts. Restricting storage access remains necessary.

An agent running as the same OS user can drive a pseudo-terminal, read the
confirmation code and type it back. Interactive confirmation is friction
against accidental or naive self-approval, not authentication. Real separation
requires a different OS user with restricted storage access or an out-of-band
approval channel. A TTY does not establish human identity.

Finding state is computed from immutable observations, later applied changes,
covering scans and accepted non-stale memory decisions. Fingerprints exclude
line numbers. Findings, scanner messages and report contents remain untrusted
input and do not prove exploitability; MCP uses its existing envelopes.

Security remediation preserves the conductor's independent review in a temporary
copy. AgentHead requires SHIP, the original scanner fingerprint absent, no new
findings of equal or higher severity in touched files, executed passing tests
and verified ledger checks. Reported passes alone cannot override host failures.
The exact immutable patch needs a separate approval before application; changed
inputs or scope block it. No automatic project merge or commit occurs. Binary
and secret-filter-altered replacements are refused. Checks run on the candidate,
not the main tree. No fix or approval-grant MCP tool exists.
