import {
  chmod,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { object } from "./usage.js";

/** Collect literal credentials as well as using core's pattern-based scrubber. */
export function credentials(value: unknown): string[] {
  const fields = object(value);
  if (!fields) return [];
  return Object.entries(fields).flatMap(([key, value]) =>
    typeof value === "string" && /token|key|secret|password/i.test(key)
      ? [value].filter(Boolean)
      : credentials(value),
  );
}

/** Observe file-backed credentials for redaction without changing the real home. */
export async function readCodexCredentials(
  env: Readonly<NodeJS.ProcessEnv>,
): Promise<string[]> {
  try {
    const source = join(
      env.CODEX_HOME || join(env.HOME || homedir(), ".codex"),
      "auth.json",
    );
    return credentials(JSON.parse(await readFile(source, "utf8")));
  } catch {
    // Keyring, API-key and logged-out users need not have a readable auth.json.
    return [];
  }
}

/** A rotated refresh token must survive removal of the isolated CODEX_HOME. */
export async function preserveAuth(
  source: string,
  copy: string,
  original: Buffer,
  mode: number,
): Promise<string[]> {
  const updated = await readFile(copy).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!updated || updated.equals(original)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(updated.toString("utf8"));
  } catch {
    // Never replace working credentials with a partial or malformed write.
    return [];
  }
  const staging = await mkdtemp(join(dirname(source), ".codex-auth-"));
  try {
    const file = join(staging, "auth.json");
    await writeFile(file, updated, { mode });
    // writeFile's mode is affected by umask; preserve the source's exact mode.
    await chmod(file, mode);
    await rename(file, source);
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 10 });
  }
  return credentials(parsed);
}

/** Opt into isolation by copying only the login; bench explicitly uses this. */
export async function copyCodexAuth(
  home: string,
  env: Readonly<NodeJS.ProcessEnv>,
) {
  const source = join(
    env.CODEX_HOME || join(env.HOME || homedir(), ".codex"),
    "auth.json",
  );
  const copy = join(home, "auth.json");
  const auth = await readFile(source);
  const mode = (await stat(source)).mode & 0o777;
  const secrets = credentials(JSON.parse(auth.toString("utf8")));
  await writeFile(copy, auth, { mode: 0o600, flag: "wx" });
  const isolated: NodeJS.ProcessEnv = { ...env, CODEX_HOME: home };
  for (const name of [
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
    "ANTHROPIC_API_KEY",
    "DEVIN_API_KEY",
    "CURSOR_API_KEY",
    "PWD",
    "OLDPWD",
    "INIT_CWD",
    "_",
  ])
    delete isolated[name];
  return {
    env: isolated,
    secrets,
    preserve: async () => {
      secrets.push(...(await preserveAuth(source, copy, auth, mode)));
    },
  };
}
