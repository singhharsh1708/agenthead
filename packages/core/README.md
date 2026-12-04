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
import {
  classifyTask,
  policyFor,
  type PolicyOverrides,
} from "@atelyohq/cortex-core";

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
also run on a decoded view of JSON, string-literal and URL escapes (`\/`,
`\"`, `\uXXXX`, `\xXX`, `%XX`) and redact the original text they came from.
Bytes outside matched spans are preserved. Only valid UTF-8 without NUL bytes
is eligible for full-text indexing. The file-source fingerprint used by
`markStale` still covers the entire source file so a change in a redacted
value also marks the evidence stale.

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

Custom expressions add to the built-in detectors. `disabledTypes` disables
individual built-ins by their placeholder labels. Entropy is measured in bits
per character, with exemptions for hex digests, UUIDs, SRI and `sha*-`/`sha*=`
base64 digests, and `data:` URI payloads. Assignments are skipped when the
value is empty, a placeholder (`changeme`, `<...>`, `${...}`, `xxx`, `***`), or
unquoted code such as `password = getConfig()` or `token: string`. Connection-string passwords (ADO/ODBC `Password`/`Pwd`, libpq `password`) are
redacted in full at any length: the expressions match the first 256
characters and the filter then extends the match to the real end of the value
(the next `;`, or the closing quote or brace, or for libpq the next unescaped
space). A value that long may take the rest of its line with it. `PWD` and
`OLDPWD` paths and unquoted signatures like `def f(passwd=None):` are not
treated as credentials.

File sources and staleness checks resolve symlinks within the configured
project root. Exclusions apply to both the supplied name and the resolved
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
and `compress(record)`. The default token counter estimates one token per four
UTF-16 code units, rounding up. Pass a `TokenCounter` as the registry's second
constructor argument to supply another estimate.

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
