import { isUtf8 } from "node:buffer";

export interface SecretPattern {
  /** Lowercase label used in the redaction placeholder. */
  type: string;
  pattern: RegExp;
}

export interface SecretFilterOptions {
  /** Additional expressions. Each match is redacted in full. */
  patterns?: readonly SecretPattern[];
  /** Disable named built-ins, including the "high-entropy" fallback. */
  disabledTypes?: readonly string[];
  /** Shannon entropy in bits per character. Defaults to 4.5. */
  entropyThreshold?: number;
  /** Minimum length for an entropy candidate. Defaults to 32. */
  minEntropyLength?: number;
}

// Failed starts rescan their value, so unanchored loops are quadratic on input
// that repeats a prefix. Bound every value; longer secrets are still found by
// the key-value and entropy rules.
const valueMax = 256;

// ADO.NET/ODBC support quotes, doubled delimiters, and braced ODBC values.
const adoPassword = new RegExp(
  `\\b(?:Password|Pwd)\\s*=\\s*(?:"(?:[^"]|""){0,${valueMax}}"|'(?:[^']|''){0,${valueMax}}'|\\{(?:[^}]|}}){0,${valueMax}}\\}|[^;\\r\\n]{1,${valueMax}})`,
).source;
const adoField =
  /(?:Server|Data Source|Driver|DSN|Initial Catalog|Database|Uid|User ID|Host|Port|Provider|Encrypt)\s*=/
    .source;

// libpq uses whitespace-separated keyword=value pairs with backslash escapes.
const pgField =
  /\b(?:host|hostaddr|port|dbname|user|service|sslmode|options|connect_timeout)\s*=\s*/
    .source;
const pgValue = new RegExp(
  `(?:'(?:[^'\\\\]|\\\\.){0,${valueMax}}'|(?:[^\\s"'\\\\]|\\\\.){1,${valueMax}})`,
).source;
const pgPassword = /\bpassword\s*=\s*/.source + pgValue;

