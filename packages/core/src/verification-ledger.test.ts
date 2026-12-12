import { executionFixture } from "../../../test/helpers.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EvidenceStore, type TaskStatus } from "./index.js";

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
    store.ledgerAdd({
      kind: "check",
      task_id,
      command,
      exit_code,
      execution: executionFixture(),
      output: `${command} exited ${exit_code}`,
    });
  const claim = (text = "done", check_ids?: number[], task_id = "t") =>
    store.ledgerAdd({ kind: "claim", task_id, text, check_ids });
  const status = (task = "t"): TaskStatus => store.taskStatus(task);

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
      const rejected = store.ledgerAdd({
        kind: "check",
        task_id: "t",
        command: "npm test",
        exit_code: 0,
        provenance: "executed",
        output: "no tests ran",
        execution: {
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
      });
      claim("done", [rejected.id]);
      expect(status()).toMatchObject({
        verified: false,
        checks: [{ passed: false }],
      });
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

    it("allows runner writes while retaining the after digest", () => {
      change();
      store.ledgerAdd({
        kind: "check",
        task_id: "t",
        command: "npm test",
        exit_code: 0,
        execution: executionFixture({ afterDigest: "d".repeat(64) }),
        output: "1 passed",
      });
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
