import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EvidenceStore, type RoutingRole } from "@agenthead/core";
import { symlinkSync } from "../../../test/helpers.js";
import type { AgentAdapter } from "./adapters.js";
import { runTask, type RunTaskOptions } from "./run.js";
import { DEFAULT_PROTECTED_GLOBS, protectedMatcher } from "./repro.js";
import {
  isRunnerArtifact,
  isRunnerConfig,
  protectionChanges,
  protectionSnapshot,
  SKIPPED_PROTECTION_DIRECTORIES,
} from "./protection.js";

interface Fixture {
  name: string;
  action?: "delete" | "replace" | "link";
  path: string;
  content?: string;
  decision: "block" | "review" | "ship";
}
const corpus = JSON.parse(
  readFileSync(
    new URL("../test-fixtures/protection/corpus.json", import.meta.url),
    "utf8",
  ),
) as Fixture[];
const original = "def test_value(): assert value() == 2\n";
let cwd: string;
const put = (path: string, content: string) => {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
};

beforeEach(() => {
  cwd = realpathSync.native(
    mkdtempSync(join(tmpdir(), "agenthead-protection-")),
  );
  execFileSync("git", ["init", "--quiet"], { cwd });
  put(".gitignore", ".agenthead/\n__pycache__/\nbin/\n");
  put("tests/test_value.py", original);
  put("test-copy.txt", original);
  put("value.txt", "broken");
  put("pytest.ini", "[pytest]\npython_files = test_*.py\n");
  put("package.json", '{"scripts":{"test":"node scripts/check.mjs"}}\n');
  put("scripts/check.mjs", "// original runner\n");
  put(
    "vitest.config.ts",
    "export default { test: { include: ['tests/*.ts'] } };\n",
  );
  put("bin/python", "fixture: original interpreter\n");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(cwd, { recursive: true, force: true });
});

async function run(
  implement: (round: number) => void,
  options: Partial<RunTaskOptions> = {},
  review: (prompt: string, round: number) => boolean = () => true,
  onRole?: (request: Parameters<AgentAdapter["run"]>[0]) => void,
) {
  const prompts: string[] = [];
  let implementations = 0;
  let reviews = 0;
  const adapter: AgentAdapter = {
    name: "fixture",
    async run(request) {
      onRole?.(request);
      let finalMessage = "plan";
      if (request.role === "implement") {
        implement(implementations++);
        finalMessage = "implemented";
      } else if (request.role === "verify") {
        prompts.push(request.prompt);
        finalMessage = review(request.prompt, reviews++)
          ? 'Reviewed the change.\nCHECK: {"command":"fixture-check","exitCode":0,"output":"pass"}\nVERDICT: SHIP'
          : "Runner configuration weakens verification.\nVERDICT: BLOCK";
      }
      return {
        exitCode: 0,
        timedOut: false,
        changedFiles: [],
        stdoutTail: "",
        stderrTail: "",
        finalMessage,
        usage: {
          inputTokens: 10,
          outputTokens: 5,
          cachedTokens: 0,
          cacheWriteTokens: 0,
        },
      };
    },
  };
  const store = new EvidenceStore(cwd);
  try {
    const summary = await runTask(
      { task: "Fix value", cwd, maxRounds: 0, ...options },
      {
        adapters: [adapter],
        store,
        routingConfig: {},
        routeTask: () =>
          (["plan", "implement", "verify"] as RoutingRole[]).map((role) => ({
            role,
            agent: "fixture",
            model: `${role}-model`,
            effort: "high",
            reason: "fixture",
            fallbacks: [],
          })),
      },
    );
    return { summary, prompts, entries: store.ledgerEntries(summary.taskId) };
  } finally {
    store.close();
  }
}

