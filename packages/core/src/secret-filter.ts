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
// that repeats a prefix. Bound every value in the expression. A match that
// reaches the bound is then extended to the value's real end in code
// (extendValue), which runs once per match and never rescans.
const valueMax = 256;

// ADO.NET/ODBC support quotes, doubled delimiters, and braced ODBC values.
const adoPassword = new RegExp(
  `\\b(?:Password|Pwd)\\s*=\\s*(?:"(?:[^"]|""){0,${valueMax}}"|'(?:[^']|''){0,${valueMax}}'|\\{(?:[^}]|}}){0,${valueMax}}\\}|[^;\\r\\n]{1,${valueMax}})`,
).source;
// A password that fills the whole bound matches without needing the context
// that short values require.
const adoOverflow = new RegExp(
  `\\b(?:Password|Pwd)\\s*=\\s*(?:"(?:[^"]|""){${valueMax}}|'(?:[^']|''){${valueMax}}|\\{(?:[^}]|}}){${valueMax}}|[^;\\r\\n]{${valueMax}})`,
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
const pgOverflow = new RegExp(
  `\\bpassword\\s*=\\s*(?:'(?:[^'\\\\]|\\\\.){${valueMax}}|(?:[^\\s"'\\\\]|\\\\.){${valueMax}})`,
).source;

interface Builtin extends SecretPattern {
  /** The match ends in a password value that may continue past the bound. */
  extend?: "ado" | "pg";
}

const builtins: Builtin[] = [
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
      `;\\s*${adoPassword}|${adoPassword}(?=;\\s*${adoField})|${adoOverflow}`,
      "i",
    ),
    extend: "ado",
  },
  {
    type: "connection-string",
    pattern: new RegExp(
      `${pgField}${pgValue}\\s+${pgPassword}|${pgPassword}(?=\\s+${pgField})|${pgOverflow}`,
      "i",
    ),
    extend: "pg",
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
  // Not preceded by a word character or hyphen: "task-queue-manager-service" is a name.
  { type: "anthropic-api-key", pattern: /(?<![\w-])sk-ant-[\w-]{12,}/ },
  { type: "openai-api-key", pattern: /(?<![\w-])sk-(?!ant-)[\w-]{16,}/ },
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

// Subresource Integrity values and other base64 digests are public by design
// and look random: "sha512-<base64>", "sha256=<base64url>". A data: URI payload
// is content, not a credential.
const digestPrefix = /^sha(?:1|256|384|512)-/i;
const digestSeparator = /sha(?:1|256|384|512)[=:]$/i;
const dataUri =
  /data:(?:[\w.+-]+\/[\w.+-]+)?(?:;[\w.+=-]+)*,[A-Za-z0-9+/=_%-]*/gi;

const camelIdentifier = /^[A-Z]?[a-z]+(?:[A-Z][a-z]{2,}){3,}$/;

// ASCII text in UTF-16 alternates a printable byte with NUL. A byte order mark
// settles it; without one, require most code units to be ASCII in one order.
function sniffUtf16(buffer: Buffer): "le" | "be" | undefined {
  if (buffer.length >= 2) {
    // FF FE 00 00 is a UTF-32LE mark.
    if (buffer[0] === 0xff && buffer[1] === 0xfe) {
      return buffer.length >= 4 && buffer[2] === 0 && buffer[3] === 0
        ? undefined
        : "le";
    }
    if (buffer[0] === 0xfe && buffer[1] === 0xff) return "be";
  }
  const units = buffer.length >> 1;
  if (units < 4) return undefined;
  let le = 0;
  let be = 0;
  for (let i = 0; i < units * 2; i += 2) {
    const a = buffer[i]!;
    const b = buffer[i + 1]!;
    if (b === 0 && isTextByte(a)) le++;
    else if (a === 0 && isTextByte(b)) be++;
  }
  if (le >= units * 0.6 && be <= units * 0.05) return "le";
  if (be >= units * 0.6 && le <= units * 0.05) return "be";
  return undefined;
}

const isTextByte = (byte: number) =>
  (byte >= 0x20 && byte < 0x7f) || byte === 9 || byte === 10 || byte === 13;

// Every match of a global expression. matchAll copies the expression on each
// call, which would dominate the cost of scanning many short decoded runs.
function* matches(pattern: RegExp, text: string): Generator<RegExpExecArray> {
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    // An empty match does not move the expression on by itself.
    if (match[0] === "") pattern.lastIndex++;
    yield match;
  }
}

