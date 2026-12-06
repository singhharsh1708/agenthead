import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approximateTokenCounter, type PackItem } from "@agenthead/core";
import { afterAll, beforeAll, expect, it } from "vitest";
import { fakeAgent } from "./fake.js";
import { runTasks, type Agent, type RunConfig } from "./runner.js";
import type { Task } from "./tasks.js";

const config: RunConfig = {
  agent: "fake",
  model: "fake",
  budget: 1,
  permissions: "workspace-write",
  repeats: 1,
  rates: { input: 1, output: 1, cached: 1 },
  checkTimeoutMs: 60_000,
  contextBudget: 100,
};

const id = (n: number) => `request-${String(n).padStart(4, "0")}`;
const clock = (n: number) =>
  `2026-11-18T09:${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}.000Z`;
const log = (line: (n: number) => string) =>
  Array.from({ length: 300 }, (_, n) => line(n) + "\n").join("");

// As in the incident fixture, the gateway log mentions the worker and the same
// request. Path relevance puts the worker first; only its handle should be read.
const logs = {
  // Distinct lines do not compress, so the pack omits both logs.
  omitted: {
    gateway: log(
      (n) => `gateway completed ${id(n)} status=200 upstream=worker`,
    ),
    worker: log((n) => `worker queued ${id(n)} pool_waiting=${n % 5}`),
  },
  // A repeated message folds to its first line and a count, so each view
  // drops the exact line.
  view: {
    gateway: log((n) => `${clock(n)} gateway waiting ${id(7)} upstream=worker`),
    worker: log((n) => `${clock(n)} worker retrying ${id(7)} pool_waiting=3`),
  },
};
type Mode = keyof typeof logs;
const modes = Object.keys(logs) as Mode[];

const directories: string[] = [];
const lookups = {} as Record<Mode, Task>;

beforeAll(async () => {
  for (const mode of modes) {
    const fixture = await mkdtemp(join(tmpdir(), "bench-fake-test-"));
    directories.push(fixture);
    await mkdir(join(fixture, "logs"));
    await writeFile(join(fixture, "input.txt"), "hello\n");
    await writeFile(join(fixture, "logs", "gateway.log"), logs[mode].gateway);
    await writeFile(join(fixture, "logs", "worker.log"), logs[mode].worker);
    const answer = logs[mode].worker
      .split("\n")
      .find((line) => line.includes(id(7)))!;
    lookups[mode] = {
      id: "trace",
      group: "operations",
      prompt: `Copy the worker log line for \`${id(7)}\` to answer.txt.`,
      fixture,
      check: [
        process.execPath,
        "-e",
        `process.exitCode = require("node:fs").readFileSync("answer.txt", "utf8") === ${JSON.stringify(answer + "\n")} ? 0 : 1`,
      ],
    };
  }
});
afterAll(() =>
  Promise.all(
    directories.map((directory) =>
      rm(directory, { recursive: true, force: true, maxRetries: 10 }),
    ),
  ),
);

/** The fake, with each AgentHead attempt's pack, input and recovered handles. */
function observed() {
  const seen = {
    items: [] as PackItem[],
    input: "",
    recovered: [] as string[],
  };
  const agent: Agent = {
    name: "fake",
    run(task, context) {
      if (context.pack) {
        seen.items = context.pack.items;
        seen.input = context.input;
      }
      return fakeAgent.run(task, {
        ...context,
        recover(handle) {
          seen.recovered.push(handle);
          return context.recover(handle);
        },
      });
    },
  };
  return { agent, seen };
}

it.each(modes)(
  "recovers only the %s file a lookup names, and meters it",
  async (mode) => {
    const { agent, seen } = observed();
    const [baseline, agenthead] = await runTasks([lookups[mode]], agent, {
      ...config,
      fakeRecover: true,
    });
    expect(baseline).toMatchObject({ passed: true, recoveries: 0 });
    const packed = seen.items.filter((item) => item.mode !== "full");
    expect(packed.map((item) => [item.id, item.mode])).toEqual([
      ["logs/worker.log", mode],
      ["logs/gateway.log", mode],
    ]);
    expect(seen.recovered).toEqual([packed[0]!.handle]);
    expect(agenthead).toMatchObject({ passed: true, recoveries: 1 });
    expect(agenthead!.inputTokens).toBe(
      16 +
        approximateTokenCounter.count(seen.input) +
        approximateTokenCounter.count(logs[mode].worker),
    );
    expect(agenthead!.inputTokens).toBeLessThan(baseline!.inputTokens);
  },
);

it.each(modes)(
  "fails a lookup whose file AgentHead packed as %s when it may not recover",
  async (mode) => {
    const { agent, seen } = observed();
    const [baseline, agenthead] = await runTasks(
      [lookups[mode]],
      agent,
      config,
    );
    expect(baseline).toMatchObject({ passed: true, recoveries: 0 });
    expect(agenthead).toMatchObject({ passed: false, recoveries: 0 });
    expect(seen.recovered).toEqual([]);
  },
);

it("recovers nothing for a copy task", async () => {
  const { agent, seen } = observed();
  const copy = {
    ...lookups.omitted,
    prompt: "Copy input.txt to answer.txt. The worker log has background.",
    check: [
      process.execPath,
      "-e",
      `process.exitCode = require("node:fs").readFileSync("answer.txt", "utf8") === "hello\\n" ? 0 : 1`,
    ],
  };
  const attempts = await runTasks([copy], agent, {
    ...config,
    fakeRecover: true,
  });
  expect(
    attempts.map(({ passed, recoveries }) => [passed, recoveries]),
  ).toEqual([
    [true, 0],
    [true, 0],
  ]);
  expect(seen.recovered).toEqual([]);
});

it("charges nothing when the recovered text would exceed the budget", async () => {
  const { agent, seen } = observed();
  const [, agenthead] = await runTasks([lookups.omitted], agent, {
    ...config,
    fakeRecover: true,
    // Enough for the packed input, not for the recovered log as well.
    budget: 0.002,
  });
  expect(seen.recovered).toHaveLength(1);
  expect(agenthead).toMatchObject({
    passed: false,
    recoveries: 1,
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
  });
});
