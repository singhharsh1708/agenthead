import { isUtf8 } from "node:buffer";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPack,
  EvidenceStore,
  ExcludedPathError,
  type EvidenceRecord,
} from "@atelyohq/cortex-core";
import type { Configuration } from "./runner.js";

/** Snapshot the fixture's text files in stable path order, before agent work. */
async function collectEvidence(
  store: EvidenceStore,
  workspace: string,
  taskId: string,
  directory = "",
): Promise<EvidenceRecord[]> {
  const records: EvidenceRecord[] = [];
  const entries = await readdir(join(workspace, directory), {
    withFileTypes: true,
  });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if ([".git", ".cortex", "node_modules"].includes(entry.name)) continue;
    const path = directory ? `${directory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      records.push(...(await collectEvidence(store, workspace, taskId, path)));
    } else if (entry.isFile()) {
      const bytes = await readFile(join(workspace, path));
      if (bytes.includes(0) || !isUtf8(bytes)) continue;
      const content = bytes.toString("utf8");
      try {
        records.push(
          store.put({
            id: path,
            kind: "source",
            content,
            source: {
              type: "file",
              path: `workspace/${path}`,
              start_line: 1,
              end_line: content.split("\n").length,
            },
            provenance: "observed",
            produced_by: "cortex-bench",
            task_id: taskId,
            // Relative ages should not depend on filesystem enumeration timing.
            extracted_at: "1970-01-01T00:00:00.000Z",
          }),
        );
      } catch (error) {
        if (!(error instanceof ExcludedPathError)) throw error;
      }
    }
  }
  return records;
}

export async function prepareContext(
  store: EvidenceStore,
  workspace: string,
  task: { id: string; prompt: string },
  configuration: Configuration,
  budget: number,
) {
  const candidates = await collectEvidence(store, workspace, task.id);
  const pack =
    configuration === "cortex"
      ? buildPack({ task: task.prompt, candidates, budget, store })
      : undefined;
  const items = pack
    ? pack.items.map((item) => ({
        id: item.id,
        mode: item.mode,
        ...(item.mode === "omitted" ? {} : { text: item.text }),
        ...("handle" in item ? { handle: item.handle } : {}),
      }))
    : candidates.map(({ id, content }) => ({
        id,
        mode: "full",
        text: content,
      }));
  return {
    input: `${task.prompt}\n\nContext:\n${JSON.stringify(items)}`,
    pack,
  };
}