const escapes = /\\[/"]|\\u[\da-fA-F]{4}|\\x[\da-fA-F]{2}|%[0-7][\da-fA-F]/g;

/** Text decoded from the original, mapped back to it unit by unit. */
interface View {
  text: string;
  /** Original offsets of the escape (or character) behind each decoded unit. */
  starts: Int32Array;
  ends: Int32Array;
}

// Decode \/, \", \uXXXX, \xXX and ASCII percent-escapes, remembering where each
// decoded unit came from. Returns undefined when nothing was decoded.
function unescapeView(text: string): View | undefined {
  const found = [...matches(escapes, text)];
  if (!found.length) return undefined;
  const starts = new Int32Array(text.length);
  const ends = new Int32Array(text.length);
  const out: string[] = [];
  let length = 0;
  let from = 0;
  const copy = (to: number) => {
    for (let i = from; i < to; i++) {
      starts[length] = i;
      ends[length++] = i + 1;
    }
    out.push(text.slice(from, to));
  };
  for (const match of found) {
    copy(match.index);
    const raw = match[0];
    starts[length] = match.index;
    ends[length++] = match.index + raw.length;
    out.push(
      raw[0] === "\\" && (raw[1] === "/" || raw[1] === '"')
        ? raw[1]
        : String.fromCharCode(parseInt(raw.slice(raw[0] === "%" ? 1 : 2), 16)),
    );
    from = match.index + raw.length;
  }
  copy(text.length);
  return { text: out.join(""), starts, ends };
}

const nonAscii = /[^\0-\x7f]/;
const ascii = /^[\0-\x7f]+$/;

// The ASCII a compatibility character stands for: fullwidth "ＡＫＩＡ", mathematical
// "𝐀", ligatures, superscripts, circled and Roman numerals, wide spaces. NFKC
// maps about 1,400 code points to ASCII, none to more than four characters.
// Characters it maps to other non-ASCII text are left alone. Built once, on
// first use, from every code point (tens of milliseconds).
let asciiForms: Map<number, string> | undefined;

function asciiForm(code: number): string | undefined {
  if (!asciiForms) {
    asciiForms = new Map();
    for (let point = 0x80; point <= 0x10ffff; point++) {
      if (point === 0xd800) point = 0xe000;
      const char = String.fromCodePoint(point);
      const normal = char.normalize("NFKC");
      if (normal !== char && ascii.test(normal)) asciiForms.set(point, normal);
    }
  }
  return asciiForms.get(code);
}

// A view of `base` (the text, or a view of it) with each compatibility
// character replaced by its ASCII, mapped back to the original text. Returns
// undefined when nothing was replaced. Linear: two passes, and at most four
// output units per input unit.
function compatibilityView(base: string | View): View | undefined {
  const text = typeof base === "string" ? base : base.text;
  if (!nonAscii.test(text) || text.normalize("NFKC") === text) return undefined;
  let length = 0;
  let replaced = false;
  for (let i = 0; i < text.length; i++) {
    const code = text.codePointAt(i)!;
    const size = code > 0xffff ? 2 : 1;
    const form = code < 0x80 ? undefined : asciiForm(code);
    if (form !== undefined) replaced = true;
    length += form?.length ?? size;
    i += size - 1;
  }
  if (!replaced) return undefined;
  const view = typeof base === "string" ? undefined : base;
  const starts = new Int32Array(length);
  const ends = new Int32Array(length);
  const out: string[] = [];
  let unit = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.codePointAt(i)!;
    const size = code > 0xffff ? 2 : 1;
    const form = code < 0x80 ? undefined : asciiForm(code);
    const start = view ? view.starts[i]! : i;
    const end = view ? view.ends[i + size - 1]! : i + size;
    for (let k = 0; k < (form?.length ?? size); k++) {
      starts[unit] = start;
      ends[unit++] = end;
    }
    if (form !== undefined) {
      out.push(text.slice(from, i), form);
      from = i + size;
    }
    i += size - 1;
  }
  out.push(text.slice(from));
  return { text: out.join(""), starts, ends };
}

