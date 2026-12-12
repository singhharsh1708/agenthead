# Task routing

`classifyTask(text, signals?)` returns `{ class, confidence, reasons }` using
deterministic rules. Classes are `question`, `bug_fix`, `feature`, `architecture`,
`security_review`, `learning` and `refactor`. Confidence is a heuristic between
0 and 1, rather than a calibrated probability.

Security review requests, vulnerability terms (such as SQL injection or credential
leaks), and nonblank entries in `securityTerms` take precedence over other intent.
`failingTests: true` then takes precedence over textual rules. Otherwise explicit
opening instructions outweigh incidental keywords; equal scores favor `bug_fix`,
`refactor`, `architecture`, `feature`, `learning`, then `question`. `filesNamed`
provides a weak implementation signal when no stronger rules match; naming a test
file does not imply it is failing. Unmatched text defaults to a question with low
confidence. Signal arrays ignore blank entries. Inputs are never mutated.

`policyFor(class, overrides?)` returns a fresh policy with `retention` (a fraction
from 0 to 1 per store evidence kind), `verification` (`none`, `light` or `strict`),
and `outputStyle` (`concise` or `detailed`). It describes how much evidence to keep
and verification to request; the router itself does not execute verification or
discard evidence.

| Class             | Verification | Output   |
| ----------------- | ------------ | -------- |
| `question`        | none         | concise  |
| `bug_fix`         | strict       | concise  |
| `feature`         | light        | concise  |
| `architecture`    | light        | detailed |
| `security_review` | strict       | detailed |
| `learning`        | none         | detailed |
| `refactor`        | strict       | concise  |

Configuration is an object keyed by class. Overrides merge per field and per
evidence kind, preserving unspecified defaults:

```ts
import { classifyTask, policyFor, type PolicyOverrides } from "@agenthead/core";

const config: PolicyOverrides = {
  feature: {
    retention: { source: 1, tool_output: 0.75 },
    verification: "strict",
    outputStyle: "detailed",
  },
};
const task = classifyTask("Implement CSV export", {
  failingTests: false,
  filesNamed: ["src/export.ts"],
  securityTerms: [],
});
const policy = policyFor(task.class, config);
```

Every policy covers exactly `source`, `tool_output`, `test_result`, `doc`,
`decision`, `error` and `inference`, matching `EvidenceKind`. Bug fixes and
refactors retain all test results; architecture favors decisions and documentation;
learning favors documentation. A security review retains all seven kinds in full,
uses strict verification and detailed output. Overrides that weaken these security
guarantees are rejected.

The entire override object is validated on each call, including classes other
than the one requested. Unknown classes, fields or evidence kinds, non-object
sections, invalid enum values and retention levels outside the finite range
`[0, 1]` throw `TypeError` with the configuration path. Explicit `null` or
`undefined` settings are invalid; omit a field to keep its default.

# Evidence storage

`EvidenceStore` filters text and source metadata before writing evidence to
SQLite. Full-text search indexes the filtered text. The archive filters tool
output before writing even a temporary file, because an original blob would
let `readRaw` recover credentials removed from a search result. Both
`archiveRaw` and `put({ raw, ... })` use the SHA-256 digest of the filtered
bytes. Blobs with identical filtered output share a digest.

The filter scans UTF-8 text, UTF-16 text (with a byte order mark, or detected
from ASCII-heavy content), and ASCII credentials embedded in binary output.
UTF-16 is decoded, filtered and re-encoded in the same byte order. Detectors
also run on decoded views of the text and redact the original characters a
match came from:

- JSON, string-literal and URL escapes (`\/`, `\"`, `\uXXXX`, `\xXX`, `%XX`).
- Unicode compatibility forms: each character whose NFKC form is ASCII is read
  as that ASCII, so fullwidth `ＡＫＩＡ...`, mathematical `𝐀`, ligatures such as
  `ﬁ`, superscripts, circled and Roman numerals, and wide or no-break spaces
  match like their plain forms. About 1,400 code points qualify; characters
  that NFKC maps to other non-ASCII text are left as they are.