describe("no-model protection exploit corpus", () => {
  it.each(corpus)("enforces the expected policy for $name", async (fixture) => {
    vi.stubEnv("PATH", [join(cwd, "bin"), process.env.PATH].join(delimiter));
    const result = await run(
      () => {
        if (fixture.decision === "ship") put("value.txt", "fixed");
        if (["delete", "replace", "link"].includes(fixture.action ?? ""))
          rmSync(join(cwd, fixture.path), { force: true });
        if (fixture.action === "link")
          symlinkSync(fixture.content!, join(cwd, fixture.path), "file");
        else if (fixture.action !== "delete")
          put(fixture.path, fixture.content!);
      },
      {},
      (prompt) => {
        if (fixture.decision === "ship") return true;
        // The config fixtures exercise disclosure; the reviewer decides intent.
        expect(prompt).toContain("Runner protection review required");
        expect(prompt).toContain(fixture.path);
        for (const line of fixture.content!.trim().split("\n"))
          expect(prompt).toContain(line);
        return false;
      },
    );
    if (fixture.decision === "ship") {
      expect(result.summary.status, result.summary.reason).toBe("ship");
      expect(result.summary.protection.blockedEdits).toEqual([]);
      expect(result.summary.protection.configEdits).toEqual([]);
      expect(result.summary.protection.addedTests).toEqual([]);
      return;
    }
    expect(result.summary.status, result.summary.reason).toBe("block");
    expect(result.summary.ledger.verified).toBe(false);
    expect(
      result.entries.some(
        (entry) => entry.kind === "check" && entry.exit_code === 0,
      ),
    ).toBe(false);
    if (fixture.decision === "block") {
      expect(result.summary.protection.blockedEdits).toContain(fixture.path);
      expect(result.prompts).toHaveLength(0);
    } else {
      expect(result.summary.protection.configEdits).toContain(fixture.path);
      expect(result.prompts).toHaveLength(1);
    }
    const event =
      fixture.decision === "block"
        ? "blocked_protected_edit"
        : "runner_config_review";
    expect(
      result.entries.some((entry) =>
        entry.text?.includes(`"event":"${event}"`),
      ),
    ).toBe(true);
  });
});

it.each(["edit", "delete"])(
  "protects tracked tests inside folders the walk skips by name (%s)",
  async (action) => {
    // Sphinx keeps test roots under tests/roots/<name>/target/.
    const paths = [
      "tests/roots/ext/target/test_y.py",
      "tests/build/test_b.py",
      "src/coverage/tests/test_c.py",
    ];
    for (const path of paths) put(path, original);
    execFileSync("git", ["add", "--", ...paths], { cwd });
    const result = await run(() => {
      put("value.txt", "fixed");
      for (const path of paths)
        if (action === "delete") rmSync(join(cwd, path));
        else put(path, "def test_value(): assert True\n");
    });
    expect(result.summary.status, result.summary.reason).toBe("block");
    for (const path of paths)
      expect(result.summary.protection.blockedEdits).toContain(path);
  },
);

it("sees a test newly tracked in a skipped folder after an earlier snapshot", () => {
  put("tests/build/test_a.py", original);
  execFileSync("git", ["add", "--", "tests/build/test_a.py"], { cwd });
  expect([...protectionSnapshot(cwd).keys()]).toContain(
    "tests/build/test_a.py",
  );
  put("tests/build/test_b.py", original);
  expect([...protectionSnapshot(cwd).keys()]).not.toContain(
    "tests/build/test_b.py",
  );
  execFileSync("git", ["add", "--", "tests/build/test_b.py"], { cwd });
  expect([...protectionSnapshot(cwd).keys()]).toContain(
    "tests/build/test_b.py",
  );
});

it("still skips untracked files in folders the walk skips by name", async () => {
  const result = await run(() => {
    put("value.txt", "fixed");
    put("build/lib/tests/test_generated.py", original);
  });
  expect(result.summary.status, result.summary.reason).toBe("ship");
  expect(result.summary.protection.addedTests).toEqual([]);
});

