import {
  approximateTokenCounter,
  type ContextPack,
} from "@atelyohq/cortex-core";
import { expect, it, vi } from "vitest";
import { fakeAgent } from "./fake.js";
import type { AttemptContext } from "./runner.js";

it.each(["view", "omitted"] as const)(
  "optionally recovers one %s and meters the returned text",
  async (mode) => {
    const handle = `sha256:${"a".repeat(64)}:0:100` as const;
    const pack: ContextPack = {
      items: [
        { id: "full", mode: "full", text: "short", tokens: 2 },
        mode === "view"
          ? { id: "large", mode, handle, text: "view", tokens: 1 }
          : { id: "large", mode, handle, tokens: 0 },
        { id: "other", mode: "omitted", handle, tokens: 0 },
      ],
      omitted: [],
      usedTokens: 3,
      noop: false,
      pinnedOverflow: 0,
    };
    const recovered = "Recovered evidence.\n".repeat(5);
    const context: AttemptContext = {
      workspace: "/unused",
      repeat: 1,
      configuration: "cortex",
      input: "Prepared input",
      pack,
      config: {
        agent: "fake",
        model: "fake",
        budget: 1,
        permissions: "read-only",
        repeats: 1,
        rates: { input: 1, output: 1, cached: 1 },
        checkTimeoutMs: 60_000,
        contextBudget: 100,
        fakeRecover: true,
      },
      recover: vi.fn(() => Buffer.from(recovered)),
      finish: vi.fn(async (usage) => ({
        ...usage,
        cost: 0,
        wallTimeMs: 0,
        passed: true,
      })),
    };
    const usage = await fakeAgent.run(
      { id: "test", group: "test", prompt: "Copy" },
      context,
    );
    expect(context.recover).toHaveBeenCalledExactlyOnceWith(handle);
    expect(usage.inputTokens).toBe(
      16 +
        approximateTokenCounter.count(context.input) +
        approximateTokenCounter.count(recovered),
    );
    for (const variant of [
      { ...context, config: { ...context.config, fakeRecover: false } },
      { ...context, pack: undefined, configuration: "baseline" as const },
      { ...context, pack: { ...pack, items: [pack.items[0]!] } },
      { ...context, config: { ...context.config, budget: 0 } },
    ]) {
      vi.mocked(context.recover).mockClear();
      await fakeAgent.run(
        { id: "test", group: "test", prompt: "Copy" },
        variant,
      );
      expect(context.recover).not.toHaveBeenCalled();
    }
    // The initial input fits this spend cap, but adding recovered text does not.
    const unaffordable = await fakeAgent.run(
      { id: "test", group: "test", prompt: "Copy" },
      { ...context, config: { ...context.config, budget: 0.00003 } },
    );
    expect(context.recover).toHaveBeenCalledExactlyOnceWith(handle);
    expect(unaffordable).toMatchObject({
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
    });
  },
);