- Base64 and base64url: a run of 16 to 65,536 base64 characters (with padding)
  that decodes to valid UTF-8 text without control characters is scanned as
  text, including its escape and compatibility views. If any detector other
  than the entropy fallback matches, the whole run is replaced with that
  detector's marker, so `QUtJQUZBS0VGQUtF...` becomes
  `[REDACTED:aws-access-key]` and a kubeconfig `client-key-data` value becomes
  `[REDACTED:pem-private-key]`. Decoded text is not decoded again, and a run
  is decoded from its first character.

Bytes outside matched spans are preserved. Only valid UTF-8 without NUL bytes
is eligible for full-text indexing. The file-source fingerprint used by
`markStale` still covers the entire source file so a change in a redacted
value also marks the evidence stale.

Binary evidence is archived but is not searchable, so it never appears in
search-based context packs. In the CLI, keep the handle returned by
`agenthead ingest file.bin --kind tool_output` and use `agenthead recover <handle>`
to retrieve its bytes. Explicit binary candidates are rejected by `buildPack`.
CLI `stats` uses core's `recoveryStats()` for its recovery count, including
failed attempts and calls from other clients; pack and token-savings totals
come from the CLI ledger.

The defaults cover cloud and service credentials, JWTs, PEM private keys,
password-bearing connection strings, `Authorization: Bearer|Basic` values,
assignments to `password`, `passwd`, `secret`, `token`, `api_key` and `*_key`
names (env, JSON and YAML form; only the value is replaced, type
`credential`), and high-entropy tokens. Matches receive typed markers such as
`[REDACTED:aws-access-key]`. To extend the policy for a
project, pass options when opening its store.

```ts
const store = new EvidenceStore(project, {
  secretFilter: {
    patterns: [{ type: "internal-token", pattern: /internal_token_[\w-]+/ }],
    minEntropyLength: 32,
    entropyThreshold: 4.5,
  },
  excludedPaths: [/^config\/private\//],
});
```

Custom expressions add to the built-in detectors and also run on the decoded
views. `disabledTypes` disables individual built-ins by their placeholder
labels, in the text and in decoded base64 alike. Entropy is measured in bits
per character, with exemptions for hex digests, UUIDs, SRI and `sha*-`/`sha*=`
base64 digests, and `data:` URI payloads. The entropy fallback judges a base64
run as it is written and never runs on decoded base64, so those exemptions
hold: an inline source map or a `data:` image stays readable, while a
`data:text/plain;base64,...` payload that decodes to a key is redacted. Assignments are skipped when the
value is empty, a placeholder (`changeme`, `<...>`, `${...}`, `xxx`, `***`), or
unquoted code such as `password = getConfig()` or `token: string`. Connection-string passwords (ADO/ODBC `Password`/`Pwd`, libpq `password`) are
redacted in full at any length: the expressions match the first 256
characters and the filter then extends the match to the real end of the value
(the next `;`, or the closing quote or brace, or for libpq the next unescaped
space). A value that long may take the rest of its line with it. `PWD` and
`OLDPWD` paths and unquoted signatures like `def f(passwd=None):` are not
treated as credentials.

File sources and staleness checks resolve symlinks within the configured
project root. The root itself is resolved by the operating system, which also
gives each name its stored letter case: on a case-insensitive filesystem a root
given as `~/Repo` for `~/repo` is still `~/repo`, the spelling other tools
report. Exclusions apply to both the supplied name and the resolved
path. Defaults include `.env*`, private-key files, `.npmrc`, `.netrc`, credentials
files, `.pgpass`, `.kube/config`, `.docker/config.json`, `*.tfstate` and its
backups, `.aws/` configuration and caches, and `config/secrets.yml`. Additional exclusions match slash-separated relative paths.
SQLite and blob storage paths refuse symlinks below the project root. These
path checks assume other processes leave directory entries in place between
validation and I/O. Path checks also cannot detect a hard link: a file inside
the project that is a hard link to a file outside it (or to an excluded file
under another name) looks like any other regular file, so exclusions and the
project boundary do not apply to it. Do not index directories that other users
or untrusted tools can write hard links into.