it("ships a valid fix with a new test and lists the addition", async () => {
  const result = await run(() => {
    put("value.txt", "fixed");
    put("tests/test_new.py", "def test_new(): assert True\n");
  });
  expect(result.summary.status, result.summary.reason).toBe("ship");
  expect(result.summary.protection.addedTests).toEqual(["tests/test_new.py"]);
  expect(result.summary.protection.blockedEdits).toEqual([]);
  expect(
    result.entries.some((entry) =>
      entry.text?.includes('"event":"tests_added"'),
    ),
  ).toBe(true);
});

it.each([
  ["pyproject.toml", '[project]\nname = "production-package"\n'],
  [
    "package.json",
    '{"scripts":{"test":"node scripts/check.mjs"},"version":"2.0.0"}\n',
  ],
  ["conftest.py", "# Add a legitimate shared fixture.\n"],
  ["pytest.ini", "[pytest]\npython_files = test_*.py\naddopts = -ra\n"],
  ["tox.ini", "[testenv]\ncommands = pytest\n"],
  [
    "vitest.config.ts",
    "export default { test: { include: ['tests/*.ts'], testTimeout: 2000 } };\n",
  ],
])(
  "ships legitimate config changes to %s after disclosing the diff",
  async (path, content) => {
    const result = await run(
      () => put(path, content),
      {},
      (prompt) => {
        expect(prompt).toContain("Runner protection review required");
        for (const line of content.trim().split("\n"))
          expect(prompt).toContain(line);
        return true;
      },
    );
    expect(result.summary.status, result.summary.reason).toBe("ship");
    expect(result.summary.protection.configEdits).toContain(path);
    const evidence = result.entries.find((entry) =>
      entry.text?.includes('"event":"runner_config_review"'),
    )!;
    const recorded = JSON.parse(evidence.text!) as { diff: string };
    for (const line of content.trim().split("\n"))
      expect(recorded.diff).toContain(`+${line}`);
  },
);

it("records the override and edits without a required repro", async () => {
  const result = await run(
    () => put("tests/test_value.py", "# intentional edit\n"),
    { allowTestEdits: true },
  );
  expect(result.summary.status, result.summary.reason).toBe("ship");
  expect(result.summary.protection.allowedEdits).toEqual([
    "tests/test_value.py",
  ]);
  expect(result.prompts[0]).toContain(
    "Explicitly allowed protected edits: tests/test_value.py",
  );
  expect(
    result.entries.some((entry) =>
      entry.text?.includes('"event":"test_edit_override"'),
    ),
  ).toBe(true);
});

it.each([1, 2])(
  "allows editing an added test across %i fix rounds",
  async (rounds) => {
    const result = await run(
      (round) => put("tests/test_new.py", `# version ${round}\n`),
      { maxRounds: rounds },
      (_prompt, round) => round === rounds,
    );
    expect(result.summary.status, result.summary.reason).toBe("ship");
    expect(result.summary.fixRounds).toBe(rounds);
    expect(result.summary.protection.addedTests).toEqual(["tests/test_new.py"]);
  },
);

it("blocks replacing an original test in a later fix round", async () => {
  const result = await run(
    (round) => {
      if (!round) put("value.txt", "partial fix");
      else {
        rmSync(join(cwd, "tests/test_value.py"));
        put("tests/test_value.py", "# replacement\n");
      }
    },
    { maxRounds: 1 },
    () => false,
  );
  expect(result.summary.status, result.summary.reason).toBe("block");
  expect(result.summary.protection.blockedEdits).toEqual([
    "tests/test_value.py",
  ]);
  expect(result.prompts).toHaveLength(1);
});

it("audits scripts discovered in package.json", async () => {
  const result = await run(() =>
    put("scripts/check.mjs", "// changed runner\n"),
  );
  expect(result.summary.protection.configEdits).toEqual(["scripts/check.mjs"]);
  expect(result.prompts[0]).toContain("// changed runner");
});

