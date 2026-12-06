import { basename, isAbsolute } from "node:path";

/** Only direct launches that setup can produce, never wrappers or extra args. */
export function isSetupMcpCommand(command: unknown): command is string {
  return (
    typeof command === "string" &&
    (command === "agenthead-mcp" ||
      (isAbsolute(command) &&
        /^agenthead-mcp(?:\.(?:cmd|exe|js))?$/.test(basename(command))))
  );
}
