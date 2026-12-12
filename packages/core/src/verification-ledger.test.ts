import { executionFixture } from "../../../test/helpers.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  EvidenceStore,
  type CheckExecution,
  type TaskStatus,
} from "./index.js";

const awsKey = "AKIA" + "FAKE".repeat(4);
const hash = "a".repeat(64);

describe("verification ledger", () => {
  let project: string;
  let store: EvidenceStore;
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), "agenthead-ledger-"));
    store = new EvidenceStore(project);
  });
  afterEach(() => {
    store.close();
    rmSync(project, { recursive: true, force: true, maxRetries: 10 });
  });

  const change = (task_id = "t", diff = "-a\n+b\n") =>
    store.ledgerAdd({ kind: "change", task_id, diff });
  const check = (exit_code: number, command = "npm test", task_id = "t") =>
    store.recordExecutedCheck(
      {
        task_id,
        command,
        exit_code,
        output: `${command} exited ${exit_code}`,
      },
      executionFixture(),
    );
  const claim = (text = "done", check_ids?: number[], task_id = "t") =>
    store.ledgerAdd({ kind: "claim", task_id, text, check_ids });
  const status = (task = "t"): TaskStatus => store.taskStatus(task);
  const withDb = <T>(write: boolean, fn: (db: Database.Database) => T): T => {
    const db = new Database(join(project, ".agenthead", "agenthead.db"), {
      readonly: !write,
    });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  const rawExecution = (id: number): string =>
    withDb(
      false,
      (db) =>
        (
          db
            .prepare("SELECT execution_json FROM ledger WHERE id = ?")
            .get(id) as { execution_json: string }
        ).execution_json,
    );
  /** Overwrite a check's stored metadata, as an older version or a bad edit might. */
  const setRawExecution = (id: number, json: string | null) =>
    withDb(true, (db) =>
      db
        .prepare("UPDATE ledger SET execution_json = ? WHERE id = ?")
        .run(json, id),
    );

  describe("entries", () => {
    it("stores each kind with its default provenance, in order", () => {
      const entries = [
        store.ledgerAdd({ kind: "fact", task_id: "t", text: "uses sqlite" }),
        store.ledgerAdd({ kind: "inference", task_id: "t", text: "so wal" }),
        change(),
        check(0),
        claim("done"),
      ];
      expect(entries.map((e) => [e.kind, e.provenance])).toEqual([
        ["fact", "observed"],
        ["inference", "inferred"],
        ["change", "observed"],
        ["check", "executed"],
        ["claim", "inferred"],
      ]);
      expect(entries.map((e) => e.id)).toEqual([1, 2, 3, 4, 5]);
      expect(store.ledgerEntries("t")).toEqual(entries);
    });

    it("keeps tasks apart", () => {
      store.ledgerAdd({ kind: "fact", task_id: "a", text: "x" });
      store.ledgerAdd({ kind: "fact", task_id: "b", text: "y" });
      expect(store.ledgerEntries("a").map((e) => e.text)).toEqual(["x"]);
      expect(store.ledgerEntries("none")).toEqual([]);
    });

    it("persists across reopening the store", () => {
      change();
      check(0);
      store.close();
      store = new EvidenceStore(project);
      expect(status().verified).toBe(true);
    });

    it("hashes an inline diff", () => {
      const entry = change("t", "-a\n+b\n");
      expect(entry.diff).toBe("-a\n+b\n");
      expect(entry.diff_hash).toMatch(/^[a-f0-9]{64}$/);
    });

    it("accepts a diff hash with the handle that recovers it", () => {
      const handle = `sha256:${hash}:0:10`;
      const entry = store.ledgerAdd({
        kind: "change",
        task_id: "t",
        diff_hash: hash,
        evidence_handle: handle,
      });
      expect(entry).toMatchObject({
        diff: null,
        diff_hash: hash,
        evidence_handle: handle,
      });
    });

    it("archives check output and records its hash and a handle that recovers it", () => {
      const entry = store.ledgerAdd({
        kind: "check",
        task_id: "t",
        command: "npm test",
        exit_code: 1,
        output: "2 failed",
      });
      expect(entry.output_hash).toMatch(/^[a-f0-9]{64}$/);
      expect(entry.evidence_handle).toBe(
        `sha256:${entry.output_hash}:0:${Buffer.byteLength("2 failed")}`,
      );
      expect(store.recover(entry.evidence_handle!).toString()).toBe("2 failed");
    });

    it("accepts an output hash alone", () => {
      const entry = store.ledgerAdd({
        kind: "check",
        task_id: "t",
        command: "npm test",
        exit_code: 0,
        output_hash: hash,
      });
      expect(entry).toMatchObject({ output_hash: hash, evidence_handle: null });
    });

    it.each([
      [{ kind: "fact", task_id: "t" }, /needs text/],
      [{ kind: "fact", task_id: "t", text: "" }, /needs text/],
      [{ kind: "fact", task_id: "t", text: "x", command: "ls" }, /cannot have/],
      [{ kind: "fact", task_id: "t", text: "x", check_ids: [1] }, /cannot/],
      [{ kind: "change", task_id: "t" }, /diff or a diff_hash/],
      [
        { kind: "change", task_id: "t", diff: "x", diff_hash: hash },
        /not both/,
      ],
      [{ kind: "change", task_id: "t", diff_hash: hash }, /evidence_handle/],
      [
        {
          kind: "change",
          task_id: "t",
          diff: "x",
          evidence_handle: `sha256:${hash}:0:1`,
        },
        /inline diff cannot have an evidence_handle/,
      ],
      [{ kind: "note", task_id: "t", text: "x" }, /Unknown ledger kind "note"/],
      [{ kind: "toString", task_id: "t", text: "x" }, /Unknown ledger kind/],
      [{ task_id: "t", text: "x" }, /Unknown ledger kind/],
      [
        { kind: "fact", task_id: "t", text: "x", provenance: "guessed" },
        /Unknown ledger provenance "guessed"/,
      ],
      [
        { kind: "change", task_id: "t", diff_hash: "zz", evidence_handle: "h" },
        /SHA-256/,
      ],
      [
        {
          kind: "change",
          task_id: "t",
          diff_hash: hash,
          evidence_handle: `sha256:${"b".repeat(64)}:0:1`,
        },
        /does not match/,
      ],
      [{ kind: "check", task_id: "t", exit_code: 0, output: "" }, /command/],
      [{ kind: "check", task_id: "t", command: "x", output: "" }, /exit_code/],
      [
        {
          kind: "check",
          task_id: "t",
          command: "x",
          exit_code: 0.5,
          output: "",
        },
        /exit_code/,
      ],
      [{ kind: "check", task_id: "t", command: "x", exit_code: 0 }, /output/],
      [
        {
          kind: "check",
          task_id: "t",
          command: "x",
          exit_code: 0,
          output: "o",
          output_hash: hash,
        },
        /not both/,
      ],
      [
        { kind: "check", task_id: "", command: "x", exit_code: 0, output: "" },
        /task_id/,
      ],
    ])("rejects an invalid entry %#", (input, message) => {
      expect(() => store.ledgerAdd(input as never)).toThrow(message);
      expect(store.ledgerEntries("t")).toEqual([]);
    });

    it("rejects a mismatched handle without storing the entry", () => {
      expect(() =>
        store.ledgerAdd({
          kind: "check",
          task_id: "t",
          command: "x",
          exit_code: 0,
          output_hash: hash,
          evidence_handle: `sha256:${"b".repeat(64)}:0:1`,
        }),
      ).toThrow(/does not match/);
      expect(store.ledgerEntries("t")).toEqual([]);
    });
  });

  describe("claims", () => {
    it("links a claim to checks of the same task, at creation or later", () => {
      const first = check(0, "npm test");
      const second = check(0, "npm run lint");
      const made = claim("tests pass", [first.id]);
      expect(made.check_ids).toEqual([first.id]);
      expect(store.ledgerLink(made.id, second.id).check_ids).toEqual([
        first.id,
        second.id,
      ]);
      // Linking twice changes nothing.
      expect(store.ledgerLink(made.id, second.id).check_ids).toEqual([
        first.id,
        second.id,
      ]);
    });

    it("refuses links to something that is not a check of the same task", () => {
      const fact = store.ledgerAdd({ kind: "fact", task_id: "t", text: "x" });
      const other = check(0, "npm test", "other");
      expect(() => claim("c", [fact.id])).toThrow(/not a check/);
      expect(() => claim("c", [999])).toThrow(/not a check/);
      expect(() => claim("c", [other.id])).toThrow(/different task/);
      expect(() => store.ledgerLink(fact.id, other.id)).toThrow(/not a claim/);
      // A refused claim is not left behind.
      expect(store.ledgerEntries("t")).toEqual([fact]);
    });
  });

  describe("taskStatus", () => {
    it("is unverified for a task with no entries", () => {
      expect(status()).toMatchObject({
        verified: false,
        changes: 0,
        checks: [],
        unverified_claims: [],
      });
    });

    it("reports a 'done' claim with no passing check as unverified", () => {
      change();
      const done = claim("the task is done");
      const result = status();
      expect(result.verified).toBe(false);
      expect(result.reasons).toContain(
        "no executed check recorded after the last change",
      );
      expect(result.unverified_claims).toEqual([done]);
    });

    it("keeps a claim unverified when it is linked only to a failing check", () => {
      change();
      const failing = check(1);
      const done = claim("done", [failing.id]);
      expect(status().unverified_claims).toEqual([done]);
    });

    it("needs a change, not just a passing check", () => {
      check(0);
      expect(status()).toMatchObject({
        verified: false,
        reasons: ["no change recorded"],
      });
    });

    it("needs a check, not just a change", () => {
      change();
      expect(status()).toMatchObject({ verified: false, changes: 1 });
    });

    it("fails an executed check whose executor metadata does not hold up", () => {
      change();
      check(0);
      expect(status().verified).toBe(true);
      const rejected = store.recordExecutedCheck(
        {
          task_id: "t",
          command: "npm test",
          exit_code: 0,
          output: "no tests ran",
        },
        {
          check_id: "c1",
          argv: ["npm", "test"],
          cwd: ".",
          treeDigest: "a".repeat(64),
          afterDigest: "a".repeat(64),
          signal: null,
          timedOut: false,
          stdoutHash: "b".repeat(64),
          stderrHash: "b".repeat(64),
          outputTruncated: false,
          countSource: "runner",
          collected: 0,
        },
      );
      claim("done", [rejected.id]);
      expect(status()).toMatchObject({
        verified: false,
        checks: [{ passed: false }],
      });
      // No rejection was stored: the reason comes from the shared rules.
      expect(status().reasons).toEqual([
        'check "npm test" last exited 0; zero tests collected',
      ]);
      expect(status().unverified_claims).toHaveLength(1);
    });

    it("passes an in-process executed check without metadata on its exit code", () => {
      change();
      store.ledgerAdd({
        kind: "check",
        task_id: "t",
        command: "semgrep --config p/ci",
        exit_code: 0,
        provenance: "executed",
        output: "0 findings",
      });
      expect(status().verified).toBe(true);
    });

    describe("requireExecutor", () => {
      const strict = () => store.taskStatus("t", { requireExecutor: true });
      const attested = (exit_code: number, command = "npm test") =>
        store.ledgerAdd({
          kind: "check",
          task_id: "t",
          command,
          exit_code,
          output: "by the caller",
        });

      it("ignores a check without executor metadata that the default accepts", () => {
        change();
        attested(0);
        expect(status().verified).toBe(true);
        expect(strict()).toMatchObject({
          verified: false,
          checks: [],
          reasons: ["no executor-run check recorded after the last change"],
        });
      });

      it("accepts an executor-run check", () => {
        change();
        check(0);
        expect(strict().verified).toBe(true);
      });

      it("does not let a later attested pass replace a failing executor run", () => {
        change();
        check(1);
        attested(0);
        expect(status().verified).toBe(true);
        expect(strict()).toMatchObject({
          verified: false,
          checks: [{ exit_code: 1, passed: false }],
        });
      });

      it("backs a claim only with an executor-run check", () => {
        change();
        const forged = attested(0);
        claim("done", [forged.id]);
        expect(strict().unverified_claims).toHaveLength(1);
        const real = check(0, "npm run build");
        claim("built", [real.id]);
        expect(strict().unverified_claims).toHaveLength(1);
      });

      it("still needs a change and the executor metadata to hold up", () => {
        check(0);
        expect(strict().reasons).toContain("no change recorded");
        change();
        store.recordExecutedCheck(
          { task_id: "t", command: "npm test", exit_code: 0, output: "slow" },
          executionFixture({ timedOut: true }),
        );
        expect(strict().verified).toBe(false);
      });
    });

    describe("who can record executor metadata", () => {
      it("is ignored by ledgerAdd, so strict status stays unverified", () => {
        change();
        // A JavaScript caller can pass what the types do not allow.
        const forged = store.ledgerAdd({
          kind: "check",
          task_id: "t",
          command: "npm test",
          exit_code: 0,
          output: "1 passed",
          execution: executionFixture({ countSource: "runner", collected: 1 }),
        } as never);
        expect(forged.execution).toBeUndefined();
        expect(store.ledgerEntries("t").at(-1)!.execution).toBeUndefined();
        expect(rawExecution(forged.id)).toBeNull();
        expect(status().verified).toBe(true);
        expect(store.taskStatus("t", { requireExecutor: true })).toMatchObject({
          verified: false,
          checks: [],
        });
      });

      it("is stored by recordExecutedCheck as an executed check", () => {
        change();
        const entry = store.recordExecutedCheck(
          { task_id: "t", command: "npm test", exit_code: 0, output: "ok" },
          executionFixture(),
        );
        expect(entry).toMatchObject({ kind: "check", provenance: "executed" });
        expect(entry.execution).toMatchObject({ check_id: "fixture-check" });
        expect(store.taskStatus("t", { requireExecutor: true }).verified).toBe(
          true,
        );
      });
    });

    describe("what is stored of an execution record", () => {
      it("keeps only the declared fields and redacts every string, with a custom filter", () => {
        const dir = mkdtempSync(join(tmpdir(), "agenthead-ledger-filter-"));
        const custom = new EvidenceStore(dir, {
          secretFilter: {
            patterns: [{ type: "internal", pattern: /CORP-[A-Z0-9]{8}/ }],
          },
        });
        try {
          custom.ledgerAdd({ kind: "change", task_id: "t", diff: "-a\n+b\n" });
          const entry = custom.recordExecutedCheck(
            { task_id: "t", command: "run", exit_code: 0, output: "ok" },
            {
              ...executionFixture({
                check_id: "id-CORP-ABCD1234",
                argv: ["run", "--key", "CORP-ABCD1234"],
                cwd: "/work/CORP-ABCD1234",
                treeRoot: "/work/CORP-ABCD1234",
                rejection: "saw CORP-ABCD1234",
                treeDigest: "CORP-ABCD1234",
                afterDigest: "CORP-ABCD1234",
                signal: "CORP-ABCD1234",
                stdoutHash: "CORP-ABCD1234",
                stderrHash: "CORP-ABCD1234",
              }),
              fullOutput: `output with ${awsKey} and CORP-ABCD1234`,
              evidenceHandle: "CORP-ABCD1234",
              extra: { nested: "CORP-ABCD1234" },
            } as never,
          );
          const stored = JSON.stringify(entry.execution);
          expect(stored).not.toContain("CORP-ABCD1234");
          expect(stored).not.toContain(awsKey);
          expect(entry.execution).not.toHaveProperty("fullOutput");
          expect(entry.execution).not.toHaveProperty("evidenceHandle");
          expect(entry.execution).not.toHaveProperty("extra");
          const db = new Database(join(dir, ".agenthead", "agenthead.db"));
          try {
            const { execution_json } = db
              .prepare("SELECT execution_json FROM ledger WHERE kind = 'check'")
              .get() as { execution_json: string };
            expect(execution_json).not.toContain("CORP-ABCD1234");
            expect(execution_json).not.toContain(awsKey);
            expect(execution_json).not.toContain("fullOutput");
            // A record stored before a pattern existed is redacted on read too.
            db.prepare(
              "UPDATE ledger SET execution_json = ? WHERE kind = 'check'",
            ).run(
              JSON.stringify(
                executionFixture({
                  check_id: "CORP-ABCD1234",
                  argv: ["CORP-ABCD1234"],
                  cwd: "CORP-ABCD1234",
                  treeRoot: "CORP-ABCD1234",
                  rejection: "CORP-ABCD1234",
                  treeDigest: "CORP-ABCD1234",
                  afterDigest: "CORP-ABCD1234",
                  signal: "CORP-ABCD1234",
                  stdoutHash: "CORP-ABCD1234",
                  stderrHash: "CORP-ABCD1234",
                }),
              ),
            );
            expect(
              JSON.stringify(custom.ledgerEntries("t").at(-1)!.execution),
            ).not.toContain("CORP-ABCD1234");
          } finally {
            db.close();
          }
        } finally {
          custom.close();
          rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
        }
      });

      it("keeps a null signal null", () => {
        change();
        expect(check(0).execution!.signal).toBeNull();
      });

      it("refuses to record something that is not an execution record", () => {
        change();
        expect(() =>
          store.recordExecutedCheck(
            { task_id: "t", command: "x", exit_code: 0, output: "ok" },
            { argv: "x" } as never,
          ),
        ).toThrow(/Invalid execution metadata/);
      });
    });

    describe("malformed or legacy stored metadata", () => {
      it.each([
        ["an empty object", "{}"],
        ["an array", "[]"],
        ["a null", "null"],
        ["a string argv", '{"argv":"x","cwd":1}'],
        ["a partial record", '{"check_id":"partial"}'],
        ["a number", "7"],
        [
          "a wrong field type",
          JSON.stringify(executionFixture({ timedOut: "no" as never })),
        ],
      ])(
        "decodes %s to a check that cannot verify, and never throws",
        (_n, json) => {
          change();
          const entry = check(0);
          setRawExecution(entry.id, json);
          expect(status()).toMatchObject({
            verified: false,
            checks: [{ passed: false }],
          });
          expect(status().reasons.join()).toContain(
            "invalid execution metadata",
          );
          expect(
            store.taskStatus("t", { requireExecutor: true }).verified,
          ).toBe(false);
          expect(store.ledgerEntries("t").at(-1)!.execution).toMatchObject({
            rejection: "invalid execution metadata",
          });
        },
      );

      it("fails closed on a legacy truncated record with no countSource", () => {
        change();
        const entry = check(0);
        const legacy: Partial<CheckExecution> = executionFixture({
          outputTruncated: true,
          exitCode: 0,
        });
        delete legacy.countSource;
        setRawExecution(entry.id, JSON.stringify(legacy));
        expect(status()).toMatchObject({
          verified: false,
          checks: [{ passed: false }],
        });
      });

      it("treats a legacy record with no countSource as exit-code only", () => {
        change();
        const entry = check(0);
        const legacy: Partial<CheckExecution> = executionFixture();
        delete legacy.countSource;
        setRawExecution(entry.id, JSON.stringify(legacy));
        expect(status().verified).toBe(true);
        expect(store.ledgerEntries("t").at(-1)!.execution).toMatchObject({
          countSource: "exit_code",
        });
      });
    });

    describe("execution metadata redaction", () => {
      // Each of these swallows a quote or a backslash of the serialized JSON.
      // The filter ignores values under four characters, so the literal
      // PASSWORD=abc"def from #255 only has to be stored; a longer one must
      // also be redacted.
      it.each([
        ['PASSWORD=abc"def', undefined],
        ['PASSWORD=hunter2abc"def', "hunter2abc"],
        [`--token="${awsKey}"`, awsKey],
        ["PASSWORD=abc\\def", "abc"],
      ])("stores argv %s without breaking the JSON", (arg, secret) => {
        change();
        const entry = store.recordExecutedCheck(
          { task_id: "t", command: "run", exit_code: 0, output: "ok" },
          executionFixture({
            argv: ["run", arg],
            cwd: `/work/${arg}`,
            treeRoot: `/work/${arg}`,
            rejection: `failed on ${arg}`,
          }),
        );
        const stored = entry.execution!;
        if (secret !== undefined)
          for (const value of [
            ...stored.argv,
            stored.cwd,
            stored.treeRoot!,
            stored.rejection!,
          ])
            expect(value).not.toContain(secret);
        expect(stored.argv[0]).toBe("run");
        expect(store.ledgerEntries("t").at(-1)!.execution).toEqual(stored);
        const row = rawExecution(entry.id);
        expect(() => JSON.parse(row)).not.toThrow();
        if (secret !== undefined) expect(row).not.toContain(secret);
      });
    });

    it("allows runner writes while retaining the after digest", () => {
      change();
      store.recordExecutedCheck(
        { task_id: "t", command: "npm test", exit_code: 0, output: "1 passed" },
        executionFixture({ afterDigest: "d".repeat(64) }),
      );
      expect(status().verified).toBe(true);
      expect(store.ledgerEntries("t")[1]!.execution?.afterDigest).toBe(
        "d".repeat(64),
      );
    });

    it("is verified by a change followed by a passing executed check", () => {
      change();
      const passed = check(0);
      const done = claim("done", [passed.id]);
      expect(status()).toEqual({
        task_id: "t",
        verified: true,
        reasons: [],
        changes: 1,
        checks: [
          { id: passed.id, command: "npm test", exit_code: 0, passed: true },
        ],
        unverified_claims: [],
      });
      expect(done.check_ids).toEqual([passed.id]);
    });

    it("ignores a check that ran before the change", () => {
      check(0);
      change();
      expect(status()).toMatchObject({ verified: false, checks: [] });
    });

    it("voids earlier checks when a later change is made", () => {
      change();
      const passed = check(0);
      const done = claim("done", [passed.id]);
      change("t", "-b\n+c\n");
      expect(status().verified).toBe(false);
      expect(status().unverified_claims).toEqual([store.ledgerEntries("t")[2]]);
      expect(done.check_ids).toEqual([passed.id]);
      check(0);
      expect(status().verified).toBe(true);
    });

    it("is not verified when a failing check follows a passing one", () => {
      change();
      const passed = check(0);
      const done = claim("done", [passed.id]);
      const failed = check(1);
      const result = status();
      expect(result.verified).toBe(false);
      expect(result.checks).toEqual([
        { id: failed.id, command: "npm test", exit_code: 1, passed: false },
      ]);
      expect(result.reasons).toEqual(['check "npm test" last exited 1']);
      // The earlier pass no longer backs the claim.
      expect(result.unverified_claims.map((c) => c.id)).toEqual([done.id]);
    });

    it("backs a claim only with the latest run of its command", () => {
      change();
      const first = check(0);
      const old = claim("done", [first.id]);
      check(1);
      const latest = check(0);
      const current = claim("done again", [latest.id]);
      const result = status();
      expect(result.verified).toBe(true);
      // The first pass was overturned and the command later passed again, but
      // only the latest pass backs a claim.
      expect(result.unverified_claims.map((c) => c.id)).toEqual([old.id]);
      expect(result.unverified_claims).not.toContainEqual(current);
    });

    it("does not back a claim with an older pass that a later pass replaced", () => {
      change();
      const first = check(0);
      const old = claim("done", [first.id]);
      check(0);
      expect(status().unverified_claims.map((c) => c.id)).toEqual([old.id]);
    });

    it("backs a claim with the latest passing run of each command it links", () => {
      change();
      const lint = check(0, "npm run lint");
      check(0, "npm test");
      const done = claim("lint is clean", [lint.id]);
      expect(status().unverified_claims).toEqual([]);
      expect(done.check_ids).toEqual([lint.id]);
    });

    it("recovers when the failing command passes again", () => {
      change();
      check(1);
      check(0);
      expect(status().verified).toBe(true);
    });

    it("keeps a failure standing until that same command passes", () => {
      change();
      check(1, "npm run lint");
      check(0, "npm test");
      const result = status();
      expect(result.verified).toBe(false);
      expect(result.reasons).toEqual(['check "npm run lint" last exited 1']);
      check(0, "npm run lint");
      expect(status().verified).toBe(true);
    });

    it.each(["inferred", "reported", "imported"] as const)(
      "does not verify with %s checks or back claims with them",
      (provenance) => {
        change();
        const reported = store.ledgerAdd({
          kind: "check",
          task_id: "t",
          command: "npm test",
          exit_code: 0,
          output: "ok",
          provenance,
        });
        claim("tests passed", [reported.id]);
        expect(status().verified).toBe(false);
        expect(status().checks).toEqual([]);
        expect(status().unverified_claims).toHaveLength(1);
      },
    );

    it("is scoped to its own task", () => {
      change("a");
      check(0, "npm test", "b");
      expect(status("a").verified).toBe(false);
      expect(status("b").verified).toBe(false);
    });
  });

  describe("secret filtering", () => {
    it("redacts what it stores, in the database and on the way out", () => {
      const entry = store.ledgerAdd({
        kind: "check",
        task_id: "t",
        command: `deploy --key ${awsKey}`,
        exit_code: 0,
        output: `token ${awsKey}`,
        text: `key ${awsKey}`,
        produced_by: awsKey,
      });
      store.ledgerAdd({
        kind: "change",
        task_id: "t",
        diff: `+key=${awsKey}\n`,
      });
      store.ledgerAdd({ kind: "claim", task_id: "t", text: `has ${awsKey}` });
      store.ledgerAdd({ kind: "fact", task_id: "t", text: `has ${awsKey}` });
      expect(entry.command).toContain("[REDACTED:aws-access-key]");
      expect(JSON.stringify(store.ledgerEntries("t"))).not.toContain(awsKey);
      expect(store.recover(entry.evidence_handle!).toString()).not.toContain(
        awsKey,
      );
      const db = new Database(join(project, ".agenthead", "agenthead.db"), {
        readonly: true,
      });
      try {
        for (const table of ["ledger", "ledger_claim_checks"]) {
          expect(
            JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()),
          ).not.toContain(awsKey);
        }
      } finally {
        db.close();
      }
    });

    it("hashes the filtered diff, so the hash matches what was stored", () => {
      const clean = store.ledgerAdd({
        kind: "change",
        task_id: "t",
        diff: "+x",
      });
      const dirty = store.ledgerAdd({
        kind: "change",
        task_id: "t",
        diff: `+${awsKey}`,
      });
      expect(dirty.diff).toBe("+[REDACTED:aws-access-key]");
      expect(dirty.diff_hash).not.toBe(clean.diff_hash);
    });

    it("finds a task whose id needed redacting", () => {
      store.ledgerAdd({ kind: "fact", task_id: `job-${awsKey}`, text: "x" });
      expect(store.ledgerEntries(`job-${awsKey}`)).toHaveLength(1);
      expect(store.taskStatus(`job-${awsKey}`).task_id).not.toContain(awsKey);
    });
  });
});
