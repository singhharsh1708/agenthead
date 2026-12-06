import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { binaryCandidates, environmentValue } from "./binary-candidates.js";

function assertSingleLine(value: string): void {
  // cmd treats line breaks as command separators; NUL cannot be passed to spawn.
  if (/[\r\n\0]/.test(value))
    throw new Error(
      "Windows batch commands and arguments must not contain line breaks or NUL",
    );
}

// Carets do not prevent %VAR% expansion. Interrupt it using an empty substring
// of cmd's dynamic CD variable (requires /e:on). Delayed expansion is disabled.
const literalPercent = (value: string) => value.replaceAll("%", "%%cd:~,%");

/** Recognize npm's Node shim and bypass cmd entirely, including for multiline argv. */
function nodeShimScript(command: string): string | undefined {
  try {
    if (statSync(command).size > 64 * 1024) return undefined;
    const target =
      /(?:"%_prog%"|"?node(?:\.exe)?"?|"[^"\r\n]*[\\/]node\.exe")\s+"%dp0%[\\/]([^"\r\n]+\.[cm]?js)"\s+%\*(?:\r?\n|$)/i.exec(
        readFileSync(command, "utf8"),
      )?.[1];
    if (!target) return undefined;
    const script = resolve(dirname(command), target.replaceAll("\\", "/"));
    return statSync(script).isFile() ? script : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Quote for a batch file forwarding %*: keep quotes balanced through both parses.
 * Uses Rust's batch argv rules (including its percent-expansion defense):
 * https://github.com/rust-lang/rust/blob/master/library/std/src/sys/args/windows.rs
 */
export function quoteBatchArgument(value: string): string {
  assertSingleLine(value);
  let result = '"';
  let slashes = 0;
  for (const character of value) {
    if (character === "\\") {
      slashes++;
      continue;
    }
    result += "\\".repeat(character === '"' ? slashes * 2 : slashes);
    result += character === '"' ? '""' : character;
    slashes = 0;
  }
  return literalPercent(result + "\\".repeat(slashes * 2) + '"');
}

/** Resolve Windows PATH shims before spawning; never enable Node's shell option. */
export function agentLaunch(
  binary: string,
  args: readonly string[],
  env: Readonly<NodeJS.ProcessEnv>,
  cwd: string,
): {
  command: string;
  args: string[];
  options: { windowsVerbatimArguments?: boolean };
} {
  if (process.platform !== "win32")
    return { command: binary, args: [...args], options: {} };
  let command = binary;
  for (const candidate of binaryCandidates(binary, env, cwd)) {
    try {
      accessSync(candidate, constants.X_OK);
      if (!statSync(candidate).isFile()) continue;
      command = candidate;
      break;
    } catch {
      // Keep searching PATH.
    }
  }
  if (!/\.(?:cmd|bat)[.\s]*$/i.test(command))
    return { command, args: [...args], options: {} };
  const script = nodeShimScript(command);
  if (script)
    return { command: process.execPath, args: [script, ...args], options: {} };
  assertSingleLine(command);
  if (command.includes('"'))
    throw new Error("Invalid Windows batch command path");
  const line = [
    `"${literalPercent(command)}"`,
    ...args.map(quoteBatchArgument),
  ].join(" ");
  return {
    command: join(
      environmentValue(env, "SystemRoot") || "C:\\Windows",
      "System32",
      "cmd.exe",
    ),
    args: ["/d", "/e:on", "/v:off", "/s", "/c", `"${line}"`],
    options: { windowsVerbatimArguments: true },
  };
}