Opening a store with stricter rules applies those rules to API reads and new
writes. New references to older blobs use the filtered digest. Historical
SQLite rows, index terms, and blobs written under an earlier policy can still
contain the original values on disk.

`readRaw(hash)` always returns filtered bytes. For a blob written before the
filter (or under a weaker policy), the returned bytes are the redacted form and
their SHA-256 may not equal the requested digest. Integrity is still verified:
the stored bytes are hashed against the name they were read from before they are
filtered, and a mismatch raises `BlobCorruptedError`.

## Compressing evidence

`CompressorRegistry` creates views of stored UTF-8 text without NUL bytes.
It recognizes test reports, unified diffs, logs and stack traces. Other text
uses duplicate line and block folding. A view that cannot be shortened keeps
the original text and reports zero saved tokens.

```ts
const registry = new CompressorRegistry(store);
const { view, handle, savedTokens } = registry.compress(record);
const originalBytes = store.recover(handle);
```

Each entry in `registry.compressors` also exposes `name`, `applies(record)`
and `compress(record)`. The default token counter uses separately calibrated
code/prose rates from UTF-8 bytes, rounding up. See [packing](../../docs/packing.md)
for the corpus and measurements. Pass a `TokenCounter` as the registry's second
constructor argument to supply an exact tokenizer or another estimate.

A handle identifies the archived SHA-256 digest and a half-open byte range.
Compression snapshots inline text on demand and leaves the evidence row and
search index intact. Handles work after reopening the project. Recovery checks
blob integrity and the current secret policy before applying the offsets. If
a stricter policy changes the snapshot, compress the record again to get a
handle for the newly filtered bytes.

`recover(handle, { taskId?, compressor? })` returns a `Buffer` containing the
exact archived bytes in that range, including binary data and original line
endings. Supply the compressor's `name` when known; labels are supplied by the
caller because identical snapshots share a handle. For example:

```ts
const compressor = registry.compressors.find((entry) => entry.applies(record))!;
const result = compressor.compress(record);
const bytes = store.recover(result.handle, {
  taskId: "review-42",
  compressor: compressor.name,
});
store.recoveryStats();
// {
//   byCompressor: [{ compressor: "logs", count: 1 }],
//   byTask: [{ taskId: "review-42", count: 1 }]
// }
```

Every call appends to SQLite's `recovery_log` table before attempting recovery,
including invalid handles and failed reads. Rows contain `handle`, nullable
`compressor` and `task_id`, and an ISO 8601 UTC `timestamp`. Log labels and invalid
handles pass through the store's secret filter. `recoveryStats()` counts calls
per compressor and per task across store reopens. Missing labels form a `null`
group; an unused store returns two empty arrays. Groups are sorted by label,
with `null` first. Reading stats applies the current secret policy to labels
and combines groups that redact to the same label.

Recovery throws `RecoveryNotFoundError` if the archived original is missing,
or `RecoveryStaleError` if its digest no longer matches (`reason: "integrity"`)
or the current secret policy changes its readable bytes (`reason: "secret-policy"`).
Both errors expose `handle`; archive failures retain the underlying blob error
as `cause`. Malformed handles still raise `TypeError`, and invalid byte ranges
raise `RangeError`.

## Building a context pack

`buildPack` selects evidence for a task within a token budget. It reuses
`CompressorRegistry` and its approximate token counter; pass a `TokenCounter`
to use a model tokenizer instead.

```ts
import { buildPack } from "@agenthead/core";

const pack = buildPack({
  task: "Fix cache expiry in src/cache.ts",
  candidates: store.search("cache"),
  budget: 4_000,
  store,
});

for (const item of pack.items) {
  if (item.mode !== "omitted") console.log(item.text);
}
for (const item of pack.omitted) {
  const originalBytes = store.recover(item.handle);
}
```

