import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { approximateTokenCounter } from "@singhharsh1708/cortex-core";
import { contextItems } from "./context.js";
import { calculateCost } from "./pricing.js";
import type { Agent } from "./runner.js";

const words = (text: string) =>
  new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu));

export const fakeAgent: Agent = {
  name: "fake",
  async run({ prompt }, { workspace, config, input, recover, finish }) {
    // Synthetic usage meters the complete prepared input, including metadata.
    const usage = {
      inputTokens: 16 + approximateTokenCounter.count(input),
      cachedTokens: 16,
      outputTokens: 8,
    };
    if (calculateCost(usage, config.rates) > config.budget) {
      return finish({ inputTokens: 0, cachedTokens: 0, outputTokens: 0 });
    }
    // Text quoted in backticks makes the task a lookup: the answer is the first
    // line containing all of it in a file the prompt names, as "the worker log"
    // names logs/worker.log. The fake reads only its prepared input and, with
    // fakeRecover, the originals of named files the pack shows as a view or omits.
    const needles = [...prompt.matchAll(/`([^`]+)`/g)].map(
      (match) => match[1]!,
    );
    const named = words(prompt);
    let answer: string | undefined;
    for (const item of needles.length > 0 ? contextItems(input) : []) {
      const name = words(item.id.slice(item.id.lastIndexOf("/") + 1));
      if (name.size === 0 || ![...name].every((word) => named.has(word)))
        continue;
      let text = item.text;
      if (config.fakeRecover && item.mode !== "full" && item.handle) {
        text = recover(item.handle).toString("utf8");
        usage.inputTokens += approximateTokenCounter.count(text);
      }
      answer = text
        ?.split("\n")
        .find((line) => needles.every((needle) => line.includes(needle)));
      if (answer !== undefined) break;
    }
    if (calculateCost(usage, config.rates) > config.budget) {
      return finish({ inputTokens: 0, cachedTokens: 0, outputTokens: 0 });
    }
    if (config.permissions === "workspace-write" && needles.length > 0) {
      // Without a matching line there is no answer, and the check fails.
      if (answer !== undefined)
        await writeFile(join(workspace, "answer.txt"), `${answer}\n`);
    } else if (config.permissions === "workspace-write") {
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
