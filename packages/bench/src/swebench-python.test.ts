import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { requirePython3 } from "../../../test/capabilities.js";

const swebench = fileURLToPath(new URL("../swebench/", import.meta.url));

// The helper's pure parts (selection, predictions, results parsing, patch
// collection) are plain standard-library Python, so they run without uv,
// the swebench package, Docker or the network. Anything that needs those is an
// integration script under packages/bench/swebench/scripts and is not run here.
it.skipIf(process.platform === "win32")(
  "passes the Python helper's unit tests",
  () => {
    requirePython3();
    const result = spawnSync(
      "python3",
      ["-B", "-m", "unittest", "discover", "-s", "tests", "-t", "."],
      { cwd: swebench, encoding: "utf8", timeout: 60_000 },
    );
    expect(result.stderr + result.stdout).toMatch(/\nOK\b/);
    expect(result.status).toBe(0);
  },
  60_000,
);