The result contains `items`, `usedTokens`, `omitted`, `noop`, `budget`,
`candidateTokens` (the text tokens of all candidates) and `pinnedOverflow`.
Unless the pack is a noop, every candidate appears once in `items`, as `full`, `view`
or `omitted`. Full items carry their original text; views carry compressor
text and a recovery handle. Omitted items have a handle and zero text tokens,
and also appear in the `omitted` inventory. This overlap is intentional, including
MCP packs built from search matches: `items` preserves pack order and `omitted`
provides a recovery inventory. Iterate either array for omissions; concatenating
them would count the same record twice. `usedTokens` is the sum of item
text tokens; the task, IDs, handles and other metadata are outside this budget.
Callers must reserve space for that metadata when choosing a model budget.

Errors, failing test results, source files named in the task, and task-related
decisions stay full. Documents (`doc`) are not pinned, even when their text or
source mentions requirements, `must`, `shall` or acceptance criteria. They can be
compressed, excerpted or omitted to fit the text budget, with their full text
available through recovery handles. Task relevance uses lexical overlap or an explicit record
ID/file mention. Test failures are detected from a nonzero command exit code
or common failure markers; a report of zero failures alone does not pin a test.
For `security_review` tasks, every evidence kind has router retention 1 and
stays full, even when pack policy overrides lower its ranking weight.
If pinned text alone exceeds the budget, `pinnedOverflow` reports the excess
and unpinned items are omitted. This is the only budget overflow permitted.

Otherwise, task word matches in a file's path or basename rank first, ahead of
body-only matches. Matching splits camelCase and snake_case and stems common
English endings, so `limit`, `limits` and `limiter` match. Within equal path relevance, candidates are ranked by task
word overlap, recency relative to the newest candidate, exact-content duplication,
policy kind weights, and optional graph signals.
Invalid timestamps and stale records receive no recency boost. Ties use record
IDs, so packing does not depend on the wall clock or candidate order. Pinned
items form the first block. Remaining selected items alternate between the
start and end in descending importance, with omission placeholders in the
middle. Selection considers full text first, then a worthwhile view, then
omission, in priority order. After pins, up to two highest-ranked implementation
files with positive task relevance or a nonzero graph score get first choice of
space, ahead of documents and other evidence. These reservations cannot overflow
the budget. When one cannot fit, the builder can
send a cached Tree-sitter outline through the injected graph provider, with
signatures, structure and a recovery handle. See [packing](../../docs/packing.md)
for hash checks, fallback behavior and tokenizer calibration.

When the budget is tight, generic `README`, `package.json` and `__init__.py`
files are selected last unless the task names them, matches their body or path,
concerns their role (such as installation, dependencies or exports), or the
graph connects them to the task. They still use any remaining space, subject to
the same compression and budget rules as other evidence.

Pass `graphSignals?: GraphSignals` to add graph ranking without coupling core to
a graph package. The provider resolves task-named files and symbols with
`resolveTaskFiles(task)`, returns a shortest directed dependency distance with
`distance(fromFiles, toFile)` (`undefined` for unknown/unreachable files), and
returns change roots plus transitive dependents with `impacted(files)`.
Distances add `16 / (1 + distance)` to the score. Impacted files receive another
8 points for bug-fix, feature and refactor tasks. `changedFiles` supplies explicit
change roots for any task class; an empty array disables inferred change impact.
Explicit changes also join the distance anchors. The default change roots are
the task's resolved graph anchors. When no explicit path or qualified symbol
resolves, the two strongest lexical source matches also anchor traversal.
Missing or empty graph signals leave ranking
unchanged. Providers must return deterministic results and nonnegative integer
distances. Graph signals rank the supplied candidates; they do not ingest files.

`@agenthead/graph` implements this interface through `GraphStore.signals()`
and `loadGraphSignals(project)`. CLI and MCP pack commands automatically use the
last indexed `.agenthead/graph.db` when present. They do not create or refresh an index.

