import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SwebenchHelper } from "./swebench.js";

/**
 * An in-memory stand-in for the Python helper, for tests: each instance is a
 * one-file repository, "resolved" means the patch sets x = 2, and nothing
 * touches Docker, uv or the network.
 */
export const ORIGINAL = "x = 1\n";
export const GOLD = [
  "diff --git a/pkg/mod.py b/pkg/mod.py",
  "--- a/pkg/mod.py",
  "+++ b/pkg/mod.py",
  "@@ -1 +1 @@",
  "-x = 1",
  "+x = 2",
  "",
].join("\n");

export interface Calls {
  setup: string[];
  isolated: string[];
  prepare: string[];
  build: string[];
  grade: string[];
  clean: string[];
  collect: string[];
}

/** An in-memory stand-in for the Python helper: a one-file "repository". */
export function fakeHelper(
  root: string,
  ids: string[],
  calls: Calls,
): SwebenchHelper {
  return {
    async setup() {
      calls.setup.push("setup");
    },
    async canary() {
      return {
        canary: "agenthead-canary-test",
        home: join(root, "home"),
        grading: join(root, "home", "grading"),
      };
    },
    async select(options) {
      return {
        dataset: "fake/dataset",
        datasetSha256: "0".repeat(64),
        seed: options.seed ?? null,
        instances: (options.ids ?? ids.slice(0, options.sample)).map((id) => ({
          instance_id: id,
          repo: `${id.split("-")[0]}`.replace("__", "/"),
          base_commit: "b".repeat(40),
          version: "1.0",
          difficulty: "<15 min fix",
          problem_statement: `Issue text for ${id}`,
          ...(options.withGold ? { patch: GOLD } : {}),
        })),
      };
    },
    async prepare(id) {
      calls.prepare.push(id);
      const instanceDir = join(root, "work", id);
      const fixture = join(instanceDir, "fixture");
      await mkdir(join(fixture, "pkg"), { recursive: true });
      await writeFile(join(fixture, "pkg", "mod.py"), ORIGINAL);
      return { fixture, pristine: join(instanceDir, "pristine"), instanceDir };
    },
    async assertIsolated(id) {
      calls.isolated.push(id);
    },
    async collect({ instanceId, workspace, model, out, canary }) {
      calls.collect.push(`${instanceId}:${model}`);
      const now = await readFile(join(workspace, "pkg", "mod.py"), "utf8");
      const extra = await readdir(workspace);
      const patch =
        now === ORIGINAL && !extra.includes("AGENTHEAD_NOOP.txt")
          ? ""
          : `changed:${now}:${extra.includes("AGENTHEAD_NOOP.txt")}`;
      await mkdir(join(out, ".."), { recursive: true });
      const existing = await readFile(out, "utf8").catch(() => "");
      await writeFile(
        out,
        existing +
          JSON.stringify({
            instance_id: instanceId,
            model_name_or_path: model,
            model_patch: patch,
          }) +
          "\n",
      );
      return {
        patchBytes: patch.length,
        empty: patch === "",
        leaks: canary && patch.includes(canary) ? [canary] : [],
      };
    },
    async build(wanted) {
      calls.build.push(...wanted);
      return wanted.map((instance_id) => ({
        instance_id,
        status: "built" as const,
        seconds: 1,
      }));
    },
    async grade({ predictions, runId }) {
      calls.grade.push(runId);
      const lines = (await readFile(predictions, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, string>);
      const results: Record<
        string,
        { status: "resolved" | "unresolved" | "empty_patch"; resolved: boolean }
      > = {};
      for (const line of lines) {
        const patch = line.model_patch!;
        results[line.instance_id!] =
          patch === ""
            ? { status: "empty_patch", resolved: false }
            : patch.includes("x = 2")
              ? { status: "resolved", resolved: true }
              : { status: "unresolved", resolved: false };
      }
      return { runId, results, counts: {} };
    },
    async clean(wanted) {
      calls.clean.push(...wanted);
    },
    execPrefix: (id) => ["fake-exec", id, "--"],
  };
}

export const newCalls = (): Calls => ({
  setup: [],
  isolated: [],
  prepare: [],
  build: [],
  grade: [],
  clean: [],
  collect: [],
});
