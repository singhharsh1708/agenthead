import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { approximateTokenCounter } from "@atelyohq/cortex-core";
import { calculateCost } from "./pricing.js";
import type { Agent } from "./runner.js";

export const fakeAgent: Agent = {
  name: "fake",
  async run(_, { workspace, config, input, pack, recover, finish }) {
    // Synthetic usage meters the complete prepared input, including metadata.
    const usage = {
      inputTokens: 16 + approximateTokenCounter.count(input),
      cachedTokens: 16,
      outputTokens: 8,
    };
    if (calculateCost(usage, config.rates) > config.budget) {
      return finish({ inputTokens: 0, cachedTokens: 0, outputTokens: 0 });
    }
    if (config.fakeRecover) {
      const item = pack?.items.find((item) => item.mode !== "full");
      if (item) {
        const recovered = recover(item.handle).toString("utf8");
        usage.inputTokens += approximateTokenCounter.count(recovered);
      }
    }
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