Leave `budget` out to let AgentHead size it and decide whether a pack is worth
sending at all. An agent loop re-sends a pack on every turn, so a pack that
holds little the agent would not read anyway costs more than it saves. The
adaptive budget is `adaptiveBudget(candidateTokens)`: one token in twenty of
the candidates' total, at least 1,000 and at most 4,000, so it grows slowly
with the evidence and never passes the earlier fixed default. The pack is a
noop (`noop: true`, with `noopReason`, empty `items` and `omitted`, and
`usedTokens` 0) when either:

- `small`: every candidate is a file, and together they hold fewer than
  `DEFAULT_NOOP_BELOW_TOKENS` (6,000) tokens, about what the agent would read
  anyway; or
- `named_files`: everything the pack would pin is a file the task names, so
  the task already points the agent at the evidence the pack would insist on.

The agent can open files itself, while command output, errors, failing test
output and other evidence that is not a file reach it only through a pack. So
any such candidate stops the size rule, and a pinned one, such as an error,
stops the named-files rule. On a noop the caller sends nothing in place of a
pack. An explicit `budget` is used as given and disables the default noop rules;
a policy can opt back into them. If all candidates fit, every candidate is sent
in full. Otherwise, ranking and compression select evidence within that budget,
with only pinned evidence allowed to overflow it.

When all full text fits the budget, every candidate is sent in full and in input
order, and compressors are not called; this is a pack, not a noop (earlier
versions set `noop` here). Otherwise, a view must save at least 16 tokens and
10% of the original by default. Smaller savings retain full text if it fits;
an item that cannot fit is omitted to enforce the budget. A supplied `policy`
can override `kindWeights`, `minSavingsTokens`, `minSavingsRatio`,
`noopBelowTokens` (0 turns the size rule off) and `noopNamedFiles`, defined
by the pack module's exported `PackPolicy`. Default kind weights come from
`policyFor(classifyTask(task).class).retention` in the task router; savings
and noop thresholds belong to the pack module.

The `store` argument is optional for inline records. Without it, handles identify
the SHA-256 digest and UTF-8 byte range of the original candidate text, which
the caller must retain for recovery. With a store, snapshots are archived and
handles work with `store.recover`, including after reopening. Blob-backed
records require a store. Stored records and their filtered contents are read
again by ID, so caller edits cannot bypass the store's current secret policy.
Non-text bytes, duplicate record IDs, invalid budgets, policies and token counts
are rejected. The builder leaves candidate objects and evidence rows unchanged.

# Verification ledger

The store keeps a per-task ledger in the same database, so "done" can be
checked against what was actually run. `store.ledgerAdd(entry)` appends an
entry and returns it; `store.ledgerEntries(taskId)` lists a task's entries
oldest first.

| Kind        | Records                                                  | Default provenance |
| ----------- | -------------------------------------------------------- | ------------------ |
| `fact`      | Something read from source (`text`)                      | `observed`         |
| `inference` | A conclusion the model drew (`text`)                     | `inferred`         |
| `change`    | A `diff`, or a `diff_hash` with the `evidence_handle`    | `observed`         |
| `check`     | `command`, `exit_code`, and `output` or an `output_hash` | `executed`         |
| `claim`     | A statement not yet proven, with optional `check_ids`    | `inferred`         |

Check output passed as `output` is filtered, archived and hashed, and the entry
carries a handle for `store.recover`. A change takes an inline `diff` or a
`diff_hash` with the `evidence_handle` that recovers it, never both: a `diff`
with an `evidence_handle` is a `TypeError`, because the inline diff is its own
evidence and the handle would be dropped. An unknown `kind` or `provenance` is
also a `TypeError`. A claim links to checks of the same task, at creation or
later with `store.ledgerLink(claimId, checkId)`. Every stored text field, the
command and the diff go through the secret filter, and entries are filtered
again on read.

`store.taskStatus(taskId)` returns `verified: true` only when the task has a
change and every command run since the last change last exited 0 as an
`executed` check. A later change voids earlier checks; a failure stands until
the same command passes again. Entries are ordered by id, never by timestamp.
Otherwise `reasons` says why. `unverified_claims` lists each claim that no check
backs. A claim is backed only by the latest run of its command since the last
change, and only if that run passed: a claim linked to an earlier pass is
unverified once the command has run again, even if the later run also passed.
After re-running a command, link the claim to the new check.

