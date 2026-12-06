import { isDeepStrictEqual } from "node:util";
import { CommandError } from "./context.js";
import type { Decision } from "./setup-command.js";
import { isSetupMcpCommand } from "./mcp-command.js";

type Value = string | number | boolean | Value[];
interface Table {
  path: string[];
  line: number;
  values: Map<string, { value: Value; line: number }>;
}
const file = ".codex/config.toml";
const target = ["mcp_servers", "agenthead"];

/** Use the same conservative parser as setup, without planning any writes. */
export function codexServer(text: string): Record<string, unknown> | undefined {
  const parsed = tables(text.match(/[^\n]*\n|[^\n]+$/g) ?? []);
  const entry = parsed.get(JSON.stringify(target));
  if (!entry) return undefined;
  const server: Record<string, unknown> = Object.fromEntries(
    [...entry.values].map(([key, value]) => [key, value.value]),
  );
  const env = parsed.get(JSON.stringify([...target, "env"]));
  if (env)
    server.env = Object.fromEntries(
      [...env.values].map(([key, value]) => [key, value.value]),
    );
  return server;
}

/** Read-only trust lookup; unsupported user TOML is reported as unknown by callers. */
export function codexProjectTrusted(text: string, root: string): boolean {
  const parsed = tables(text.match(/[^\n]*\n|[^\n]+$/g) ?? []);
  return (
    parsed.get(JSON.stringify(["projects", root]))?.values.get("trust_level")
      ?.value === "trusted"
  );
}

function refuse(line?: number): never {
  // Never include source text: a config may hold credentials.
  throw new CommandError(
    `${file}: unsupported, ambiguous or malformed TOML${line === undefined ? "" : ` at line ${line + 1}`}; nothing was changed`,
  );
}

/** A deliberately small, single-line TOML reader, not a general TOML parser.
 * Accept strings, booleans, decimal numbers and arrays; refuse multiline
 * values, inline tables, dotted assignments and array tables. Decode quoted
 * keys so aliases cannot hide duplicate tables or collide with AgentHead.
 */