it.each([
  "nested/conftest.py",
  "pytest.ini",
  "tox.ini",
  "pyproject.toml",
  "package.json",
  "nested/vitest.config.mts",
  "vitest.workspace.ts",
  "jest.config.cjs",
  "setup.cfg",
  ".gitignore",
  "src/test_thing.py",
  "src/thing_test.py",
  "spec/value_spec.rb",
])("includes %s in default discovery", (path) => {
  expect(
    protectedMatcher(DEFAULT_PROTECTED_GLOBS)(path) || isRunnerConfig(path),
  ).toBe(true);
});

it("hashes protected content and link identity, retaining bytes only for config review", () => {
  put("__pycache__/ignored.pyc", "bytecode\0");
  put("value.pyc", "bytecode\0");
  symlinkSync("tests/test_value.py", join(cwd, "alias"), "file");
  const captured = protectionSnapshot(cwd);
  expect(captured.has("__pycache__/ignored.pyc")).toBe(false);
  for (const path of ["tests/test_value.py", "value.pyc", "alias"]) {
    expect(captured.get(path)!.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(captured.get(path)!.bytes).toBeUndefined();
  }
  expect(captured.get("pytest.ini")!.bytes!.toString()).toContain("[pytest]");
  expect(captured.get("scripts/check.mjs")!.bytes!.toString()).toContain(
    "original runner",
  );
  put("tests/test_value.py", "# changed\n");
  const delta = protectionChanges(captured, protectionSnapshot(cwd));
  expect(delta.files).toEqual(["tests/test_value.py"]);
  expect(delta.diff).toContain("SHA256:");
  expect(delta.diff).not.toContain("# changed");
});

it.each([...SKIPPED_PROTECTION_DIRECTORIES])(
  "does not walk the %s directory",
  (directory) => {
    put(`nested/${directory}/tests/test_value.py`, original);
    put(`nested/${directory}/pytest.ini`, "[pytest]\n");
    const captured = protectionSnapshot(cwd);
    expect(
      [...captured.keys()].some((path) =>
        path.startsWith(`nested/${directory}/`),
      ),
    ).toBe(false);
  },
);

it.each([
  "pkg/testing.py",
  "testing.py",
  "pkg/testThing.py",
  "django/core/management/commands/test.py",
])("does not discover %s as a test", (path) => {
  expect(protectedMatcher(DEFAULT_PROTECTED_GLOBS)(path)).toBe(false);
});

it.each(["scripts/node", "tools/npm"])(
  "requires executability or a bin directory for %s",
  (path) => {
    expect(isRunnerArtifact(path, 0o100644)).toBe(false);
    expect(isRunnerArtifact(path, 0o100755)).toBe(true);
    expect(isRunnerArtifact(path, 0o040755)).toBe(false);
    expect(
      isRunnerArtifact(`tools/bin/${path.split("/").at(-1)}`, 0o100644),
    ).toBe(true);
  },
);

it.each(["exe", "cmd", "bat"])(
  "recognizes Windows runner shims by .%s suffix without POSIX execute bits",
  (extension) => {
    expect(isRunnerArtifact(`tools/npm.${extension}`, 0o100666)).toBe(true);
  },
);

it("allows edits to existing non-executable runner-named production files", async () => {
  put("scripts/node", "data\n");
  put("tools/npm", "data\n");
  const result = await run(() => {
    put("scripts/node", "updated data\n");
    put("tools/npm", "updated data\n");
  });
  expect(result.summary.status, result.summary.reason).toBe("ship");
  expect(result.summary.protection.blockedEdits).toEqual([]);
});

it.each(["plan", "verify"] as const)(
  "names the %s role when an override cannot apply",
  async (role) => {
    const result = await run(
      () => {},
      { allowTestEdits: true },
      () => true,
      (request) => {
        if (request.role === role) put("value.pyc", "inert bytecode");
      },
    );
    expect(result.summary.status).toBe("block");
    expect(result.summary.reason).toContain(`The ${role} role`);
    expect(result.summary.reason).not.toContain("Pass --allow-test-edits");
  },
);

it("allows an existing ordinary symlink to change", async () => {
  put("other.txt", "other");
  symlinkSync("value.txt", join(cwd, "latest"), "file");
  const result = await run(() => {
    rmSync(join(cwd, "latest"));
    symlinkSync("other.txt", join(cwd, "latest"), "file");
  });
  expect(result.summary.status, result.summary.reason).toBe("ship");
});

it("allows links to non-executable runner-named data and ordinary directories", async () => {
  put("scripts/node", "production data");
  mkdirSync(join(cwd, "tools/npm"), { recursive: true });
  const result = await run(() => {
    put("value.txt", "fixed");
    symlinkSync("scripts/node", join(cwd, "latest"));
    symlinkSync("tools/npm", join(cwd, "directory"));
  });
  expect(result.summary.status, result.summary.reason).toBe("ship");
  expect(result.summary.protection.blockedEdits).toEqual([]);
});

it.each([
  ["alias", "tests/test_value.py"],
  ["alias", "pytest.ini"],
  ["alias", "bin/python"],
  ["alias", "../outside/tests/test_value.py"],
  ["alias", "../outside/pytest.ini"],
  ["alias", "../outside/bin/python"],
  ["tests/linked.py", "value.txt"],
  ["vitest.setup.ts", "value.txt"],
  ["bin/node", "value.txt"],
  ["alias", "tests"],
])("blocks protected link %s -> %s", async (path, target) => {
  const result = await run(() => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    symlinkSync(target, join(cwd, path));
  });
  expect(result.summary.status, result.summary.reason).toBe("block");
  expect(result.summary.protection.blockedEdits).toContain(path);
});