// Base64 and base64url runs long enough to hide a credential (16 characters
// decode to 12 bytes). The lookbehind keeps a failed match from restarting
// inside the same run. Runs longer than the bound are not decoded; the entropy
// fallback still judges them.
// Split the fixed minimum from the unbounded tail so V8 scans huge runs
// without allocating a backtracking frame per character.
const base64Run =
  /(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{16}[A-Za-z0-9+/_-]*={0,2}/g;
const base64Max = 65_536;
// Decoded bytes are read as text only when they are valid UTF-8 without
// control characters other than tab and line breaks.
const control = /(?![\t\n\r])\p{Cc}/u;

// Generic assignments: password=..., "api_key": "...", DB_PASSWORD: ..., and
// Authorization headers. Only the value is redacted. The key list is closed and
// the key must end the name, so tokens, token_count and password_hash are not
// keys. Every loop is delimited by whitespace or a quote, so a failed start
// cannot rescan the input. An unquoted value ends at a ";" that starts the next
// "name=" pair, so connection strings keep their other fields.
const assignment = new RegExp(
  String.raw`(?<![\w-])(?<q>["']?)(?<key>[\w-]*(?:password|passwd|pwd|passphrase|secret|token|api[_-]?key|secret[_-]?key|private[_-]?key)|[\w-]*_key)\k<q>[ \t]*(?<sep>=>|:=|[:=])(?!=)(?<pre>[ \t]*)(?:"(?<dq>(?:[^"\\\r\n]|\\.)*)|'(?<sq>(?:[^'\\\r\n]|\\.)*)|(?<uv>(?:[^\s"'\x60;]|;(?![ \t]*[\w. -]{1,32}=))+))`,
  "gid",
);
const authorization =
  /(?<!\w)authorization["']?[ \t]*[:=][ \t]*["']?(?:bearer|basic)[ \t]+(?<value>[\w.~+/=-]+)/dgi;
// Names that end in _key but hold identifiers or public material.
const publicKey =
  /(?:public|primary|foreign|sort|partition|hash|range|cache|routing|lookup|search|group|order|unique|idempotency|object|storage[_-]?class)[_-]?key$/i;
const placeholderValue =
  /^(?:<|\$[{(A-Za-z_]|\{\{|%[(sd]|\[REDACTED|\*+$|x{3,}$|\.{3,}$|[-_•]+$|(?:change|replace)[-_ ]?me$|your[-_ ]|(?:null|nil|none|undefined|true|false|redacted|secret|password|passwd|token|example|dummy|todo|tbd|n\/a)$)/i;

const version = /^[\^~<>=v]*\d+(?:\.[\dx*]+)*(?:[-+][\w.-]+)?$/;

/** Drop trailing characters in `chars` with a linear scan (a `[...]+$` regex backtracks polynomially). */
function trimTrailing(value: string, chars: string): string {
  let end = value.length;
  while (end > 0 && chars.includes(value[end - 1]!)) end--;
  return value.slice(0, end);
}

// Without quotes, "password = getConfig()" and "token: string" are code. A
// value written like an environment variable, "KEY=value", is data.
function isCredential(
  key: string,
  value: string,
  quoted: boolean,
  envStyle: boolean,
): boolean {
  if (
    value.length < 4 ||
    placeholderValue.test(value) ||
    placeholderValue.test(trimTrailing(value, ",;:)]}"))
  )
    return false;
  if (publicKey.test(key) || version.test(value)) return false;
  // PWD and OLDPWD hold the working directory.
  if (/pwd$/i.test(key) && /^(?:\/|[A-Za-z]:[\\/])/.test(value)) return false;
  if (quoted) return true;
  // "def connect(passwd=default_pw):" ends a signature, not a value.
  if (/\):$/.test(value)) return false;
  if (/^[\w$.]+\(/.test(value)) return false;
  if (/^\d+$/.test(value) && !/pass|secret/i.test(key)) return false;
  if (envStyle) return true;
  // Plain words, member chains, calls, types and regex literals are code.
  if (/[()[\]{}<>|\\]/.test(value) || value.startsWith("/")) return false;
  return /\d/.test(value) || !/^[A-Za-z_$][\w$.-]*$/.test(value);
}

const adoKey = /\b(?:Password|Pwd)\s*=\s*/i;
const pgKey = /\bpassword\s*=\s*/i;
const valueEnds: Record<string, RegExp> = {
  '"': /"(?:[^"]|"")*"/y,
  "'": /'(?:[^']|'')*'/y,
  "{": /\{(?:[^}]|}})*\}/y,
  ado: /[^;\r\n]*/y,
  pgQuoted: /'(?:[^'\\]|\\.)*'/y,
  pg: /(?:[^\s"'\\]|\\.)*/y,
};
const closer: Record<string, string> = { '"': '"', "'": "'", "{": "}" };

// The match ends inside a password value that filled the bound. Find where the
// value really ends: the closing quote or brace, or for an unquoted value the
// next ";" (ADO) or unescaped whitespace (libpq). A closer that does not occur
// later in the text makes the quoted form impossible, which keeps an
// unterminated quote from scanning to the end of the input once per match.
function extendValue(
  text: string,
  start: number,
  end: number,
  kind: "ado" | "pg",
  closers: Map<string, number>,
): number {
  const key = (kind === "ado" ? adoKey : pgKey).exec(text.slice(start, end));
  if (!key) return end;
  const from = start + key.index + key[0].length;
  const open = text[from]!;
  const quoted = kind === "ado" ? open : open === "'" ? "pgQuoted" : "";
  const quote = valueEnds[quoted];
  if (quote) {
    const wanted = closer[open]!;
    let last = closers.get(wanted);
    if (last === undefined)
      closers.set(wanted, (last = text.lastIndexOf(wanted)));
    if (last > from) {
      quote.lastIndex = from;
      if (quote.test(text)) return Math.max(end, quote.lastIndex);
    }
  }
  const plain = valueEnds[kind]!;
  plain.lastIndex = from;
  plain.test(text);
  return Math.max(end, plain.lastIndex);
}

interface Span {
  start: number;
  end: number;
  type: string;
}

export class SecretFilter {
  private readonly patterns: Builtin[];
  private readonly candidates?: RegExp;
  private readonly minLength: number;
  private readonly threshold: number;
  private readonly labels: Set<string>;
  private readonly disabled: Set<string>;

  /** Add scanner-identified secrets in memory; the shared archive/ledger policy sees them too. */
  addPatterns(patterns: readonly SecretPattern[]): void {
    for (const { type, pattern } of patterns) {
      if (!/^[a-z][a-z0-9-]*$/.test(type))
        throw new TypeError("Secret pattern type must be a lowercase label");
      const normalized = new RegExp(
        pattern.source,
        pattern.flags.replace(/[gy]/g, "") + "g",
      );
      if (
        !this.patterns.some(
          (p) =>
            p.type === type &&
            p.pattern.source === normalized.source &&
            p.pattern.flags === normalized.flags,
        )
      )
        this.patterns.push({ type, pattern: normalized });
      this.labels.add(type);
    }
  }

  constructor(options: SecretFilterOptions = {}) {
    const disabled = new Set(options.disabledTypes);
    this.disabled = disabled;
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
      this.candidates = new RegExp(
        `[A-Za-z0-9+/_-]{${minLength}}[A-Za-z0-9+/_-]*={0,2}`,
        "g",
      );
    }
    this.patterns = [
      ...builtins.filter(({ type }) => !disabled.has(type)),
      ...(options.patterns ?? []),
    ].map(({ type, pattern, extend }: Builtin) => {
      if (!/^[a-z][a-z0-9-]*$/.test(type)) {
        throw new TypeError("Secret pattern type must be a lowercase label");
      }
      // Scan every occurrence, independent of the caller's flags and lastIndex.
      const flags = pattern.flags.replace(/[gy]/g, "") + "g";
      return { type, pattern: new RegExp(pattern.source, flags), extend };
    });
    this.labels = new Set(this.patterns.map(({ type }) => type));
    for (const label of ["high-entropy", "credential", "authorization"]) {
      this.labels.add(label);
    }
  }

  private scanAssignments(text: string, spans: Span[]): void {
    for (const match of matches(assignment, text)) {
      const groups = match.groups!;
      const quoted = groups.uv === undefined;
      const value = groups.dq ?? groups.sq ?? groups.uv!;
      const indices = match.indices!.groups!;
      const [start] = (indices.dq ?? indices.sq ?? indices.uv)!;
      const keyEnd = indices.key![1]! + groups.q!.length;
      const envStyle =
        groups.sep === "=" && indices.sep![0] === keyEnd && !groups.pre;
      // Delimiters that end a code statement are not part of the value.
      const trimmed = quoted || envStyle ? value : trimTrailing(value, ",;)]}");
      if (isCredential(groups.key!, trimmed, quoted, envStyle)) {
        spans.push({
          start: start!,
          end: start! + trimmed.length,
          type: "credential",
        });
      }
    }
  }

  private scan(text: string, fallback: boolean): Span[] {
    const spans: Span[] = [];
    const closers = new Map<string, number>();
    for (const { type, pattern, extend } of this.patterns) {
      let consumed = 0;
      for (const match of matches(pattern, text)) {
        if (!match[0].length) continue;
        let end = match.index + match[0].length;
        if (extend && match.index >= consumed) {
          end = consumed = extendValue(text, match.index, end, extend, closers);
        }
        spans.push({ start: match.index, end, type });
      }
    }
    if (!this.disabled.has("credential")) this.scanAssignments(text, spans);
    if (!this.disabled.has("authorization")) {
      for (const match of matches(authorization, text)) {
        const [start, end] = match.indices!.groups!.value!;
        const value = match.groups!.value!;
        if (
          !placeholderValue.test(value) &&
          // Single-case words are placeholders; real tokens and base64 mix cases.
          !/^(?:[a-z_]+|[A-Z_]+)$/.test(value)
        ) {
          spans.push({ start: start!, end: end!, type: "authorization" });
        }
      }
    }
    if (fallback && this.candidates) {
      const uris = [...matches(dataUri, text)].map(
        (uri) => [uri.index, uri.index + uri[0].length] as const,
      );
      let uri = 0;
      for (const match of matches(this.candidates, text)) {
        const candidate = match[0];
        while (uri < uris.length && uris[uri]![1] <= match.index) uri++;
        if (uri < uris.length && uris[uri]![0] <= match.index) continue;
        if (
          digestPrefix.test(candidate) ||
          digestSeparator.test(
            text.slice(Math.max(0, match.index - 7), match.index),
          )
        ) {
          continue;
        }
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
    return spans;
  }

  /**
   * Spans in the text and in decoded views of it, in the text's offsets.
   * Secrets also hide behind JSON, string-literal and URL escapes, behind
   * Unicode compatibility forms such as fullwidth letters, and in base64. Each
   * view is matched and the original characters it came from are redacted.
   * Decoded base64 is itself text: its views are matched, its base64 is not.
   */
  private detect(text: string, decoded: boolean): Span[] {
    // Base64 is judged by entropy before decoding; the fallback does not run
    // again on decoded text, which keeps the digest and data: exemptions.
    const fallback = !decoded;
    const spans = this.scan(text, fallback);
    const escaped = unescapeView(text);
    if (escaped) this.scanView(escaped, fallback, spans);
    const compatibility = compatibilityView(escaped ?? text);
    if (compatibility) this.scanView(compatibility, fallback, spans);
    if (!decoded) this.scanBase64(compatibility ?? escaped ?? text, spans);
    return spans;
  }

  private scanView(view: View, fallback: boolean, spans: Span[]): void {
    for (const { start, end, type } of this.scan(view.text, fallback)) {
      spans.push({
        start: view.starts[start]!,
        end: view.ends[end - 1]!,
        type,
      });
    }
  }

  /** A base64 run that decodes to text holding a secret is redacted whole. */
  private scanBase64(base: string | View, spans: Span[]): void {
    const view = typeof base === "string" ? undefined : base;
    const text = view ? view.text : (base as string);
    for (const match of matches(base64Run, text)) {
      const run = match[0];
      if (run.length > base64Max) continue;
      const bytes = Buffer.from(run, "base64");
      if (!isUtf8(bytes)) continue;
      const decoded = bytes.toString("utf8");
      if (control.test(decoded)) continue;
      const found = this.detect(decoded, true);
      if (!found.length) continue;
      const first = found.reduce((a, b) => (b.start < a.start ? b : a));
      const end = match.index + run.length;
      spans.push({
        start: view ? view.starts[match.index]! : match.index,
        end: view ? view.ends[end - 1]! : end,
        type: first.type,
      });
    }
  }

  redact(text: string): string {
    const spans = this.detect(text, false);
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

  /**
   * Preserve unmatched bytes, including NULs and invalid UTF-8 in binary output.
   * UTF-16 output is decoded, filtered and re-encoded in its own byte order.
   */
  redactBytes(bytes: Uint8Array): Buffer {
    const buffer = Buffer.from(bytes);
    const utf16 = sniffUtf16(buffer);
    if (utf16) {
      // Pairs are code units, so unmatched units survive the round trip
      // unchanged, including lone surrogates. An odd trailing byte is kept.
      const even = buffer.length - (buffer.length % 2);
      const units = Buffer.from(buffer.subarray(0, even));
      if (utf16 === "be") units.swap16();
      const text = units.toString("utf16le");
      const clean = this.redact(text);
      if (clean === text) return buffer;
      const encoded = Buffer.from(clean, "utf16le");
      if (utf16 === "be") encoded.swap16();
      return Buffer.concat([encoded, buffer.subarray(even)]);
    }
    const encoding = isUtf8(buffer) ? "utf8" : "latin1";
    const text = buffer.toString(encoding);
    const clean = this.redact(text);
    return text === clean ? buffer : Buffer.from(clean, encoding);
  }
}
