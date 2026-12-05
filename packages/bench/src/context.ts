import { isUtf8 } from "node:buffer";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPack,
  EvidenceStore,
  ExcludedPathError,
  type EvidenceRecord,
  type PackItem,
  type RecoveryHandle,
} from "@atelyohq/cortex-core";
import { loadGraphSignals } from "@atelyohq/cortex-graph";
import type { Configuration } from "./runner.js";

/** A fixture file as the prepared input shows it. Omitted items have no text. */
export interface ContextItem {
  id: string;
  mode: PackItem["mode"];
  text?: string;
  /** Present on view and omitted items. */
  handle?: RecoveryHandle;
}

const heading = "\n\nContext:\n";

/** The context items an agent reads in a prepared input. */
export function contextItems(input: string): ContextItem[] {
  // The JSON has no raw newline, so the last heading is the separator.
  return JSON.parse(input.slice(input.lastIndexOf(heading) + heading.length));
}

/** Snapshot the fixture's text files in stable path order, before agent work. */
async function collectEvidence(
  store: EvidenceStore,
  workspace: string,
  taskId: string,
  sourcePrefix: string,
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
      records.push(
        ...(await collectEvidence(
          store,
          workspace,
          taskId,
          sourcePrefix,
          path,
        )),
      );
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
              path: `${sourcePrefix}${path}`,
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
  budget: number | "adaptive",
  sourcePrefix = "workspace/",
) {
  const candidates = await collectEvidence(
    store,
    workspace,
    task.id,
    sourcePrefix,
  );
  const signals =
    configuration === "cortex" ? loadGraphSignals(workspace) : undefined;
  const graphPath = (path: string) =>
    sourcePrefix && path.startsWith(sourcePrefix)
      ? path.slice(sourcePrefix.length)
      : path;
  const pack =
    configuration === "cortex"
      ? buildPack({
          task: task.prompt,
          candidates,
          budget: budget === "adaptive" ? undefined : budget,
          store,
          // Evidence paths include workspace/, while the graph is workspace-relative.
          graphSignals: signals && {
            ...signals,
            distance: (from, to) =>
              signals.distance(from.map(graphPath), graphPath(to)),
            impacted: (files) => signals.impacted(files.map(graphPath)),
          },
        })
      : undefined;
  // A noop pack sends nothing extra, so the input is baseline's.
  const items =
    pack && !pack.noop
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
    input: `${task.prompt}${heading}${JSON.stringify(items)}`,
    pack,
  };
}