class Line {
  private at = 0;
  constructor(
    private readonly text: string,
    private readonly line: number,
  ) {}
  private fail(): never {
    return refuse(this.line);
  }
  private space(): void {
    while (/[ \t]/.test(this.text[this.at] ?? "!")) this.at++;
  }
  private take(token: string): void {
    this.space();
    if (!this.text.startsWith(token, this.at)) this.fail();
    this.at += token.length;
  }
  private string(): string {
    const quote = this.text[this.at++]!;
    let value = "";
    while (this.at < this.text.length) {
      const char = this.text[this.at++]!;
      if (char === quote) return value;
      if (char !== "\\" || quote === "'") {
        value += char;
        continue;
      }
      const escaped = this.text[this.at++]!;
      const simple: Record<string, string> = {
        b: "\b",
        t: "\t",
        n: "\n",
        f: "\f",
        r: "\r",
        '"': '"',
        "\\": "\\",
      };
      if (Object.hasOwn(simple, escaped)) {
        value += simple[escaped];
        continue;
      }
      const count = escaped === "u" ? 4 : escaped === "U" ? 8 : 0;
      const hex = this.text.slice(this.at, this.at + count);
      if (!count || hex.length !== count || !/^[\da-f]+$/i.test(hex))
        this.fail();
      const point = Number.parseInt(hex, 16);
      if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) this.fail();
      value += String.fromCodePoint(point);
      this.at += count;
    }
    return this.fail();
  }
  private key(): string {
    this.space();
    if (this.text[this.at] === '"' || this.text[this.at] === "'")
      return this.string();
    const match = /^[A-Za-z0-9_-]+/.exec(this.text.slice(this.at));
    if (!match) return this.fail();
    this.at += match[0].length;
    return match[0];
  }
  private value(depth = 0): Value {
    if (depth > 32) return this.fail();
    this.space();
    const char = this.text[this.at];
    if (char === '"' || char === "'") return this.string();
    if (char === "[") {
      this.at++;
      const values: Value[] = [];
      this.space();
      if (this.text[this.at] === "]") {
        this.at++;
        return values;
      }
      while (true) {
        values.push(this.value(depth + 1));
        this.space();
        if (this.text[this.at] === "]") {
          this.at++;
          return values;
        }
        this.take(",");
        this.space();
        if (this.text[this.at] === "]") {
          this.at++;
          return values;
        }
      }
    }
    const token = /^[^\s,#\]]+/.exec(this.text.slice(this.at))?.[0];
    if (!token) return this.fail();
    this.at += token.length;
    if (token === "true" || token === "false") return token === "true";
    const integer = "(?:0|[1-9](?:_?[0-9])*)";
    const digits = "[0-9](?:_?[0-9])*";
    if (
      !new RegExp(
        `^[+-]?${integer}(?:\\.${digits})?(?:[eE][+-]?${digits})?$`,
      ).test(token)
    )
      return this.fail();
    const number = Number(token.replaceAll("_", ""));
    if (!Number.isFinite(number)) return this.fail();
    return number;
  }
  private done(): void {
    this.space();
    if (this.at !== this.text.length && this.text[this.at] !== "#") this.fail();
  }
  read(): { table: string[] } | { key: string; value: Value } | undefined {
    for (let i = 0; i < this.text.length; i++) {
      const code = this.text.charCodeAt(i);
      if ((code < 0x20 && code !== 0x09) || code === 0x7f) this.fail();
    }
    this.space();
    if (this.at === this.text.length || this.text[this.at] === "#")
      return undefined;
    if (this.text[this.at] === "[") {
      this.at++;
      const path = [this.key()];
      this.space();
      while (this.text[this.at] === ".") {
        this.at++;
        path.push(this.key());
        this.space();
      }
      this.take("]");
      this.done();
      return { table: path };
    }
    const key = this.key();
    this.take("=");
    const value = this.value();
    this.done();
    return { key, value };
  }
}

function tables(lines: string[]): Map<string, Table> {
  const id = (path: string[]) => JSON.stringify(path);
  const result = new Map<string, Table>();
  const nodes = new Map<string, "implicit" | "table" | "value">();
  let current: Table = { path: [], line: -1, values: new Map() };
  for (const [line, text] of lines.entries()) {
    const entry = new Line(text.replace(/\r?\n$/, ""), line).read();
    if (!entry) continue;
    if ("table" in entry) {
      const path = entry.table;
      for (let length = 1; length < path.length; length++) {
        const parent = id(path.slice(0, length));
        if (nodes.get(parent) === "value") refuse(line);
        if (!nodes.has(parent)) nodes.set(parent, "implicit");
      }
      const key = id(path);
      if (nodes.has(key) && nodes.get(key) !== "implicit") refuse(line);
      nodes.set(key, "table");
      current = { path, line, values: new Map() };
      result.set(key, current);
    } else {
      const key = id([...current.path, entry.key]);
      if (nodes.has(key)) refuse(line);
      nodes.set(key, "value");
      current.values.set(entry.key, { value: entry.value, line });
      // These would define the namespace as a scalar, rather than a table.
      if (
        (current.path.length === 0 && entry.key === "mcp_servers") ||
        (isDeepStrictEqual(current.path, ["mcp_servers"]) &&
          entry.key === "agenthead")
      )
        refuse(line);
    }
  }
  return result;
}

