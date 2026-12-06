import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { WorkspaceBoundary } from "@agenthead/core";
import { skill } from "./claude-code-skill.js";
import { codexConfig } from "./setup-toml.js";
import { cursorRule, editAgents } from "./setup-instructions.js";
import { previousGuidanceHashes } from "./setup-guidance-hashes.js";
import { isSetupMcpCommand } from "./mcp-command.js";
import {
  CommandError,
  UsageError,
  emit,
  parse,
  type Context,
} from "./context.js";

import { codexHome, codexTrust, trustInstruction } from "./codex-trust.js";
import { confirmSetup } from "./setup-consent.js";

type Json = null | boolean | number | string | Json[] | JsonObject;
interface JsonObject {
  [key: string]: Json;
}

export const mcpFile = ".mcp.json";
export const settingsFile = join(".claude", "settings.json");
export const skillFile = join(".claude", "skills", "agenthead", "SKILL.md");

const serverName = "agenthead";
// With '.', agenthead-mcp finds the nearest .agenthead within the Git boundary.
const server = { command: "agenthead-mcp", args: ["."] };

// Bash failures arrive as PostToolUseFailure, and failing output is evidence too.
const hooks = [
  {
    event: "PostToolUse",
    matcher: "Bash",
    command: "agenthead hook post-tool",
  },
  {
    event: "PostToolUseFailure",
    matcher: "Bash",
    command: "agenthead hook post-tool",
  },
  { event: "Stop", command: "agenthead hook stop" },
] as const;
const hookTimeout = 30;

type Action =
  "created" | "updated" | "upgraded" | "deleted" | "unchanged" | "kept";

export interface FileResult {
  file: string;
  action: Action;
  backup?: string;
  note?: string;
}

interface Change {
  path: string;
  backupPath: string;
  /** The file's text now; undefined when it does not exist. */
  before: string | undefined;
  /** The text to write; undefined deletes the file. */
  after: string | undefined;
  /** Save `before` to the backup path first. */
  backup: boolean;
  result: FileResult;
}

/**
 * Write the file (undefined deletes it), or leave it and say why. `created`
 * is what setup writes into a new file: deleting exactly that needs no backup.
 */
