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
