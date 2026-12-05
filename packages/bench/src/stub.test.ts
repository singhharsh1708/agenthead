import { expect, it, vi } from "vitest";
import { StubAgentAdapter, type AttemptContext } from "./index.js";

it("gives a clear not configured error until a real coding agent is implemented", async () => {
  const stub = new StubAgentAdapter();
  const context: AttemptContext = {
    workspace: "/unused",
    repeat: 1,
    configuration: "baseline",
    input: "unused",
    config: {
      agent: stub.name,
      model: "unused",
      budget: 1,
      permissions: "workspace-write",
      repeats: 1,
      rates: { input: 1, output: 1, cached: 1 },
      checkTimeoutMs: 60_000,
      contextBudget: 4000,
    },
    remainingRunBudget: Infinity,
    recover: vi.fn(),
    recordFileRead: vi.fn(),
    recordRequest: vi.fn(),
    runCheck: vi.fn(),
    runCommand: vi.fn(),
    finish: vi.fn(),
  };
  await expect(
    stub.run({ id: "stub", group: "test", prompt: "unused" }, context),
  ).rejects.toThrow(
    "Coding agent adapter not configured: implement AgentAdapter.run() and pass it to runTasks().",
  );
  expect(context.finish).not.toHaveBeenCalled();
  expect(context.recover).not.toHaveBeenCalled();
});