export type Decision =
  | { write: string | undefined; created: string; upgraded?: true }
  | { leave: "unchanged" | "kept"; note?: string };

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptional(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function parseConfig(file: string, text: string): JsonObject {
  let value: Json;
  try {
    value = JSON.parse(text) as Json;
  } catch (error) {
    // Report only where: the parser's message can quote the file, secrets included.
    const at = /\b(?:line \d+ column \d+|position \d+)/.exec(
      (error as Error).message,
    )?.[0];
    throw new CommandError(
      `${file} is not valid JSON${at ? ` (at ${at})` : ""}; nothing was changed`,
    );
  }
  if (!isObject(value)) {
    throw new CommandError(
      `${file} does not hold a JSON object; nothing was changed`,
    );
  }
  return value;
}

/** The object at `key`, created when missing. Anything else there is refused. */
function objectField(config: JsonObject, key: string, file: string) {
  if (!Object.hasOwn(config, key)) config[key] = {};
  const value = config[key];
  if (!isObject(value)) {
    throw new CommandError(
      `${file}: "${key}" is not an object; nothing was changed`,
    );
  }
  return value;
}

/** A server that runs agenthead-mcp, whoever wrote it: setup leaves it alone. */
function isAgentHeadServer(entry: Json | undefined): boolean {
  if (!isObject(entry)) return false;
  const mentions = (value: Json | undefined) =>
    typeof value === "string" && value.includes("agenthead-mcp");
  return (
    mentions(entry.command) ||
    (Array.isArray(entry.args) && entry.args.some(mentions))
  );
}

function addServer(
  config: JsonObject,
  file = mcpFile,
  entry = server,
  pinCommand = false,
): boolean {
  const servers = objectField(config, "mcpServers", file);
  if (Object.hasOwn(servers, serverName)) {
    const existing = servers[serverName];
    if (isAgentHeadServer(existing)) {
      if (
        pinCommand &&
        isObject(existing) &&
        isSetupMcpCommand(existing.command) &&
        existing.command !== entry.command &&
        isDeepStrictEqual({ ...existing, command: entry.command }, entry)
      ) {
        servers[serverName] = structuredClone(entry);
        return true;
      }
      return false;
    }
    throw new CommandError(
      `${file} already has a "${serverName}" server that does not run agenthead-mcp; ` +
        "rename or remove it, then run again. Nothing was changed",
    );
  }
  servers[serverName] = structuredClone(entry);
  return true;
}

function removeServer(
  config: JsonObject,
  notes: string[],
  file = mcpFile,
  entry = server,
): boolean {
  // Validate the field on removal too, before planning any writes.
  if (Object.hasOwn(config, "mcpServers"))
    objectField(config, "mcpServers", file);
  const servers = config["mcpServers"];
  if (!isObject(servers) || !Object.hasOwn(servers, serverName)) return false;
  // Only the exact entry setup writes: anything else may be someone's own.
  const existing = servers[serverName];
  if (
    !isObject(existing) ||
    !isSetupMcpCommand(existing.command) ||
    !isDeepStrictEqual({ ...existing, command: entry.command }, entry)
  ) {
    notes.push(`its "${serverName}" server is not the one setup writes`);
    return false;
  }
  delete servers[serverName];
  if (Object.keys(servers).length === 0) delete config["mcpServers"];
  return true;
}

/** A handler this command wrote, possibly with arguments added since. */
function isAgentHeadHandler(handler: Json, command: string): boolean {
  if (!isObject(handler) || typeof handler.command !== "string") return false;
  const text = handler.command.trim();
  return text === command || text.startsWith(command + " ");
}

function handlers(group: Json): Json[] | undefined {
  return isObject(group) && Array.isArray(group.hooks)
    ? group.hooks
    : undefined;
}

function addHooks(config: JsonObject): boolean {
  const events = objectField(config, "hooks", settingsFile);
  let changed = false;
  for (const hook of hooks) {
    if (!Object.hasOwn(events, hook.event)) events[hook.event] = [];
    const groups = events[hook.event];
    if (!Array.isArray(groups)) {
      throw new CommandError(
        `${settingsFile}: "hooks.${hook.event}" is not an array; nothing was changed`,
      );
    }
    const present = groups.some((group) =>
      handlers(group)?.some((handler) =>
        isAgentHeadHandler(handler, hook.command),
      ),
    );
    if (present) continue;
    groups.push({
      ...("matcher" in hook ? { matcher: hook.matcher } : {}),
      hooks: [{ type: "command", command: hook.command, timeout: hookTimeout }],
    });
    changed = true;
  }
  return changed;
}

function removeHooks(config: JsonObject): boolean {
  const events = config["hooks"];
  if (!isObject(events)) return false;
  let changed = false;
  for (const hook of hooks) {
    const groups = events[hook.event];
    if (!Object.hasOwn(events, hook.event) || !Array.isArray(groups)) continue;
    let removed = false;
    const kept = groups.filter((group) => {
      const list = handlers(group);
      const rest = list?.filter(
        (h) => !isObject(h) || h.command !== hook.command,
      );
      if (!list || !rest || rest.length === list.length) return true;
      removed = true;
      (group as JsonObject).hooks = rest;
      return rest.length > 0;
    });
    if (!removed) continue;
    changed = true;
    if (kept.length === 0) delete events[hook.event];
    else events[hook.event] = kept;
  }
  if (changed && Object.keys(events).length === 0) delete config["hooks"];
  return changed;
}

const toolPermission = "mcp__agenthead__*";
function editPermissions(config: JsonObject, remove: boolean): boolean {
  if (remove && !Object.hasOwn(config, "permissions")) return false;
  const permissions = objectField(config, "permissions", settingsFile);
  if (!Object.hasOwn(permissions, "allow")) {
    if (remove) return false;
    permissions.allow = [];
  }
  const allow = permissions.allow;
  if (
    !Array.isArray(allow) ||
    !allow.every((entry) => typeof entry === "string")
  )
    throw new CommandError(
      `${settingsFile}: "permissions.allow" is not a string array; nothing was changed`,
    );
  if (remove) {
    if (!allow.includes(toolPermission)) return false;
    permissions.allow = allow.filter((entry) => entry !== toolPermission);
    if (permissions.allow.length === 0) delete permissions.allow;
    if (Object.keys(permissions).length === 0) delete config.permissions;
    return true;
  }
  if (allow.includes(toolPermission)) return false;
  allow.push(toolPermission);
  return true;
}

function serialize(config: JsonObject): string | undefined {
  // Everything left was ours, so the file goes rather than staying as {}.
  return Object.keys(config).length === 0
    ? undefined
    : JSON.stringify(config, null, 2) + "\n";
}

/**
 * Write through a temporary file and a rename, so a reader never sees half a
 * file. The file gets the permissions of `modeFrom`, if that exists.
 */
function writeAtomic(path: string, text: string, modeFrom = path): void {
  mkdirSync(dirname(path), { recursive: true });
  const mode = lstatSync(modeFrom, { throwIfNoEntry: false })?.mode;
  const temporary = join(
    dirname(path),
    `.${basename(path)}.${randomUUID()}.tmp`,
  );
  // "wx" refuses an existing file or link at the temporary name.
  const fd = openSync(temporary, "wx", 0o666);
  try {
    try {
      if (mode !== undefined) fchmodSync(fd, mode & 0o777);
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** Remove the now empty directories that held `file`, deepest first. */
function pruneEmpty(root: string, file: string): void {
  for (let dir = dirname(file); dir !== "."; dir = dirname(dir)) {
    try {
      rmdirSync(join(root, dir));
    } catch {
      return; // Not empty, or already gone: leave it and its parents.
    }
  }
}

const describeAction: Record<Action, string> = {
  created: "created",
  updated: "updated",
  upgraded: "upgraded",
  deleted: "deleted",
  unchanged: "unchanged",
  kept: "left as it is",
};

function ignoreRule(before: string | undefined): Decision {
  if (
    before
      ?.split(/\r?\n/)
      .some((line) => /^(?:\/)?\.agenthead\/?$/.test(line.trim()))
  )
    return { leave: "unchanged" };
  return {
    write:
      (before ?? "") +
      (before && !before.endsWith("\n") ? "\n" : "") +
      ".agenthead/\n",
    created: ".agenthead/\n",
  };
}

/** Auto setup may have no clients but still initialize a local store. */
export function setupIgnore(root: string, dryRun: boolean): FileResult {
  const boundary = new WorkspaceBoundary(root);
  const path = boundary.resolveStorage(".gitignore");
  const backup = boundary.resolveStorage(".gitignore.bak");
  for (const file of [path, backup]) {
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (info && !info.isFile())
      throw new CommandError(
        ".gitignore or its backup is not a regular file; nothing was changed",
      );
  }
  const before = readOptional(path);
  const decision = ignoreRule(before);
  if ("leave" in decision)
    return { file: ".gitignore", action: decision.leave };
  const result: FileResult = {
    file: ".gitignore",
    action: before === undefined ? "created" : "updated",
  };
  if (before !== undefined) {
    result.backup = ".gitignore.bak";
    if (!dryRun && !lstatSync(backup, { throwIfNoEntry: false }))
      writeAtomic(backup, before, path);
  }
  if (!dryRun) writeAtomic(path, decision.write!);
  return result;
}

export async function setup(
  args: string[],
  ctx: Context,
): Promise<void | number> {
  const { values, positionals } = parse(args, {
    hooks: { type: "boolean" },
    global: { type: "boolean" },
    yes: { type: "boolean" },
    purge: { type: "boolean" },
    remove: { type: "boolean" },
    force: { type: "boolean" },
    "dry-run": { type: "boolean" },
  });
  const [target, ...extra] = positionals;
  if (
    !target ||
    !["auto", "claude-code", "codex", "cursor", "generic"].includes(target) ||
    extra.length > 0
  ) {
    throw new UsageError(
      "agenthead setup takes one target: auto, claude-code, codex, cursor or generic",
    );
  }
  if (values.hooks && target !== "claude-code") {
    throw new UsageError("--hooks is only supported for setup claude-code");
  }
  if (values.force && target !== "codex") {
    throw new UsageError("--force is only supported for setup codex");
  }
  if ((values.global || values.yes) && target !== "codex")
    throw new UsageError(
      "--global and --yes are only supported for setup codex",
    );
  if (values.yes && !values.global)
    throw new UsageError("--yes requires --global");
  if (values.purge && (target !== "auto" || !values.remove))
    throw new UsageError("--purge requires setup auto --remove");
  if (target === "auto") {
    const { setupAuto } = await import("./setup-auto-command.js");
    return setupAuto(ctx, {
      dryRun: values["dry-run"] === true,
      remove: values.remove === true,
      json: values.json === true,
      purge: values.purge === true,
    });
  }
  const remove = values.remove === true;
  // Every path is checked before anything is written: none may leave the
  // project or pass through a symbolic link, the backups included.
  const boundary = new WorkspaceBoundary(ctx.cwd);
  const launch = {
    command: ctx.mcpCommand ?? server.command,
    args: server.args,
  };
  const projectServer = { command: "agenthead-mcp", args: [boundary.root] };
  if (target === "generic") {
    // A pasteable configuration only: no files or backups, even with --remove.
    if (remove) emit(ctx, values.json, { files: [] }, "Nothing to remove.");
    else
      emit(
        ctx,
        values.json,
        { mcpServers: { agenthead: projectServer } },
        JSON.stringify({ mcpServers: { agenthead: projectServer } }, null, 2),
      );
    return;
  }
  const results: FileResult[] = [];
  const changes: Change[] = [];

  /** Read a file, decide what to do with it, and queue the change. */
  const plan = (
    file: string,
    decide: (before: string | undefined) => Decision | undefined,
    fileBoundary = boundary,
  ) => {
    const path = fileBoundary.resolveStorage(file);
    const backupPath = fileBoundary.resolveStorage(file + ".bak");
    for (const candidate of [path, backupPath]) {
      const info = lstatSync(candidate, { throwIfNoEntry: false });
      if (info && !info.isFile()) {
        throw new CommandError(
          `${file} or its backup is not a regular file; nothing was changed`,
        );
      }
    }
    const before = readOptional(path);
    const decision = decide(before);
    if (decision === undefined) return; // Absent and nothing to add.
    if ("leave" in decision) {
      const { leave: action, note } = decision;
      results.push(note ? { file, action, note } : { file, action });
      return;
    }
    const { write: after, created, upgraded } = decision;
    // A file setup created and nothing else touched holds nothing to back up.
    const backup =
      before !== undefined && (after !== undefined || before !== created);
    const result: FileResult = {
      file,
      action:
        after === undefined
          ? "deleted"
          : before === undefined
            ? "created"
            : upgraded
              ? "upgraded"
              : "updated",
    };
    results.push(result);
    changes.push({ path, backupPath, before, after, backup, result });
  };

  const editJson =
    (
      file: string,
      add: (config: JsonObject) => boolean,
      drop: (config: JsonObject, notes: string[]) => boolean,
    ) =>
    (before: string | undefined): Decision | undefined => {
      if (remove && before === undefined) return undefined;
      const config = before === undefined ? {} : parseConfig(file, before);
      const notes: string[] = [];
      if (remove ? drop(config, notes) : add(config)) {
        const fresh: JsonObject = {};
        add(fresh);
        const permissionOnly: JsonObject = {};
        if (file === settingsFile) editPermissions(permissionOnly, false);
        const created =
          remove && before !== undefined && before === serialize(permissionOnly)
            ? before
            : serialize(fresh)!;
        return { write: serialize(config), created };
      }
      return notes.length > 0
        ? { leave: "kept", note: notes.join("; ") }
        : { leave: "unchanged" };
    };

  const editOwned =
    (text: string, previousHashes: readonly string[]) =>
    (before: string | undefined): Decision | undefined => {
      if (before === undefined) {
        return remove ? undefined : { write: text, created: text };
      }
      if (before === text) {
        return remove
          ? { write: undefined, created: text }
          : { leave: "unchanged" };
      }
      if (
        previousHashes.includes(
          createHash("sha256").update(before).digest("hex"),
        )
      ) {
        return remove
          ? { write: undefined, created: before }
          : { write: text, created: text, upgraded: true };
      }
      return {
        leave: "kept",
        note: remove
          ? "it has local changes"
          : "it has local changes; delete it and run again to replace it",
      };
    };

  if (target === "claude-code") {
    plan(
      mcpFile,
      editJson(
        mcpFile,
        (config) =>
          addServer(config, mcpFile, launch, ctx.mcpCommand !== undefined),
        (config, notes) => removeServer(config, notes, mcpFile, launch),
      ),
    );
    plan(skillFile, editOwned(skill, previousGuidanceHashes.skill));
    plan(
      settingsFile,
      editJson(
        settingsFile,
        (config) => {
          const permission = editPermissions(config, false);
          const hook = values.hooks || remove ? addHooks(config) : false;
          return permission || hook;
        },
        (config) => {
          const permission = editPermissions(config, true);
          const hook = removeHooks(config);
          return permission || hook;
        },
      ),
    );
  } else if (target === "codex") {
    if (
      values.global &&
      !values["dry-run"] &&
      !values.yes &&
      !(await confirmSetup(
        ctx,
        `Modify ${join(codexHome(), "config.toml")} for ${boundary.root}?`,
      ))
    )
      throw new CommandError(
        "Global config unchanged; confirm in a TTY or pass --global --yes for explicit consent",
      );
    let globalAncestor = codexHome();
    while (!existsSync(globalAncestor))
      globalAncestor = dirname(globalAncestor);
    const configBoundary = values.global
      ? new WorkspaceBoundary(globalAncestor)
      : boundary;
    plan(
      values.global ? join(codexHome(), "config.toml") : ".codex/config.toml",
      (before) =>
        codexConfig(
          before,
          boundary.root,
          remove,
          values.force === true,
          ctx.mcpCommand,
        ),
      configBoundary,
    );
    plan("AGENTS.md", (before) => editAgents(before, remove));
  } else {
    const file = ".cursor/mcp.json";
    // Cursor resolves this to the project containing .cursor/mcp.json, so a
    // committed config also serves the right store in a clone or worktree.
    const cursorServer = {
      command: launch.command,
      args: ["${workspaceFolder}"],
    };
    plan(
      file,
      editJson(
        file,
        (config) =>
          addServer(config, file, cursorServer, ctx.mcpCommand !== undefined),
        (config, notes) => removeServer(config, notes, file, cursorServer),
      ),
    );
    plan(
      ".cursor/rules/agenthead.mdc",
      editOwned(cursorRule, previousGuidanceHashes.cursorRule),
    );
  }

  if (!remove) plan(".gitignore", ignoreRule);

  const keptBackups = new Set<FileResult>();
  for (const { path, backupPath, before, after, backup, result } of changes) {
    // Keep the first backup, including across upgrades and removal, so the
    // user's original bytes survive. Every backup path was preflighted above.
    if (backup) {
      if (!lstatSync(backupPath, { throwIfNoEntry: false })) {
        if (!values["dry-run"]) writeAtomic(backupPath, before!, path);
      } else keptBackups.add(result);
      result.backup = result.file + ".bak";
    }
    if (values["dry-run"]) continue;
    if (after === undefined) {
      rmSync(path);
      if (!values.global) pruneEmpty(boundary.root, result.file);
      continue;
    }
    writeAtomic(path, after);
  }

  const lines = results.map(
    (r) =>
      (target === "codex" && r.action === "kept"
        ? `${r.file}: kept: ${r.note}`
        : `${r.file}: ${describeAction[r.action]}` +
          (r.note ? ` (${r.note})` : "")) +
      (r.backup
        ? keptBackups.has(r)
          ? `; existing backup kept at ${r.backup}`
          : `; original version saved as ${r.backup}`
        : ""),
  );
  if (remove && lines.length === 0) lines.push("Nothing to remove.");
  if (!remove) {
    lines.push(
      target === "claude-code"
        ? "Next: start Claude Code here, approve the agenthead server, and run /mcp to see its tools."
        : target === "codex"
          ? values.global
            ? "Next: run codex mcp list to check the user-level agenthead server pinned to this project."
            : "Next: trust this project in Codex, then run codex mcp list to check the agenthead server."
          : "Next: open this project in Cursor and enable the agenthead server in MCP settings.",
    );
  }
  const nextSteps =
    !remove &&
    target === "codex" &&
    !values.global &&
    codexTrust(boundary.root) !== true
      ? [trustInstruction(boundary.root)]
      : [];
  lines.push(...nextSteps);
  emit(
    ctx,
    values.json,
    {
      files: results,
      nextSteps,
      ...(values["dry-run"] ? { dryRun: true } : {}),
    },
    (values["dry-run"] ? "Dry run; planned changes:\n" : "") + lines.join("\n"),
  );
}
