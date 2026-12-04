# Evidence storage

`EvidenceStore` filters text and source metadata before writing evidence to
SQLite. Full-text search indexes the filtered text. The archive filters tool
output before writing even a temporary file, because an original blob would
let `readRaw` recover credentials removed from a search result. Both
`archiveRaw` and `put({ raw, ... })` use the SHA-256 digest of the filtered
bytes. Blobs with identical filtered output share a digest.

The filter scans UTF-8 text and ASCII credentials embedded in binary output.
Bytes outside matched spans are preserved. Only valid UTF-8 without NUL bytes
is eligible for full-text indexing. The file-source fingerprint used by
`markStale` still covers the entire source file so a change in a redacted
value also marks the evidence stale.

The defaults cover cloud and service credentials, JWTs, PEM private keys,
password-bearing connection strings, and high-entropy tokens. Matches receive
typed markers such as `[REDACTED:aws-access-key]`. To extend the policy for a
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
per character, with exemptions for hex digests and UUIDs.

File sources and staleness checks resolve symlinks within the configured
project root. Exclusions apply to both the supplied name and the resolved
path. Defaults include `.env*`, private-key files, `.npmrc`, `.netrc`, and
credentials files. Additional exclusions match slash-separated relative paths.
SQLite and blob storage paths refuse symlinks below the project root. These
path checks assume other processes leave directory entries in place between
validation and I/O.

Opening a store with stricter rules applies those rules to API reads and new
writes. New references to older blobs use the filtered digest. Historical
SQLite rows, index terms, and blobs written under an earlier policy can still
contain the original values on disk.
