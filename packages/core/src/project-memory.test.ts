import { symlinkSync } from "../../../test/helpers.js";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  EvidenceStore,
  ForbiddenContentError,
  StorageSymlinkError,
  UnknownRecordError,
} from "./index.js";

// Low-entropy fakes, so each provider rule is exercised on its own.
const awsKey = "AKIA" + "FAKE".repeat(4);
const github = "ghp_" + "FakeGh".repeat(6);
const dbPassword = "fakePasswordForMemoryTest";
const connection = `postgres://fake:${dbPassword}@db.invalid/test`;
// The same key, base64-encoded and in fullwidth letters.
const encodedKey = Buffer.from(awsKey).toString("base64");
const wideKey = awsKey.replace(/[!-~]/g, (char) =>
  String.fromCodePoint(char.codePointAt(0)! + 0xfee0),
);

const evidence = {
  kind: "doc",
  content: "SQLite keeps each project's store in one file.",
  source: { type: "url", url: "https://example.org/sqlite" },
  provenance: "observed",
  produced_by: "tester",
  task_id: "memory",
} as const;

describe("project memory", () => {
  let directory: string;
  let project: string;
  let store: EvidenceStore;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "agenthead-memory-"));
    project = join(directory, "project");
    mkdirSync(project);
    store = new EvidenceStore(project);
  });
  afterEach(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
  });

  /** Every file the store keeps on disk, including the live WAL. */
  function storeFiles(): string {
    const agenthead = join(project, ".agenthead");
    return readdirSync(agenthead, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        readFileSync(join(entry.parentPath, entry.name), "latin1"),
      )
      .join("\n");
  }

  describe("decisions", () => {
    it("records decisions with evidence links and keeps them across reopens", () => {
      const record = store.put(evidence);
      const first = store.memory.addDecision({
        title: "  Store memory in SQLite  ",
        body: "One database per project.\n\nNo server to run.",
        links: [record.id, record.id],
      });
      expect(first).toEqual({
        id: "D1",
        title: "Store memory in SQLite",
        body: "One database per project.\n\nNo server to run.",
        status: "accepted",
        supersedes: null,
        superseded_by: null,
        links: [record.id],
        created_at: expect.any(String),
      });
      expect(new Date(first.created_at).toISOString()).toBe(first.created_at);
      const proposed = store.memory.addDecision({
        title: "Index decisions for search",
        status: "proposed",
      });
      expect(proposed).toMatchObject({
        id: "D2",
        body: "",
        status: "proposed",
        links: [],
      });

      store.close();
      store = new EvidenceStore(project);
      expect(store.memory.getDecision("D1")).toEqual(first);
      expect(store.memory.getDecision("d2")).toEqual(proposed);
      expect(store.memory.getDecision("D3")).toBeUndefined();
      expect(store.memory.listDecisions()).toEqual([first, proposed]);
    });

    it("supersedes a decision once and reports both ends of the chain", () => {
      const old = store.memory.addDecision({ title: "Keep blobs in git" });
      const next = store.memory.addDecision({
        title: "Keep blobs under .agenthead",
        supersedes: old.id,
      });
      expect(next).toMatchObject({
        id: "D2",
        status: "accepted",
        supersedes: "D1",
        superseded_by: null,
      });
      expect(store.memory.getDecision("D1")).toMatchObject({
        status: "superseded",
        superseded_by: "D2",
      });
      expect(() =>
        store.memory.addDecision({ title: "Again", supersedes: "D1" }),
      ).toThrow("Decision D1 is already superseded by D2");
      expect(() =>
        store.memory.addDecision({ title: "Again", supersedes: "D9" }),
      ).toThrow(
        expect.objectContaining({
          name: "UnknownRecordError",
          kind: "decision",
          id: "D9",
        }),
      );

      const rejected = store.memory.addDecision({
        title: "Use a server database",
        status: "rejected",
      });
      const ids = (status?: "accepted" | "superseded" | "rejected") =>
        store.memory.listDecisions(status && { status }).map(({ id }) => id);
      expect(ids()).toEqual(["D1", "D2", rejected.id]);
      expect(ids("accepted")).toEqual(["D2"]);
      expect(ids("superseded")).toEqual(["D1"]);
      expect(ids("rejected")).toEqual(["D3"]);
    });
  });

  describe("tasks", () => {
    it("adds a task, then replaces its title, status and notes and adds links", () => {
      const a = store.put(evidence);
      const b = store.put({ ...evidence, content: "A second note." });
      const task = store.memory.addTask({
        title: "Write the migration",
        links: [a.id],
      });
      expect(task).toEqual({
        id: "T1",
        title: "Write the migration",
        status: "open",
        notes: "",
        links: [a.id],
        created_at: expect.any(String),
        updated_at: task.created_at,
      });

      const started = store.memory.updateTask("T1", {
        status: "in_progress",
        notes: "Schema drafted.\n\tTables are STRICT.",
        links: [b.id, a.id],
      });
      expect(started).toEqual({
        ...task,
        status: "in_progress",
        notes: "Schema drafted.\n\tTables are STRICT.",
        links: [a.id, b.id],
        updated_at: expect.any(String),
      });
      expect(started.updated_at >= task.updated_at).toBe(true);
      const done = store.memory.updateTask("t1", {
        title: "Write migration 4",
        status: "done",
      });
      expect(done).toMatchObject({
        title: "Write migration 4",
        status: "done",
        notes: started.notes,
        links: [a.id, b.id],
      });

      const blocked = store.memory.addTask({
        title: "Wait for the ledger",
        status: "blocked",
        notes: "Needs #37.",
      });
      expect(store.memory.listTasks()).toEqual([done, blocked]);
      expect(store.memory.listTasks({ status: "done" })).toEqual([done]);
      expect(store.memory.listTasks({ status: "open" })).toEqual([]);
      expect(store.memory.getTask("T2")).toEqual(blocked);
      expect(store.memory.getTask("T3")).toBeUndefined();
      expect(store.memory.updateTask("T2", { notes: "" }).notes).toBe("");
    });
  });

  describe("evidence links", () => {
    function source(name: string, text: string) {
      writeFileSync(join(project, name), text);
      return store.put({
        ...evidence,
        kind: "source",
        content: text,
        source: { type: "file", path: name, start_line: 1, end_line: 1 },
      });
    }

    /** Remove evidence behind the store's back, as a restore or edit might. */
    function deleteEvidence(id: string): void {
      const db = new Database(join(project, ".agenthead", "agenthead.db"));
      try {
        db.prepare("DELETE FROM evidence WHERE id = ?").run(id);
      } finally {
        db.close();
      }
    }

    it("finds the decisions and tasks that cite a piece of evidence", () => {
      const shared = store.put(evidence);
      const other = store.put({ ...evidence, content: "Another note." });
      const first = store.memory.addDecision({
        title: "Use SQLite",
        links: [shared.id],
      });
      store.memory.addDecision({ title: "Unrelated", links: [other.id] });
      const task = store.memory.addTask({
        title: "Write it",
        links: [other.id],
      });
      const later = store.memory.addDecision({
        title: "Use WAL",
        supersedes: first.id,
        links: [other.id, shared.id],
      });
      const updated = store.memory.updateTask(task.id, { links: [shared.id] });

      const citing = store.memory.citing(shared.id);
      expect(citing).toEqual({
        decisions: [
          { ...first, status: "superseded", superseded_by: "D3" },
          later,
        ],
        tasks: [updated],
      });
      expect(updated.links).toEqual([other.id, shared.id]);
      expect(store.memory.citing(other.id)).toMatchObject({
        decisions: [{ id: "D2" }, { id: "D3" }],
        tasks: [{ id: "T1" }],
      });
      const unlinked = store.put({ ...evidence, content: "Never cited." });
      expect(store.memory.citing(unlinked.id)).toEqual({
        decisions: [],
        tasks: [],
      });
    });

    it("refuses an id the store does not hold and nothing links to", () => {
      expect(() => store.memory.citing("nope")).toThrow(
        expect.objectContaining({
          name: "UnknownRecordError",
          kind: "evidence",
          id: "nope",
        }),
      );
      expect(() => store.memory.citing(awsKey)).toThrow(
        expect.objectContaining({
          id: "[REDACTED:aws-access-key]",
          message: expect.not.stringContaining(awsKey),
        }),
      );
      for (const bad of ["", 7, undefined]) {
        expect(() => store.memory.citing(bad as never)).toThrow(TypeError);
      }
    });

    it("reports links to stale and missing evidence, decisions first", () => {
      const fresh = store.put(evidence);
      const changed = source("schema.sql", "CREATE TABLE a (b);\n");
      const deleted = source("old.sql", "DROP TABLE a;\n");
      const kept = source("kept.sql", "SELECT 1;\n");
      const removed = store.put({ ...evidence, content: "Soon gone." });
      store.memory.addTask({
        title: "Task",
        links: [removed.id, fresh.id, deleted.id],
      });
      store.memory.addDecision({
        title: "Decision",
        links: [fresh.id, changed.id, removed.id, kept.id],
      });
      expect(store.memory.staleLinks()).toEqual([]);

      // No markStale call: the report hashes the linked files itself.
      writeFileSync(join(project, "schema.sql"), "CREATE TABLE a (c);\n");
      rmSync(join(project, "old.sql"));
      deleteEvidence(removed.id);
      expect(store.memory.staleLinks()).toEqual([
        { record: "D1", evidence: changed.id, reason: "stale" },
        { record: "D1", evidence: removed.id, reason: "missing" },
        { record: "T1", evidence: removed.id, reason: "missing" },
        { record: "T1", evidence: deleted.id, reason: "stale" },
      ]);
      expect(store.get(changed.id)?.stale).toBe(true);
      expect(store.get(kept.id)?.stale).toBe(false);

      // A file the boundary now refuses is left as last recorded.
      rmSync(join(project, "kept.sql"));
      writeFileSync(join(directory, "outside.sql"), "SELECT 2;\n");
      symlinkSync(join(directory, "outside.sql"), join(project, "kept.sql"));
      expect(store.memory.staleLinks()).toHaveLength(4);
      expect(store.get(kept.id)?.stale).toBe(false);
      // Records still list and find the link to missing evidence.
      expect(store.memory.getTask("T1")!.links).toEqual([
        removed.id,
        fresh.id,
        deleted.id,
      ]);
      expect(store.memory.citing(removed.id)).toMatchObject({
        decisions: [{ id: "D1" }],
        tasks: [{ id: "T1" }],
      });
    });

    it("stores the evidence's own id once, whichever form the caller gives", () => {
      const masked = store.put({ ...evidence, id: awsKey });
      store.memory.addTask({ title: "Masked", links: [awsKey, masked.id] });
      expect(store.memory.getTask("T1")!.links).toEqual([masked.id]);
      expect(store.memory.citing(awsKey).tasks).toHaveLength(1);
      expect(store.memory.citing(masked.id).tasks).toHaveLength(1);

      const plain = store.put({ ...evidence, id: "local-token-plain" });
      store.memory.addDecision({ title: "Plain", links: [plain.id] });
      store.close();
      store = new EvidenceStore(project, {
        secretFilter: {
          patterns: [{ type: "local-token", pattern: /local-token-[a-z]+/ }],
        },
      });
      // A stricter policy masks the id on the way out, and the masked form
      // still finds the link, adds nothing new and reports it if it goes.
      const [link] = store.memory.getDecision("D1")!.links;
      expect(link).toMatch(/^\[REDACTED:evidence-id\]:[a-f0-9]{64}$/);
      expect(store.memory.citing(link!).decisions).toHaveLength(1);
      store.memory.addTask({
        title: "Again",
        links: [link!, "local-token-plain"],
      });
      expect(store.memory.getTask("T2")!.links).toEqual([link]);
      deleteEvidence("local-token-plain");
      expect(store.memory.staleLinks()).toEqual([
        { record: "D1", evidence: link, reason: "missing" },
        { record: "T2", evidence: link, reason: "missing" },
      ]);
    });

    it("upgrades version 4 memory and keeps every link", () => {
      store.close();
      const file = join(project, ".agenthead", "agenthead.db");
      rmSync(join(project, ".agenthead"), {
        recursive: true,
        force: true,
        maxRetries: 10,
      });
      mkdirSync(join(project, ".agenthead"));
      const db = new Database(file);
      try {
        db.exec(
          readFileSync(
            new URL("./fixtures/schema-v4.sql", import.meta.url),
            "utf8",
          ),
        );
        const put = db.prepare(
          `INSERT INTO evidence (
             id, kind, content, content_hash, source, extracted_at, provenance,
             produced_by, task_id, stale
           ) VALUES (?, 'doc', 'text', 'digest', '{}', 'then', 'observed', 'tester', 'task', ?)`,
        );
        put.run("e-fresh", 0);
        put.run("e-stale", 1);
        db.prepare(
          `INSERT INTO memory_decisions (title, body, status, supersedes, links, created_at)
           VALUES ('Keep', 'Why.', 'accepted', NULL, '["e-fresh","e-stale","e-gone"]', 'then')`,
        ).run();
        db.prepare(
          `INSERT INTO memory_tasks (title, status, notes, links, created_at, updated_at)
           VALUES ('Follow up', 'open', '', '["e-stale"]', 'then', 'then')`,
        ).run();
      } finally {
        db.close();
      }

      store = new EvidenceStore(project);
      expect(store.memory.getDecision("D1")).toEqual({
        id: "D1",
        title: "Keep",
        body: "Why.",
        status: "accepted",
        supersedes: null,
        superseded_by: null,
        links: ["e-fresh", "e-stale", "e-gone"],
        created_at: "then",
      });
      expect(store.memory.citing("e-stale")).toMatchObject({
        decisions: [{ id: "D1" }],
        tasks: [{ id: "T1", links: ["e-stale"] }],
      });
      expect(store.memory.staleLinks()).toEqual([
        { record: "D1", evidence: "e-stale", reason: "stale" },
        { record: "D1", evidence: "e-gone", reason: "missing" },
        { record: "T1", evidence: "e-stale", reason: "stale" },
      ]);
      expect(
        store.memory.updateTask("T1", { links: ["e-fresh"] }).links,
      ).toEqual(["e-stale", "e-fresh"]);
    });
  });

  describe("isolation", () => {
    it.each([
      ["a sibling", (directory: string) => join(directory, "sibling")],
      ["a nested", (directory: string) => join(directory, "project", "sub")],
    ])("keeps %s project's decisions and tasks apart", (_name, path) => {
      const root = path(directory);
      mkdirSync(root);
      const other = new EvidenceStore(root);
      try {
        const mine = store.put(evidence);
        store.memory.addDecision({ title: "Mine only", links: [mine.id] });
        store.memory.addTask({ title: "My task" });
        expect(other.memory.listDecisions()).toEqual([]);
        expect(other.memory.listTasks()).toEqual([]);
        expect(other.memory.getDecision("D1")).toBeUndefined();
        expect(other.memory.getTask("T1")).toBeUndefined();

        // The same id names a different record in each project.
        other.memory.addDecision({ title: "Theirs" });
        expect(other.memory.getDecision("D1")!.title).toBe("Theirs");
        expect(store.memory.getDecision("D1")!.title).toBe("Mine only");
        // Another project's evidence and tasks cannot be reached by id.
        expect(() =>
          other.memory.addTask({ title: "Borrow", links: [mine.id] }),
        ).toThrow(UnknownRecordError);
        expect(() => other.memory.updateTask("T1", { status: "done" })).toThrow(
          UnknownRecordError,
        );
        expect(store.memory.getTask("T1")!.status).toBe("open");
      } finally {
        other.close();
      }
    });

    it("uses the real project's memory through a symlinked root", () => {
      store.memory.addDecision({ title: "Real project" });
      const link = join(directory, "link");
      symlinkSync(project, link);
      const viaLink = new EvidenceStore(link);
      try {
        expect(viaLink.memory.listDecisions().map((d) => d.title)).toEqual([
          "Real project",
        ]);
        viaLink.memory.addTask({ title: "Through the link" });
      } finally {
        viaLink.close();
      }
      expect(store.memory.listTasks().map((t) => t.title)).toEqual([
        "Through the link",
      ]);
      expect(readdirSync(directory).sort()).toEqual(["link", "project"]);

      // A root that links to a directory inside another project is its own project.
      mkdirSync(join(project, "sub"));
      symlinkSync(join(project, "sub"), join(directory, "sub-link"));
      const sub = new EvidenceStore(join(directory, "sub-link"));
      try {
        expect(sub.memory.listDecisions()).toEqual([]);
        expect(sub.memory.listTasks()).toEqual([]);
      } finally {
        sub.close();
      }
    });

    it("refuses a store directory that links to another project's", () => {
      store.memory.addDecision({ title: "Not for others" });
      const thief = join(directory, "thief");
      mkdirSync(thief);
      symlinkSync(join(project, ".agenthead"), join(thief, ".agenthead"));
      expect(() => new EvidenceStore(thief)).toThrow(StorageSymlinkError);
    });
  });

  describe("field policy", () => {
    it("refuses credentials in every text field without storing or echoing them", () => {
      const task = store.memory.addTask({ title: "Rotate keys" });
      const attempts: [string, string, string, () => unknown][] = [
        [
          "title",
          awsKey,
          "aws-access-key",
          () => store.memory.addDecision({ title: `Rotate ${awsKey}` }),
        ],
        [
          "body",
          dbPassword,
          "connection-string",
          () =>
            store.memory.addDecision({
              title: "Rotate",
              body: `Use ${connection}`,
            }),
        ],
        [
          "title",
          github,
          "github-token",
          () => store.memory.addTask({ title: `Revoke ${github}` }),
        ],
        [
          "notes",
          github,
          "github-token",
          () =>
            store.memory.addTask({ title: "Revoke", notes: `token=${github}` }),
        ],
        [
          "title",
          awsKey,
          "aws-access-key",
          () => store.memory.updateTask(task.id, { title: awsKey }),
        ],
        [
          "notes",
          awsKey,
          "aws-access-key",
          () => store.memory.updateTask(task.id, { notes: `key ${awsKey}` }),
        ],
        [
          "body",
          encodedKey,
          "aws-access-key",
          () =>
            store.memory.addDecision({
              title: "Rotate",
              body: `AWS_ACCESS_KEY_ID: ${encodedKey}`,
            }),
        ],
        [
          "notes",
          wideKey,
          "aws-access-key",
          () => store.memory.updateTask(task.id, { notes: `key ${wideKey}` }),
        ],
      ];
      for (const [field, secret, type, attempt] of attempts) {
        expect(attempt, `${field} ${type}`).toThrow(
          expect.objectContaining({
            name: "ForbiddenContentError",
            field,
            reason: "credential",
            types: expect.arrayContaining([type]),
            message: expect.not.stringContaining(secret),
          }),
        );
      }
      expect(store.memory.listDecisions()).toEqual([]);
      expect(store.memory.listTasks()).toEqual([task]);
      for (const secret of [awsKey, github, dbPassword, encodedKey, wideKey]) {
        expect(storeFiles()).not.toContain(
          Buffer.from(secret).toString("latin1"),
        );
      }
    });

    it("accepts quoted redaction markers and ordinary identifiers", () => {
      const body =
        "The request log showed [REDACTED:aws-access-key] twice. " +
        "Commit 0123456789abcdef0123456789abcdef01234567, " +
        "request 123e4567-e89b-12d3-a456-426614174000, " +
        "file packages/core/src/project-memory.ts.";
      expect(
        store.memory.addDecision({ title: "Quote redacted logs", body }).body,
      ).toBe(body);
    });

    it.each([
      ["<thinking>The user wants a cache.</thinking>", "reasoning-tag"],
      ["Answer follows </think> here", "reasoning-tag"],
      ["<reasoning effort='high'>step one", "reasoning-tag"],
      ["<thinking>", "reasoning-tag"],
      ["<scratchpad>", "reasoning-tag"],
      ["<chain-of-thought>", "reasoning-tag"],
      ["< thinking >the user wants a cache", "reasoning-tag"],
      ["</ think>", "reasoning-tag"],
      ["<  scratchpad  >", "reasoning-tag"],
      ["&lt;thinking&gt;maybe a cache&lt;/thinking&gt;", "reasoning-tag"],
      ["&LT;think&GT;", "reasoning-tag"],
      ["&lt; /think &gt;", "reasoning-tag"],
      ["&#60;scratchpad&#62;", "reasoning-tag"],
      ["&#x3C;reasoning&#x3e;", "reasoning-tag"],
      ["&#060;think&#0062;", "reasoning-tag"],
      ["&lt;thinking&gt", "reasoning-tag"],
      ['{"type": "thinking", "thinking": "Let me see"}', "reasoning-block"],
      ['{"type":"redacted_thinking","data":"EuYB"}', "reasoning-block"],
      ["{'type': 'thinking', 'thinking': 'Let me see'}", "reasoning-block"],
      ["{'type': \"redacted_thinking\"}", "reasoning-block"],
      ["{&quot;type&quot;: &quot;thinking&quot;}", "reasoning-block"],
      ['{"reasoning_content": "First, the store"}', "reasoning-field"],
      ["{'reasoning_content': 'First, the store'}", "reasoning-field"],
      ["{'reasoning': \"The cheaper option\"}", "reasoning-field"],
      ["{&#39;thinking&#39;: &#39;hmm&#39;}", "reasoning-field"],
      ['{"reasoning": "The cheaper option"}', "reasoning-field"],
      ["Thought: I should call search.\nAction: search", "reasoning-label"],
      ["Plan\n  - Thinking: maybe cache it", "reasoning-label"],
      ["Chain of thought: a, then b", "reasoning-label"],
    ])("refuses model reasoning %j", (text, type) => {
      const refused = expect.objectContaining({
        name: "ForbiddenContentError",
        reason: "model-reasoning",
        types: expect.arrayContaining([type]),
      });
      expect(() =>
        store.memory.addDecision({ title: "Cache", body: text }),
      ).toThrow(refused);
      expect(() =>
        store.memory.addTask({ title: "Cache", notes: text }),
      ).toThrow(refused);
      if (!text.includes("\n")) {
        expect(() => store.memory.addTask({ title: text })).toThrow(refused);
      }
      expect(store.memory.listDecisions()).toEqual([]);
      expect(store.memory.listTasks()).toEqual([]);
    });

    it.each([
      "Rationale: SQLite needs no server.",
      "Reasoning: we chose SQLite because it needs no server.",
      'Enable "thinking": {"type": "enabled", "budget_tokens": 2000} for the planner.',
      'The bench agent sends {"reasoning": {"effort": "low"}}.',
      "Thoughts from the review are in the linked evidence.",
      "We discussed the thinking behind the API.",
      "Enable 'thinking': {'type': 'enabled'} for the planner.",
      "The bench agent sends {'reasoning': {'effort': 'low'}}.",
      "Escape &lt;b&gt; and &amp; in titles; x &lt; y &gt; z; it&#39;s &quot;fine&quot;.",
      "Compare a < b with c > d, and <b>bold</b> or <thinker> tags.",
      "&lt;thinkers&gt; and &lt;/b&gt; and &#9999; and &#x110000; stay.",
    ])("keeps rationale and settings %j", (body) => {
      expect(store.memory.addDecision({ title: "Why", body }).body).toBe(body);
    });

    it("rejects unknown fields, wrong types, bad statuses, ids and sizes", () => {
      const task = store.memory.addTask({ title: "Existing" });
      const linked = store.put(evidence);
      const memory = store.memory;
      const cases: [() => unknown, RegExp | typeof UnknownRecordError][] = [
        [
          () => memory.addDecision({ title: "x", reasoning: "y" } as never),
          /Unknown decision field "reasoning"/,
        ],
        [
          () => memory.addTask({ title: "x", password: "y" } as never),
          /Unknown task field "password"/,
        ],
        [
          () => memory.updateTask("T1", { thinking: "y" } as never),
          /Unknown task update field "thinking"/,
        ],
        [() => memory.addDecision(null as never), /must be an object/],
        [() => memory.addDecision([] as never), /must be an object/],
        [() => memory.addDecision({} as never), /title must be a string/],
        [() => memory.addDecision({ title: 5 } as never), /must be a string/],
        [() => memory.addDecision({ title: " \t " }), /must not be empty/],
        [
          () => memory.addDecision({ title: "x".repeat(201) }),
          /title is longer than 200 characters/,
        ],
        [() => memory.addDecision({ title: "a\nb" }), /control characters/],
        [
          () => memory.addDecision({ title: "x", body: "\u001b[31mred" }),
          /body contains control characters/,
        ],
        [
          () => memory.addTask({ title: "x", notes: "a\u0000b" }),
          /notes contains control characters/,
        ],
        [
          () => memory.addTask({ title: "x", notes: "y".repeat(20_001) }),
          /notes is longer than 20000 characters/,
        ],
        [
          () =>
            memory.addDecision({ title: "x", status: "superseded" } as never),
          /status must be one of proposed, accepted, rejected/,
        ],
        [
          () => memory.addTask({ title: "x", status: "finished" } as never),
          /status must be one of open, in_progress/,
        ],
        [
          () => memory.addDecision({ title: "x", supersedes: "1" }),
          /Invalid decision id/,
        ],
        [
          () => memory.addDecision({ title: "x", links: "id" } as never),
          /links must be an array/,
        ],
        [
          () => memory.addDecision({ title: "x", links: [""] }),
          /links must be an array/,
        ],
        [
          () => memory.addDecision({ title: "x", links: ["missing"] }),
          /No evidence "missing" in this project/,
        ],
        [
          () =>
            memory.addTask({ title: "x", links: Array(51).fill(linked.id) }),
          /at most 50 evidence ids/,
        ],
        [() => memory.updateTask("T1", {}), /Nothing to update/],
        [
          () => memory.updateTask("T1", { notes: undefined }),
          /Nothing to update/,
        ],
        [() => memory.updateTask("T9", { status: "done" }), UnknownRecordError],
        [() => memory.updateTask("D1", { status: "done" }), /Invalid task id/],
        [() => memory.getDecision("D0"), /Invalid decision id/],
        [() => memory.getTask("T1x"), /Invalid task id/],
        [
          () => memory.listDecisions({ status: "open" } as never),
          /status must be one of/,
        ],
        [
          () => memory.listTasks({ state: "open" } as never),
          /Unknown task filter field "state"/,
        ],
      ];
      for (const [attempt, error] of cases) {
        expect(attempt, String(error)).toThrow(error);
      }
      expect(memory.listDecisions()).toEqual([]);
      expect(memory.listTasks()).toEqual([task]);
    });

    it.each([
      "<" + "a".repeat(19_999),
      "<think " + " ".repeat(19_993),
      "<think ".repeat(2_857),
      '"type"' + " ".repeat(19_994),
      "-#*> \t".repeat(3_333),
      "thought ".repeat(2_500),
      "<" + " ".repeat(19_999),
      "</" + " ".repeat(19_998),
      "< ".repeat(10_000),
      "&lt;think ".repeat(2_000),
      "&lt;".repeat(5_000),
      "&#" + "0".repeat(19_998),
      "&#0".repeat(6_666),
      "&#x" + "0".repeat(19_997),
    ])(
      "checks adversarial text at the length limit in under a second %#",
      (notes) => {
        const start = performance.now();
        try {
          store.memory.addTask({ title: "Probe", notes });
        } catch {
          // Refusing the text is fine; only the time matters here.
        }
        expect(performance.now() - start).toBeLessThan(1000);
      },
    );

    it("keeps credentials out of the errors for bad field names and links", () => {
      expect(() =>
        store.memory.addTask({ title: "x", [awsKey]: "y" } as never),
      ).toThrow(
        expect.objectContaining({
          message: expect.not.stringContaining(awsKey),
        }),
      );
      expect(() =>
        store.memory.addTask({ title: "x", links: [awsKey] }),
      ).toThrow(
        expect.objectContaining({
          name: "UnknownRecordError",
          id: "[REDACTED:aws-access-key]",
          message: expect.not.stringContaining(awsKey),
        }),
      );
    });
  });

  describe("secret redaction on read", () => {
    const stricter = {
      secretFilter: {
        patterns: [{ type: "local-token", pattern: /local-token-[a-z]+/ }],
      },
    };

    it("redacts rows written under a weaker policy when read under a stricter one", () => {
      const decision = store.memory.addDecision({
        title: "Use local-token-alpha",
        body: "Rotate local-token-alpha weekly.",
      });
      const task = store.memory.addTask({
        title: "Rotate",
        notes: "local-token-alpha",
      });
      store.close();
      store = new EvidenceStore(project, stricter);

      expect(store.memory.getDecision(decision.id)).toMatchObject({
        title: "Use [REDACTED:local-token]",
        body: "Rotate [REDACTED:local-token] weekly.",
      });
      expect(store.memory.listDecisions()[0]!.body).not.toContain("alpha");
      expect(
        store.memory.updateTask(task.id, { status: "done" }),
      ).toMatchObject({ notes: "[REDACTED:local-token]", status: "done" });
      expect(() => store.memory.addTask({ title: "local-token-beta" })).toThrow(
        ForbiddenContentError,
      );
    });

    it("links evidence by the id the store reports, never by a raw secret", () => {
      const masked = store.put({ ...evidence, id: awsKey });
      expect(masked.id).toMatch(/^\[REDACTED:evidence-id\]:[a-f0-9]{64}$/);
      const decision = store.memory.addDecision({
        title: "Masked link",
        links: [awsKey],
      });
      expect(decision.links).toEqual([masked.id]);
      expect(store.get(decision.links[0]!)).toEqual(masked);
      const db = new Database(join(project, ".agenthead", "agenthead.db"), {
        readonly: true,
      });
      try {
        for (const table of ["memory_decisions", "memory_links"]) {
          expect(
            JSON.stringify(db.prepare(`SELECT * FROM ${table}`).all()),
          ).not.toContain(awsKey);
        }
      } finally {
        db.close();
      }

      // An id that is plain under the policy it was written with is masked
      // when a stricter policy reads it, and still resolves.
      const plain = store.put({ ...evidence, id: "local-token-plain" });
      store.memory.addTask({ title: "Plain link", links: [plain.id] });
      store.close();
      store = new EvidenceStore(project, stricter);
      const [link] = store.memory.getTask("T1")!.links;
      expect(link).toMatch(/^\[REDACTED:evidence-id\]:[a-f0-9]{64}$/);
      expect(store.get(link!)?.id).toBe(link);
    });
  });
});
