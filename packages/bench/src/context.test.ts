import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvidenceStore } from "@atelyohq/cortex-core";
import { expect, it } from "vitest";
import { prepareContext } from "./context.js";

it("keeps the named worker log from the incident fixture at 25,000 tokens", async () => {
  const project = mkdtempSync(join(tmpdir(), "cortex-incident-pack-"));
  const workspace = join(project, "workspace");
  cpSync(
    new URL("../tasks/dry-run/incident-summary/fixture/", import.meta.url),
    workspace,
    {
      recursive: true,
    },
  );
  const store = new EvidenceStore(project);
  try {
    const task = JSON.parse(
      readFileSync(
        new URL("../tasks/dry-run/incident-trace/task.json", import.meta.url),
        "utf8",
      ),
    ) as { id: string; prompt: string };
    const { pack } = await prepareContext(
      store,
      workspace,
      task,
      "cortex",
      25_000,
    );
    expect(pack?.noop).toBe(false);
    expect(pack?.usedTokens).toBeLessThanOrEqual(25_000);
    expect(
      pack?.items.find((item) => item.id === "logs/worker.log"),
    ).toMatchObject({
      mode: "full",
      text: expect.stringContaining("request_id=request-0417"),
    });
    expect(
      pack?.items.find((item) => item.id === "logs/gateway.log")?.mode,
    ).not.toBe("full");
  } finally {
    store.close();
    rmSync(project, { recursive: true, force: true });
  }
});