const builtins: SecretPattern[] = [
  {
    type: "pem-private-key",
    pattern:
      /-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/,
  },
  {
    type: "connection-string",
    pattern:
      /\b[a-z][a-z\d.+-]{0,63}:\/\/[^\s/@"'<>:]*:[^\s/@"'<>]+@[^\s"'<>]+/i,
  },
  {
    type: "connection-string",
    pattern: new RegExp(
      `;\\s*${adoPassword}|${adoPassword}(?=;\\s*${adoField})`,
      "i",
    ),
  },
  {
    type: "connection-string",
    pattern: new RegExp(
      `${pgField}${pgValue}\\s+${pgPassword}|${pgPassword}(?=\\s+${pgField})`,
      "i",
    ),
  },
  { type: "aws-access-key", pattern: /(?:AKIA|ASIA)[A-Z0-9]{16}/ },
  {
    type: "aws-secret-key",
    pattern:
      /\baws[_-]?secret[_-]?access[_-]?key["']?\s*[:=]\s*["']?[A-Za-z0-9+/=]{40,}/i,
  },
  {
    type: "aws-session-token",
    pattern:
      /\baws[_-]?session[_-]?token["']?\s*[:=]\s*["']?[A-Za-z0-9+/=]{16,}/i,
  },
  { type: "gcp-api-key", pattern: /AIza[\w-]{35}/ },
  { type: "gcp-access-token", pattern: /ya29\.[\w.-]{16,}/ },
  {
    type: "azure-storage-key",
    pattern:
      /\b(?:AccountKey|AZURE_STORAGE_(?:ACCOUNT_)?KEY)["']?\s*[:=]\s*["']?[a-z0-9+/]{16,}={0,2}/i,
  },
  {
    type: "azure-client-secret",
    pattern:
      /\bAZURE_(?:CLIENT_SECRET|OPENAI_API_KEY)["']?\s*[:=]\s*["']?[\w.~+-]{8,}/i,
  },
  {
    type: "azure-client-secret",
    pattern: /[\w.~-]{3}\dQ~[\w.~-]{31,}/,
  },
  {
    type: "azure-sas-token",
    pattern: /[?&]sig=[\w%+/-]{16,}={0,2}/i,
  },
  { type: "github-token", pattern: /(?:gh[pousr]_|github_pat_)[\w]{16,}/ },
  { type: "slack-token", pattern: /(?:xox[baprs]-|xapp-)[\w-]{10,}/ },
  {
    type: "slack-webhook",
    pattern: /https:\/\/hooks\.slack\.com\/services\/[\w-]+\/[\w-]+\/[\w-]+/i,
  },
  { type: "stripe-key", pattern: /(?:sk|rk)_(?:live|test)_[a-zA-Z0-9]{12,}/ },
  { type: "anthropic-api-key", pattern: /sk-ant-[\w-]{12,}/ },
  { type: "openai-api-key", pattern: /sk-(?!ant-)[\w-]{16,}/ },
  // Anchored so a run of "eyJ" cannot start a new scan at every occurrence.
  { type: "jwt", pattern: /(?<![\w-])eyJ[\w-]+\.[\w-]+\.[\w-]+/ },
];

function placeholder(type: string): string {
  return `[REDACTED:${type}]`;
}

function entropy(token: string): number {
  const counts = new Map<string, number>();
  for (const char of token) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const frequency = count / token.length;
    bits -= frequency * Math.log2(frequency);
  }
  return bits;
}

const hex = /^[\da-f]+$/i;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

// Slash is both a filesystem separator and part of the Base64 alphabet. Scan
// path components independently so ordinary directories cannot add their
// combined entropy to a hash, UUID, or filename.
function looksLikePath(candidate: string): boolean {
  return (
    candidate.includes("/") &&
    (/[-_]/.test(candidate) ||
      candidate
        .split("/")
        .some((part) => /^[a-z]{2,}$/.test(part) || uuid.test(part)))
  );
}

const camelIdentifier = /^[A-Z]?[a-z]+(?:[A-Z][a-z]{2,}){3,}$/;

interface Span {
  start: number;
  end: number;
  type: string;
}

export class SecretFilter {
  private readonly patterns: SecretPattern[];
  private readonly candidates?: RegExp;
  private readonly minLength: number;
  private readonly threshold: number;
  private readonly labels: Set<string>;

  constructor(options: SecretFilterOptions = {}) {
    const disabled = new Set(options.disabledTypes);
    const minLength = options.minEntropyLength ?? 32;
    this.minLength = minLength;
    this.threshold = options.entropyThreshold ?? 4.5;
    if (!Number.isSafeInteger(minLength) || minLength < 1) {
      throw new RangeError("minEntropyLength must be a positive integer");
    }
    if (!Number.isFinite(this.threshold) || this.threshold < 0) {
      throw new RangeError("entropyThreshold must be finite and nonnegative");
    }
    if (!disabled.has("high-entropy")) {
      this.candidates = new RegExp(`[A-Za-z0-9+/_-]{${minLength},}={0,2}`, "g");
    }
    this.patterns = [
      ...builtins.filter(({ type }) => !disabled.has(type)),
      ...(options.patterns ?? []),
    ].map(({ type, pattern }) => {
      if (!/^[a-z][a-z0-9-]*$/.test(type)) {
        throw new TypeError("Secret pattern type must be a lowercase label");
      }
      // Scan every occurrence, independent of the caller's flags and lastIndex.
      const flags = pattern.flags.replace(/[gy]/g, "") + "g";
      return { type, pattern: new RegExp(pattern.source, flags) };
    });
    this.labels = new Set(this.patterns.map(({ type }) => type));
    this.labels.add("high-entropy");
  }

  redact(text: string): string {
    const spans: Span[] = [];
    for (const { type, pattern } of this.patterns) {
      for (const match of text.matchAll(pattern)) {
        if (match[0].length) {
          spans.push({
            start: match.index,
            end: match.index + match[0].length,
            type,
          });
        }
      }
    }
    if (this.candidates) {
      for (const match of text.matchAll(this.candidates)) {
        const candidate = match[0];
        const parts = looksLikePath(candidate)
          ? candidate.split("/")
          : [candidate];
        let start = match.index;
        for (const token of parts) {
          if (
            token.length >= this.minLength &&
            !hex.test(token) &&
            !uuid.test(token) &&
            !camelIdentifier.test(token) &&
            entropy(token) > this.threshold
          ) {
            spans.push({
              start,
              end: start + token.length,
              type: "high-entropy",
            });
          }
          start += token.length + 1;
        }
      }
    }
    if (!spans.length) return text;
    spans.sort((a, b) => a.start - b.start || b.end - a.end);
    // A custom expression can itself match a label. Keep our complete markers
    // stable across repeated filtering, while still matching secrets around them.
    const markers = text.matchAll(/\[REDACTED:([a-z][a-z0-9-]*)\]/g);
    let marker = markers.next().value;
    const merged: Span[] = [];
    for (const span of spans) {
      while (marker && marker.index + marker[0].length <= span.start) {
        marker = markers.next().value;
      }
      if (
        marker &&
        marker.index <= span.start &&
        span.end <= marker.index + marker[0].length &&
        this.labels.has(marker[1]!)
      )
        continue;
      // Combine overlapping matches to avoid leaking the tail of a longer match.
      const last = merged.at(-1);
      if (last && span.start < last.end) {
        last.end = Math.max(last.end, span.end);
        if (last.type === "high-entropy") last.type = span.type;
      } else {
        merged.push(span);
      }
    }
    let end = 0;
    const output: string[] = [];
    for (const span of merged) {
      output.push(text.slice(end, span.start), placeholder(span.type));
      end = span.end;
    }
    output.push(text.slice(end));
    return output.join("");
  }

  /** Preserve unmatched bytes, including NULs and invalid UTF-8 in binary output. */
  redactBytes(bytes: Uint8Array): Buffer {
    const buffer = Buffer.from(bytes);
    const encoding = isUtf8(buffer) ? "utf8" : "latin1";
    const text = buffer.toString(encoding);
    const clean = this.redact(text);
    return text === clean ? buffer : Buffer.from(clean, encoding);
  }
}
