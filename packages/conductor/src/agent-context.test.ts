import {
  buildPack,
  RECITE_INSTRUCTION,
  type EvidenceRecord,
} from "@agenthead/core";
import { expect, it } from "vitest";
import { renderPack, renderTaskPrompt } from "./agent-context.js";

function record(id: string, content: string): EvidenceRecord {
  return {
    id,
    kind: "doc",
    content,
    content_hash: "0".repeat(64),
    blob_hash: null,
    source: { type: "command", command: "x", exit_code: 0 },
    provenance: "observed",
    produced_by: "test",
    task_id: "t",
    extracted_at: "2026-01-01T00:00:00Z",
    stale: false,
  };
}

const prompt = "Fix the retry budget";
const pack = buildPack({
  task: prompt,
  candidates: [record("a", "retry notes"), record("b", "budget notes")],
  budget: 1_000,
  layout: "edges",
});
const base = { configuration: "agenthead", pack };

it("keeps the task first by default, as before", () => {
  const config = { coldCache: false };
  expect(renderTaskPrompt(prompt, { ...base, config })).toBe(
    `${prompt}\n\n${renderPack(pack)}`,
  );
  expect(
    renderTaskPrompt(prompt, {
      ...base,
      config: { ...config, packLayout: "ranked" },
    }),
  ).toBe(`${prompt}\n\n${renderPack(pack)}`);
});

it("puts the task last for edges, then the recitation request", () => {
  const config = { coldCache: false, packLayout: "edges" } as const;
  expect(renderTaskPrompt(prompt, { ...base, config })).toBe(
    `${renderPack(pack)}\n\n${prompt}`,
  );
  const recited = renderTaskPrompt(prompt, {
    ...base,
    config: { ...config, recite: true },
  });
  expect(recited.endsWith(`${prompt}\n\n${RECITE_INSTRUCTION}`)).toBe(true);
});

it("leaves baseline and noop prompts alone", () => {
  const config = {
    coldCache: false,
    packLayout: "edges",
    recite: true,
  } as const;
  expect(
    renderTaskPrompt(prompt, { configuration: "baseline", pack, config }),
  ).toBe(prompt);
  expect(
    renderTaskPrompt(prompt, {
      configuration: "agenthead",
      pack: { ...pack, noop: true },
      config,
    }),
  ).toBe(prompt);
});

it("puts the task last for the descending control too", () => {
  const config = { coldCache: false, packLayout: "descending" } as const;
  expect(renderTaskPrompt(prompt, { ...base, config })).toBe(
    `${renderPack(pack)}\n\n${prompt}`,
  );
});