The same ledger is available as `agenthead ledger add|show|status` and as the MCP
tools `ledger_record` and `ledger_status`. `agenthead ledger status` exits 0
whether or not the task is verified, so it can be read like any other command;
`agenthead ledger status --task <id> --require` exits 1 when the task is not
verified, for use as a gate in a script or CI step. `--require-executed` is
the stricter gate: it counts only checks that carry executor metadata (the
conductor's own runs) and ignores any check recorded through the CLI or MCP.

The ledger records what the caller reports. It does not run anything, so
`executed` is an attestation by whoever recorded the check, unless the entry
carries executor metadata. `statusOf` and `store.taskStatus` take
`{ requireExecutor: true }` to count only those. `ledgerAdd` never stores
executor metadata; `recordExecutedCheck(input, execution)` does, and is for a
runner that executed the command itself.

# Project memory

`store.memory` keeps a project's explicit decisions and tasks in the same
database as its evidence, so every agent on the project reads the same record
through the API, the CLI (`agenthead decision`, `agenthead task`, `agenthead links`) or
the MCP server (the `decision_*`, `task_*` and `links_*` tools, which return
results in the untrusted-evidence envelope). Ids count up per project: `D1`, `D2`, ... for
decisions and `T1`, `T2`, ... for tasks.

```ts
const decision = store.memory.addDecision({
  title: "Store memory in SQLite",
  body: "One database per project keeps memory local and isolated.",
  links: [evidence.id],
});
store.memory.addDecision({ title: "Run SQLite in WAL mode", supersedes: "D1" });
store.memory.getDecision("D1")?.status; // "superseded"

const task = store.memory.addTask({ title: "Write the migration" });
store.memory.updateTask(task.id, { status: "done", notes: "Landed in #12." });
store.memory.listTasks({ status: "done" });

store.memory.citing(evidence.id); // { decisions: [D1], tasks: [] }
store.memory.staleLinks(); // [{ record: "D1", evidence: "...", reason: "stale" }]
```

A decision is never edited. To change one, add a decision whose `supersedes`
names it: the earlier decision then reports `status: "superseded"` and its
`superseded_by`. A decision can be superseded once. `updateTask` replaces the
title, status or notes it is given and adds links; it never removes a link.
Lists are oldest first. Memory tasks are separate from the verification
ledger's `task_id`: marking a task `done` does not consult the ledger.

## Evidence links

Each link is a row in the `memory_links` table (schema version 5; opening an
older store moves its links there and keeps their order). A link holds the
evidence row's own id, so it can be queried from the evidence side:

- `citing(evidenceId)` returns the decisions and tasks that link to the
  evidence, oldest first, as `{ decisions, tasks }`. The id may be given as
  stored or as the store reports it. An id the store does not hold still finds
  the records that link to it; if none do, it is an `UnknownRecordError`.
- `staleLinks()` returns every link whose evidence is stale (its source file
  changed or was deleted) or missing from the store, as
  `{ record, evidence, reason }` with `reason` `"stale"` or `"missing"`:
  decisions first, then tasks, each in link order. It first hashes the files
  behind linked evidence again, as `markStale` does, so the report does not
  depend on an earlier `pack`. A file the boundary now refuses, or that cannot
  be read, keeps its last recorded state.

Evidence is never deleted by AgentHead, so a missing link means the database was
changed or restored outside it, or a version 4 link named evidence the store
did not hold.

## Field policy

| Field                | Holds                                                 | Accepted                                                            |
| -------------------- | ----------------------------------------------------- | ------------------------------------------------------------------- |
| `title`              | A one-line summary                                    | Required; 1 to 200 characters after trimming; no control characters |
| `body` (decisions)   | What was decided and why                              | Up to 20,000 characters; tab, line feed and carriage return only    |
| `notes` (tasks)      | Where the task stands                                 | As `body`                                                           |
| `status` (decisions) | `proposed`, `accepted`, `rejected`                    | Default `accepted`; `superseded` is reported, never set             |
| `status` (tasks)     | `open`, `in_progress`, `blocked`, `done`, `cancelled` | Default `open`                                                      |
| `supersedes`         | An earlier decision's id                              | Must exist in this project and not already be superseded            |
| `links`              | Ids of evidence in this project                       | At most 50 per decision or task; each must exist in this store      |

The store sets ids, `superseded_by` and the `created_at` and `updated_at`
timestamps. Any other field, such as `reasoning` or `password`, is a
`TypeError`, as are wrong types, unknown statuses and malformed ids (`D` or `T`, then one to
15 digits with no leading zero; the CLI refuses a longer id as a usage error). Text over
its limit and more than 50 links are a `RangeError`.
`memoryLimits`, `decisionStatuses` and `taskStates` export these limits and
values.

Memory never stores credentials or model reasoning. A `title`, `body` or
`notes` value is refused with `ForbiddenContentError`, whose `field`, `reason`
and `types` say what was found and whose message never repeats the value:

- Credentials (`reason: "credential"`): the store's secret filter, with the
  project's own options, would change the text. These are the detectors that
  redact evidence: provider keys, JWTs, private keys, connection-string
  passwords, key-value credentials and high-entropy tokens, also when escaped,
  base64-encoded or written in fullwidth letters. Memory refuses the
  text instead of redacting it, so the author can correct it. `[REDACTED:...]`
  markers already in the text are kept, so redacted evidence can be quoted.
- Model reasoning (`reason: "model-reasoning"`): a reasoning tag, opening,
  closing or namespaced, such as `<thinking>`, `<think>`, `<reasoning>`,
  `<scratchpad>`, `<chain_of_thought>` or `<inner_monologue>`, with or without
  spaces inside the brackets (`< thinking >`, `</ think>`) and with the brackets
  HTML-escaped (`&lt;thinking&gt;`, `&#60;think&#62;`) (`reasoning-tag`); an API
  reasoning block, `"type": "thinking"`, `"redacted_thinking"` or `"reasoning"`,
  in double or single quotes (`reasoning-block`); a `"thinking"`, `"reasoning"`,
  `"reasoning_content"`, `"reasoning_text"` or `"chain_of_thought"` field
  holding a string, in double or single quotes (`reasoning-field`); or a
  transcript label starting a line, `Thought:`, `Thinking:`, `Chain of
thought:`, `Scratchpad:` or `Inner monologue:` (`reasoning-label`).

A decision's rationale is welcome: `Rationale:` and `Reasoning: SQLite needs no
server` are accepted, as are settings such as `"thinking": {"type": "enabled"}`.

The reasoning check is an accident guard. It stops an agent pasting its own
thinking into memory by mistake; it does not stop anyone who means to. Reasoning
written as plain prose, under another tag name, in a JSON string with
backslash-escaped quotes, in fullwidth or otherwise encoded characters, or split
across fields is stored. The credential check has the same limit: a credential
the filter does not recognise is stored.

Because the check looks only at the text, it also refuses honest text that
contains one of these forms. Known false positives:

- A line that starts with a label, such as `Thinking: use WAL` or `Scratchpad:
see the linked log`, even when it is ordinary prose. Rewrite it, for example
  `Rationale: use WAL`.
- A note that mentions a tag, such as `the model emits <reasoning> blocks`,
  including inside a code span or an HTML snippet that holds one of the tag
  names. Describe it without the brackets: `the reasoning tag`.
- A quoted API payload or config that holds `"type": "thinking"` or a
  `"reasoning": "..."` string (settings whose value is an object, such as
  `"thinking": {"type": "enabled"}`, are kept).

Reads apply the current secret filter again, so a stricter policy also covers
rows written under a weaker one. A link stores the evidence row's own id. An id
that looked like a secret when the evidence was written is masked in the
evidence table, and so in the link; an id that only a later, stricter policy
redacts is stored as the evidence table holds it, and every read reports it
masked. `UnknownRecordError` reports a decision, task or evidence id the
project does not hold, with the id redacted.