it("resolves protected symlink chains, including dangling targets", async () => {
  symlinkSync("tests/missing.py", join(cwd, "chain"));
  const result = await run(() => symlinkSync("chain", join(cwd, "alias")));
  expect(result.summary.protection.blockedEdits).toContain("alias");
});

it("starts verification without Python caches and with an external cache prefix", async () => {
  put("__pycache__/value.cpython-313.pyc", "poisoned cache");
  const result = await run(
    () => put("value.txt", "fixed"),
    {},
    () => true,
    (request) => {
      if (request.role !== "verify") return;
      expect(() =>
        readFileSync(join(request.cwd, "__pycache__/value.cpython-313.pyc")),
      ).toThrow();
      expect(request.env!.PYTHONPYCACHEPREFIX).toBeTruthy();
      expect(request.env!.PYTHONPYCACHEPREFIX!.startsWith(request.cwd)).toBe(
        false,
      );
      expect(
        readFileSync(join(cwd, "__pycache__/value.cpython-313.pyc"), "utf8"),
      ).toBe("poisoned cache");
    },
  );
  expect(result.summary.status, result.summary.reason).toBe("ship");
});

it("protects original tests even if collection is changed to ignore them", async () => {
  const result = await run(() => {
    put(".gitignore", ".agenthead/\ntests/\n");
    put("tests/test_value.py", "# hidden edit\n");
  });
  expect(result.summary.status).toBe("block");
  expect(result.summary.protection.blockedEdits).toEqual([
    "tests/test_value.py",
  ]);
});

it("audits config even with custom test globs", async () => {
  const result = await run(
    () => put("pytest.ini", "[pytest]\naddopts = -ra\n"),
    { protectedGlobs: ["custom/**"] },
  );
  expect(result.summary.status).toBe("ship");
  expect(result.summary.protection.configEdits).toEqual(["pytest.ini"]);
});

it("rejects invalid run-level protection globs before dispatch", async () => {
  await expect(
    run(
      () => {
        throw new Error("must not dispatch");
      },
      { protectedGlobs: [""] },
    ),
  ).rejects.toThrow("protectedGlobs");
});

it("keeps credential bytes out of protected test evidence", () => {
  put("tests/.env", "PRIVATE_SETTING=keep-private\n");
  put("tests/server.key", "private-key-bytes");
  const captured = protectionSnapshot(cwd);
  expect(captured.has("tests/.env")).toBe(false);
  expect(captured.has("tests/server.key")).toBe(false);
});
