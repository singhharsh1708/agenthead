import { chmodSync, copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

// npm runs prepack in the workspace directory. Ship the repository's license
// alongside that workspace's existing third-party notices.
copyFileSync(
  fileURLToPath(new URL("../LICENSE", import.meta.url)),
  join(process.cwd(), "LICENSE"),
);

// tsc preserves the shebang but does not make the generated MCP entry executable.
const manifest = JSON.parse(
  readFileSync(join(process.cwd(), "package.json"), "utf8"),
);
for (const bin of Object.values(manifest.bin ?? {})) {
  chmodSync(join(process.cwd(), bin), 0o755);
}
