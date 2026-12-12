import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { killProcessGroup } from "@agenthead/conductor";
import { version } from "./version.js";

export interface McpLaunch {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  globalConfig?: boolean;
}

/** npm's Windows shims need cmd.exe; resolve their declared JS bin instead of using a shell. */
function probeLaunch(launch: McpLaunch, cwd: string): McpLaunch {
  if (!/\.(?:cmd|bat)$/i.test(launch.command)) return launch;
  try {
    const name = basename(launch.command).replace(/\.(?:cmd|bat)$/i, "");
    const packageName =
      name === "agenthead"
        ? "@agenthead/cli"
        : name === "agenthead-mcp"
          ? "@agenthead/mcp"
          : undefined;
    if (!packageName) throw new Error();
    const shim = resolve(cwd, launch.command);
    const text = readFileSync(shim, "utf8");
    const target = /"%dp0%[\\/]([^"\r\n]+\.js)"\s+%\*/i.exec(text)?.[1];
    if (!target) throw new Error();
    const script = resolve(dirname(shim), target.replaceAll("\\", "/"));
    const packageRoot = dirname(dirname(script));
    const manifest = JSON.parse(
      readFileSync(join(packageRoot, "package.json"), "utf8"),
    ) as { name: string; bin: Record<string, string> };
    if (
      manifest.name !== packageName ||
      typeof manifest.bin?.[name] !== "string" ||
      resolve(packageRoot, manifest.bin[name]) !== script
    )
      throw new Error();
    const localNode = join(dirname(shim), "node.exe");
    return {
      ...launch,
      command: statSync(localNode, { throwIfNoEntry: false })?.isFile()
        ? localNode
        : "node",
      args: [script, ...launch.args],
    };
  } catch {
    throw new Error(
      "Cannot resolve npm launcher; reinstall the matching CLI/MCP tarballs",
    );
  }
}

/** Bounded stdio probes. Never echo server output: it may contain credentials. */
export function probeProcess(
  launch: McpLaunch,
  cwd: string,
  mode: "version" | "mcp",
  timeoutMs = 5000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const executable = probeLaunch(launch, cwd);
    const child = spawn(executable.command, executable.args, {
      cwd,
      env: { ...process.env, ...launch.env, AGENTHEAD_LSP: "off" },
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    let settled = false;
    let output = "";
    let bytes = 0;
    let stage = "initialize";
    const finish = (error?: string, value = "") => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.destroy();
      killProcessGroup(child);
      // Wait for the child and its pipes to close before returning to the caller.
      child.once("close", () =>
        error ? reject(new Error(error)) : resolve(value),
      );
    };
    const timer = setTimeout(
      () => finish(`${mode} probe timed out`),
      timeoutMs,
    );
    child.on("error", () => finish(`${mode} executable could not start`));
    child.stdin.on("error", () => finish(`${mode} stdin closed`));
    child.stderr.on("data", () => {
      /* Drain, never disclose. */
    });
    child.on("close", () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        if (
          mode === "version" &&
          child.exitCode === 0 &&
          /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?\s*$/.test(output)
        )
          resolve(output.trim());
        else
          reject(new Error(`${mode} process exited before a valid response`));
      }
    });
    const send = (value: unknown) =>
      child.stdin.write(JSON.stringify(value) + "\n");
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > 1024 * 1024) return finish(`${mode} output exceeded 1 MiB`);
      output += chunk;
      if (mode === "version") return;
      let newline: number;
      while (!settled && (newline = output.indexOf("\n")) >= 0) {
        const line = output.slice(0, newline);
        output = output.slice(newline + 1);
        try {
          const message = JSON.parse(line) as Record<string, unknown>;
          if (message.jsonrpc !== "2.0") throw new Error();
          if (message.id !== (stage === "initialize" ? 1 : 2)) continue;
          const result = message.result as Record<string, unknown> | undefined;
          if (message.error || !result || typeof result !== "object")
            throw new Error();
          if (stage === "initialize") {
            const info = result.serverInfo as
              Record<string, unknown> | undefined;
            if (
              !info ||
              info.name !== "agenthead" ||
              info.version !== version ||
              result.protocolVersion !== "2024-11-05" ||
              !result.capabilities ||
              typeof result.capabilities !== "object"
            )
              throw new Error();
            stage = "tools/list";
            send({ jsonrpc: "2.0", method: "notifications/initialized" });
            send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
          } else {
            const tools = result.tools;
            if (
              !Array.isArray(tools) ||
              !["pack", "search"].every((name) =>
                tools.some((tool: { name?: string }) => tool?.name === name),
              )
            )
              throw new Error();
            finish(undefined, "initialize and tools/list succeeded");
          }
        } catch {
          finish(`Invalid MCP ${stage} response`);
        }
      }
    });
    if (mode === "version") child.stdin.end();
    else
      send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "agenthead-doctor", version: "1" },
        },
      });
  });
}