// JSON's string escaping is a subset of TOML basic-string escaping, except
// astral characters are written literally and no slash escape is produced.
export function codexConfig(
  before: string | undefined,
  root: string,
  remove: boolean,
  force = false,
  mcpCommand?: string,
): Decision | undefined {
  if (remove && before === undefined) return undefined;
  const block = (command: string) =>
    `[mcp_servers.agenthead]\ncommand = ${JSON.stringify(command)}\nargs = [${JSON.stringify(root)}]\n`;
  const launchCommand = mcpCommand ?? "agenthead-mcp";
  let created = block(launchCommand);
  const lines = before?.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const parsed = tables(lines);
  const existing = parsed.get(JSON.stringify(target));
  const children = [...parsed.values()].filter(
    (table) =>
      table.path.length > 2 &&
      isDeepStrictEqual(table.path.slice(0, 2), target),
  );
  if (!existing) {
    // A child table implicitly defines AgentHead too: never append over it.
    if (children.length > 0) refuse();
    return remove
      ? { leave: "unchanged" }
      : {
          write: (before ?? "") + (before?.length ? "\n" : "") + created,
          created,
        };
  }
  const command = existing.values.get("command")?.value;
  if (remove && isSetupMcpCommand(command)) created = block(command);
  const args = existing.values.get("args")?.value;
  const mentions = (v: Value | undefined) =>
    typeof v === "string" && v.includes("agenthead-mcp");
  const runsAgentHead =
    mentions(command) || (Array.isArray(args) && args.some(mentions));
  const matchesRoot = isDeepStrictEqual(args, [root]);
  if (runsAgentHead && !matchesRoot && !force) {
    const directory =
      Array.isArray(args) && args.length === 1 && typeof args[0] === "string"
        ? args[0]
        : "unknown: args are not a single directory";
    return {
      leave: "kept",
      note:
        `points at another directory (${directory}); ` +
        "risk: Codex may read or write another project's .agenthead/ store; " +
        (remove
          ? "run agenthead setup codex --remove --force to remove it"
          : "run agenthead setup codex --force to rewrite it for this project"),
    };
  }
  if (!remove) {
    if (!runsAgentHead) {
      throw new CommandError(
        `${file} already has a agenthead server that does not run agenthead-mcp; nothing was changed`,
      );
    }
    const repin =
      mcpCommand !== undefined &&
      isSetupMcpCommand(command) &&
      command !== mcpCommand &&
      existing.values.size === 2 &&
      children.length === 0;
    if ((!matchesRoot && force) || (matchesRoot && repin)) {
      // Replace the launch command and args together (including wrappers such
      // as npx), retaining other settings, child tables and unrelated bytes.
      const dropped = new Set(
        ["command", "args"].map((key) => existing.values.get(key)?.line),
      );
      const newline = lines[existing.line]!.endsWith("\r\n") ? "\r\n" : "\n";
      const after = lines
        .flatMap((line, index) =>
          index === existing.line
            ? [
                line.endsWith("\n") ? line : line + newline,
                `command = ${JSON.stringify(launchCommand)}${newline}args = [${JSON.stringify(root)}]${newline}`,
              ]
            : dropped.has(index)
              ? []
              : [line],
        )
        .join("");
      return { write: after, created };
    }
    return { leave: "unchanged" };
  }
  if (
    !(force && runsAgentHead) &&
    (children.length > 0 ||
      existing.values.size !== 2 ||
      !isSetupMcpCommand(command) ||
      !matchesRoot)
  ) {
    return {
      leave: "kept",
      note: "its agenthead server is not the one setup writes",
    };
  }
  // Restore the exact prefix when removing the block we appended, even if
  // that prefix had no final newline. Otherwise preserve every comment.
  if (before === created || before?.endsWith("\n" + created)) {
    return {
      write:
        before.slice(0, -created.length - (before === created ? 0 : 1)) ||
        undefined,
      created,
    };
  }
  const dropped = new Set(
    [existing, ...children].flatMap((table) => [
      table.line,
      ...[...table.values.values()].map((v) => v.line),
    ]),
  );
  const after = lines.filter((_, line) => !dropped.has(line)).join("");
  return { write: after.trim() ? after : undefined, created };
}
