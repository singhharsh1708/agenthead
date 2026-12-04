import type { AgentAdapter } from "./runner.js";

/** Replace run() with a real coding agent integration; no provider is selected. */
export class StubAgentAdapter implements AgentAdapter {
  readonly name = "stub";

  run: AgentAdapter["run"] = async () => {
    throw new Error(
      "Coding agent adapter not configured: implement AgentAdapter.run() and pass it to runTasks().",
    );
  };
}
