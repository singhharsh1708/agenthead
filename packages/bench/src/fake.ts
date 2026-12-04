import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { calculateCost } from "./pricing.js";
import type { Agent } from "./runner.js";

export const fakeAgent: Agent = {
  name: "fake",
  async run(task, { workspace, config, finish }) {
    // Synthetic token counts: the prompt plus a fixed cached prefix and response.
    const usage = {
      inputTokens: 16 + Math.ceil(Buffer.byteLength(task.prompt) / 4),
      cachedTokens: 16,
      outputTokens: 8,
    };
    if (calculateCost(usage, config.rates) > config.budget) {
      return finish({ inputTokens: 0, cachedTokens: 0, outputTokens: 0 });
    }
    if (config.permissions === "workspace-write") {
      try {
        await copyFile(
          join(workspace, "input.txt"),
          join(workspace, "answer.txt"),
        );
      } catch (error) {
        // A custom task without input.txt is checked as it stands.
        if (!(
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )) {
          throw error;
        }
      }
    }
    return finish(usage);
  },
};
