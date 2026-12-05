import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, extname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  ClaudeAgentAdapter,
  CodexAgentAdapter,
  CursorAgentAdapter,
  type AgentAdapter,
} from "./adapters.js";
import { credentials } from "./codex-auth.js";

export const agentRegistry = [
  {
    id: "claude",
    name: "Claude Code",
    binary: "claude",
    create: () => new ClaudeAgentAdapter(),
  },
  {
    id: "codex",
    name: "Codex CLI",
    binary: "codex",
    create: () => new CodexAgentAdapter(),
  },
  {
    id: "cursor",
    name: "Cursor CLI",
    binary: "cursor-agent",
    create: () => new CursorAgentAdapter(),
  },
] as const satisfies readonly {
  id: string;
  name: string;
  binary: string;
  create(): AgentAdapter;
}[];

export interface AgentStatus {
  id: string;
  name: string;
  binary: string | null;
  installed: boolean;
  /** Local credentials or CLI auth status; null when login cannot be determined. */
  loggedIn: boolean | null;
  status: "available" | "not-installed" | "login-required" | "auth-unknown";
}
export interface DiscoveryOptions {
  env?: Readonly<NodeJS.ProcessEnv>;
  cwd?: string;
}

/** Find an executable file without starting it. */
export async function findBinary(
  binary: string,
  env: Readonly<NodeJS.ProcessEnv>,
  cwd = process.cwd(),
): Promise<string | undefined> {
  const paths =
    isAbsolute(binary) || /[/\\]/.test(binary)
      ? [resolve(cwd, binary)]
      : (env.PATH ?? "")
          .split(delimiter)
          .filter(Boolean)
          .map((directory) => resolve(cwd, directory, binary));
  const extensions =
    process.platform === "win32"
      ? extname(binary)
        ? [""]
        : (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)
      : [""];
  for (const path of paths)
    for (const extension of extensions) {
      const candidate = path + extension;
      try {
        await access(candidate, constants.X_OK);
        if ((await stat(candidate)).isFile()) return candidate;
      } catch {
        /* Keep searching PATH. */
      }
    }
  return undefined;
}

async function hasCredentials(file: string): Promise<boolean> {
  try {
    // Read only small credential/config files, never emit their contents.
    if ((await stat(file)).size > 1024 * 1024) return false;
    return credentials(JSON.parse(await readFile(file, "utf8"))).length > 0;
  } catch {
    return false;
  }
}

async function usesCodexOsStore(home: string): Promise<boolean> {
  try {
    const file = join(home, "config.toml");
    if ((await stat(file)).size > 1024 * 1024) return false;
    // This setting is a top-level TOML key, not a profile/table setting.
    const topLevel = (await readFile(file, "utf8")).split(/^\s*\[/m)[0]!;
    return /^\s*cli_auth_credentials_store\s*=\s*(?:"(?:keyring|auto)"|'(?:keyring|auto)')\s*(?:#.*)?$/m.test(
      topLevel,
    );
  } catch {
    return false;
  }
}

const exec = promisify(execFile);

async function claudeLoggedIn(
  binary: string,
  env: Readonly<NodeJS.ProcessEnv>,
  cwd: string,
): Promise<boolean | null> {
  try {
    const { stdout } = await exec(binary, ["auth", "status", "--json"], {
      env,
      cwd,
      timeout: 2000,
      killSignal: "SIGKILL",
      maxBuffer: 64 * 1024,
      encoding: "utf8",
    });
    const status: unknown = JSON.parse(stdout);
    return status !== null &&
      typeof status === "object" &&
      "loggedIn" in status &&
      typeof status.loggedIn === "boolean"
      ? status.loggedIn
      : null;
  } catch {
    // Older CLIs, inaccessible keychains and timeouts leave auth undetermined.
    return null;
  }
}

/** Discover local credentials, probing Claude's OS-backed auth when needed. */
export async function discoverAgents({
  env = process.env,
  cwd = process.cwd(),
}: DiscoveryOptions = {}): Promise<AgentStatus[]> {
  const home = env.HOME || env.USERPROFILE || homedir();
  return Promise.all(
    agentRegistry.map(async (agent): Promise<AgentStatus> => {
      const binary = await findBinary(agent.binary, env, cwd);
      if (!binary)
        return {
          id: agent.id,
          name: agent.name,
          binary: null,
          installed: false,
          loggedIn: null,
          status: "not-installed",
        };
      let loggedIn: boolean | null;
      if (agent.id === "codex") {
        const codexHome = env.CODEX_HOME || join(home, ".codex");
        loggedIn =
          !!env.CODEX_API_KEY?.trim() ||
          (await hasCredentials(join(codexHome, "auth.json")));
        if (
          !loggedIn &&
          (env.OPENAI_API_KEY?.trim() || (await usesCodexOsStore(codexHome)))
        )
          loggedIn = null;
      } else if (agent.id === "claude") {
        loggedIn =
          !!(
            env.CLAUDE_CODE_OAUTH_TOKEN?.trim() ||
            env.ANTHROPIC_API_KEY?.trim() ||
            env.ANTHROPIC_AUTH_TOKEN?.trim()
          ) ||
          (await hasCredentials(
            join(
              env.CLAUDE_CONFIG_DIR || join(home, ".claude"),
              ".credentials.json",
            ),
          )) ||
          (await claudeLoggedIn(binary, env, cwd));
      } else {
        loggedIn =
          !!env.CURSOR_API_KEY?.trim() ||
          (await hasCredentials(join(home, ".cursor", "cli-config.json"))) ||
          (await hasCredentials(
            join(
              env.XDG_CONFIG_HOME || join(home, ".config"),
              "cursor",
              "cli-config.json",
            ),
          )) ||
          null;
      }
      return {
        id: agent.id,
        name: agent.name,
        binary,
        installed: true,
        loggedIn,
        status: loggedIn
          ? "available"
          : loggedIn === false
            ? "login-required"
            : "auth-unknown",
      };
    }),
  );
}
