import type Database from "better-sqlite3";
import { ForbiddenContentError, UnknownRecordError } from "./errors.js";
import type { SecretFilter } from "./secret-filter.js";

/** Statuses a caller may give a decision. */
export const decisionStatuses = ["proposed", "accepted", "rejected"] as const;
/** A decision named by a later decision's `supersedes` reports "superseded". */
export type DecisionStatus = (typeof decisionStatuses)[number] | "superseded";

export const taskStates = [
  "open",
  "in_progress",
  "blocked",
  "done",
  "cancelled",
] as const;
export type TaskState = (typeof taskStates)[number];

/** Characters per title and per body or notes, and evidence links per record. */
export const memoryLimits = { title: 200, text: 20_000, links: 50 } as const;

export interface DecisionInput {
  title: string;
  /** What was decided and why. */
  body?: string;
  /** Defaults to "accepted". */
  status?: (typeof decisionStatuses)[number];
  /** The id of an earlier decision that this one replaces. */
  supersedes?: string;
  /** Ids of evidence in this project. */
  links?: readonly string[];
}

export interface Decision {
  id: string;
  title: string;
  body: string;
  status: DecisionStatus;
  supersedes: string | null;
  superseded_by: string | null;
  links: string[];
  created_at: string;
}

export interface TaskInput {
  title: string;
  /** Defaults to "open". */
  status?: TaskState;
  notes?: string;
  /** Ids of evidence in this project. */
  links?: readonly string[];
}

/** Title, status and notes replace the stored values; links are added. */
export interface TaskUpdate {
  title?: string;
  status?: TaskState;
  notes?: string;
  links?: readonly string[];
}

export interface Task {
  id: string;
  title: string;
  status: TaskState;
  notes: string;
  links: string[];
  created_at: string;
  updated_at: string;
}

/** Decisions and tasks that link to one piece of evidence, oldest first. */
export interface Citations {
  decisions: Decision[];
  tasks: Task[];
}

/** A link whose evidence is stale, or is no longer in the store. */
export interface StaleLink {
  /** The decision or task that holds the link, such as D1 or T2. */
  record: string;
  /** The evidence id, as the store reports it. */
  evidence: string;
  reason: "stale" | "missing";
}

/** How memory reaches the evidence that shares its database. */
export interface EvidenceIds {
  /** The stored id of the evidence a caller's id names, if the store holds it. */
  resolve(id: string): string | undefined;
  /** A stored evidence id, as the store reports it under the current policy. */
  present(id: string): string;
  /** Re-hash the files behind stored evidence ids, marking changed ones stale. */
  recheck(ids: readonly string[]): void;
}

// An accident guard, not a defence: it stops an agent from pasting its own
// reasoning into memory by mistake, in the forms models and model APIs emit it.
// Anyone who wants to get reasoning past it can (plain prose, other tag names,
// other encodings), and honest text that quotes these forms is refused too (see
// "Model reasoning" in the core README). A decision's rationale is welcome:
// "Rationale:" and "Reasoning: X is faster" are allowed.
//
// Quotes in the JSON forms may be single or double; angle brackets and quotes
// may be HTML-escaped (see `unescapeHtml`), and tags may have spaces inside.
const reasoningMarkers: readonly { type: string; pattern: RegExp }[] = [
  {
    type: "reasoning-tag",
    pattern:
      /<\s*(?:\/\s*)?(?:[a-z][\w-]*:)?(?:think|thinking|reasoning|scratchpad|chain[-_]of[-_]thought|inner[-_]monologue)(?:\s[^<>]*)?>/i,
  },
  {
    // Content blocks such as {"type": "thinking", ...}.
    type: "reasoning-block",
    pattern:
      /["']type["']\s*:\s*["'](?:thinking|redacted_thinking|reasoning)["']/i,
  },
  {
    // Text values only: settings such as "thinking": {"type": "enabled"} are not reasoning.
    type: "reasoning-field",
    pattern:
      /["'](?:thinking|reasoning|reasoning_content|reasoning_text|chain_of_thought)["']\s*:\s*["']/i,
  },
  {
    // Transcript labels such as ReAct's "Thought:" at the start of a line.
    type: "reasoning-label",
    pattern:
      /^[\t >*#-]*(?:thought|thinking|chain[- ]of[- ]thought|scratchpad|inner monologue)\s*:/im,
  },
];

// The HTML escapes of `<`, `>`, `"` and `'`, with or without the semicolon.
const htmlEscape =
  /&(?:#0*(\d{1,7})|#x0*([0-9a-f]{1,6})|(lt|gt|quot|apos));?/gi;
const htmlEscaped: Record<string, string> = {
  "60": "<",
  "62": ">",
  "34": '"',
  "39": "'",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** `&lt;thinking&gt;` read as `<thinking>`; other escapes are left as they are. */
function unescapeHtml(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(
    htmlEscape,
    (whole, dec?: string, hex?: string, name?: string) => {
      const key = name?.toLowerCase() ?? dec ?? String(parseInt(hex!, 16));
      return htmlEscaped[key] ?? whole;
    },
  );
}

const redactionMarker = /\[REDACTED:([a-z][a-z0-9-]*)\]/g;
// A title is one line. Body and notes may also hold tabs and line breaks.
const lineControls = /\p{Cc}/u;
const textControls = /(?![\t\n\r])\p{Cc}/u;

const decisionFields = ["title", "body", "status", "supersedes", "links"];
const taskFields = ["title", "status", "notes", "links"];
const ids = { decision: /^D([1-9]\d{0,14})$/i, task: /^T([1-9]\d{0,14})$/i };

// A record's links as a JSON array of stored evidence ids, in link order.
const linksOf = (column: "decision_id" | "task_id", record: string) => `
  (SELECT json_group_array(l.evidence_id ORDER BY l.id) FROM memory_links l
   WHERE l.${column} = ${record}.id) AS links`;

const decisionQuery = `
  SELECT d.id, d.title, d.body, d.status, d.supersedes, d.created_at,
         s.id AS superseded_by, ${linksOf("decision_id", "d")}
  FROM memory_decisions d LEFT JOIN memory_decisions s ON s.supersedes = d.id`;

const taskQuery = `SELECT t.*, ${linksOf("task_id", "t")} FROM memory_tasks t`;

interface DecisionRow {
  id: number;
  title: string;
  body: string;
  status: (typeof decisionStatuses)[number];
  supersedes: number | null;
  superseded_by: number | null;
  links: string;
  created_at: string;
}

interface TaskRow {
  id: number;
  title: string;
  status: TaskState;
  notes: string;
  links: string;
  created_at: string;
  updated_at: string;
}

/**
 * Explicit decisions and tasks in the project's own database. Every stored
 * text passes the project's secret filter unchanged, or is refused along with
 * text that looks like model reasoning. Reads apply the filter again. A link
 * holds the evidence row's own id, so it can be joined to the evidence table.
 */
export class ProjectMemory {
  constructor(
    private readonly db: Database.Database,
    private readonly filter: SecretFilter,
    private readonly evidence: EvidenceIds,
  ) {}

  /** Record a decision. Decisions are never edited; a later one supersedes it. */
  addDecision(input: DecisionInput): Decision {
    const fields = this.fields(input, "decision", decisionFields);
    const title = this.text("title", fields.title);
    const body =
      fields.body === undefined ? "" : this.text("body", fields.body);
    const status =
      fields.status === undefined
        ? "accepted"
        : this.choice("status", fields.status, decisionStatuses);
    return this.db
      .transaction(() => {
        let supersedes: number | null = null;
        if (fields.supersedes !== undefined) {
          supersedes = this.existingDecision(fields.supersedes);
          const by = this.db
            .prepare<[number], number>(
              "SELECT id FROM memory_decisions WHERE supersedes = ?",
            )
            .pluck()
            .get(supersedes);
          if (by !== undefined) {
            throw new Error(
              `Decision D${supersedes} is already superseded by D${by}`,
            );
          }
        }
        const links = this.links(fields.links, []);
        const { lastInsertRowid } = this.db
          .prepare(
            `INSERT INTO memory_decisions (title, body, status, supersedes, created_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(title, body, status, supersedes, new Date().toISOString());
        const id = Number(lastInsertRowid);
        this.insertLinks("decision_id", id, links);
        return this.decision(id)!;
      })
      .immediate();
  }

  getDecision(id: string): Decision | undefined {
    return this.decision(this.number("decision", id));
  }

  /** Decisions, oldest first. */
  listDecisions(filter: { status?: DecisionStatus } = {}): Decision[] {
    const { status } = this.fields(filter, "decision filter", ["status"]);
    const wanted =
      status === undefined
        ? undefined
        : this.choice("status", status, [...decisionStatuses, "superseded"]);
    return this.db
      .prepare<[], DecisionRow>(`${decisionQuery} ORDER BY d.id`)
      .all()
      .map((row) => this.toDecision(row))
      .filter((decision) => wanted === undefined || decision.status === wanted);
  }

  addTask(input: TaskInput): Task {
    const fields = this.fields(input, "task", taskFields);
    const title = this.text("title", fields.title);
    const status =
      fields.status === undefined
        ? "open"
        : this.choice("status", fields.status, taskStates);
    const notes =
      fields.notes === undefined ? "" : this.text("notes", fields.notes);
    return this.db
      .transaction(() => {
        const links = this.links(fields.links, []);
        const now = new Date().toISOString();
        const { lastInsertRowid } = this.db
          .prepare(
            `INSERT INTO memory_tasks (title, status, notes, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(title, status, notes, now, now);
        const id = Number(lastInsertRowid);
        this.insertLinks("task_id", id, links);
        return this.task(id)!;
      })
      .immediate();
  }

  getTask(id: string): Task | undefined {
    return this.task(this.number("task", id));
  }

  /** Tasks, oldest first. */
  listTasks(filter: { status?: TaskState } = {}): Task[] {
    const { status } = this.fields(filter, "task filter", ["status"]);
    const rows =
      status === undefined
        ? this.db.prepare<[], TaskRow>(`${taskQuery} ORDER BY t.id`).all()
        : this.db
            .prepare<[string], TaskRow>(
              `${taskQuery} WHERE t.status = ? ORDER BY t.id`,
            )
            .all(this.choice("status", status, taskStates));
    return rows.map((row) => this.toTask(row));
  }

  /** Replace the title, status or notes given, and add any links. */
  updateTask(id: string, update: TaskUpdate): Task {
    const number = this.number("task", id);
    const fields = this.fields(update, "task update", taskFields);
    if (taskFields.every((field) => fields[field] === undefined)) {
      throw new TypeError(
        "Nothing to update: give a title, status, notes or links",
      );
    }
    const title =
      fields.title === undefined ? undefined : this.text("title", fields.title);
    const status =
      fields.status === undefined
        ? undefined
        : this.choice("status", fields.status, taskStates);
    const notes =
      fields.notes === undefined ? undefined : this.text("notes", fields.notes);
    return this.db
      .transaction(() => {
        const row = this.db
          .prepare<[number], TaskRow>(`${taskQuery} WHERE t.id = ?`)
          .get(number);
        if (!row) throw new UnknownRecordError("task", `T${number}`);
        const existing = JSON.parse(row.links) as string[];
        const links = this.links(fields.links, existing);
        this.db
          .prepare(
            `UPDATE memory_tasks
             SET title = ?, status = ?, notes = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            title ?? row.title,
            status ?? row.status,
            notes ?? row.notes,
            new Date().toISOString(),
            number,
          );
        this.insertLinks("task_id", number, links.slice(existing.length));
        return this.task(number)!;
      })
      .immediate();
  }

  /**
   * Decisions and tasks that link to the evidence, oldest first. An id the
   * store no longer holds still finds the records that link to it.
   */
  citing(evidenceId: string): Citations {
    if (typeof evidenceId !== "string" || evidenceId === "") {
      throw new TypeError("evidenceId must be a non-empty string");
    }
    return this.db.transaction(() => {
      const stored = this.evidence.resolve(evidenceId);
      const rows = this.db
        .prepare<
          [string],
          { decision_id: number | null; task_id: number | null }
        >(
          `SELECT decision_id, task_id FROM memory_links WHERE evidence_id = ?
           ORDER BY decision_id, task_id`,
        )
        .all(stored ?? evidenceId);
      if (stored === undefined && rows.length === 0) {
        throw new UnknownRecordError(
          "evidence",
          this.filter.redact(evidenceId),
        );
      }
      return {
        decisions: rows
          .filter((row) => row.decision_id !== null)
          .map((row) => this.decision(row.decision_id!)!),
        tasks: rows
          .filter((row) => row.task_id !== null)
          .map((row) => this.task(row.task_id!)!),
      };
    })();
  }

  /**
   * Links whose evidence is stale (its source file changed) or no longer in
   * the store: decisions first, then tasks, each in link order. The files
   * behind linked evidence are hashed again first, as `markStale` does.
   */
  staleLinks(): StaleLink[] {
    this.evidence.recheck(
      this.db
        .prepare<[], string>("SELECT DISTINCT evidence_id FROM memory_links")
        .pluck()
        .all(),
    );
    return this.db
      .prepare<
        [],
        {
          decision_id: number | null;
          task_id: number | null;
          evidence_id: string;
          stale: number | null;
        }
      >(
        `SELECT l.decision_id, l.task_id, l.evidence_id, e.stale
         FROM memory_links l LEFT JOIN evidence e ON e.id = l.evidence_id
         WHERE e.id IS NULL OR e.stale = 1
         ORDER BY l.task_id IS NOT NULL, l.decision_id, l.task_id, l.id`,
      )
      .all()
      .map((row) => ({
        record:
          row.decision_id === null ? `T${row.task_id}` : `D${row.decision_id}`,
        evidence: this.evidence.present(row.evidence_id),
        reason: row.stale === null ? "missing" : "stale",
      }));
  }

  private decision(id: number): Decision | undefined {
    const row = this.db
      .prepare<[number], DecisionRow>(`${decisionQuery} WHERE d.id = ?`)
      .get(id);
    return row && this.toDecision(row);
  }

  private task(id: number): Task | undefined {
    const row = this.db
      .prepare<[number], TaskRow>(`${taskQuery} WHERE t.id = ?`)
      .get(id);
    return row && this.toTask(row);
  }

  private insertLinks(
    column: "decision_id" | "task_id",
    id: number,
    links: readonly string[],
  ): void {
    const insert = this.db.prepare(
      `INSERT INTO memory_links (${column}, evidence_id) VALUES (?, ?)`,
    );
    for (const evidence of links) insert.run(id, evidence);
  }

  private toDecision(row: DecisionRow): Decision {
    return {
      id: `D${row.id}`,
      title: this.filter.redact(row.title),
      body: this.filter.redact(row.body),
      status: row.superseded_by === null ? row.status : "superseded",
      supersedes: row.supersedes === null ? null : `D${row.supersedes}`,
      superseded_by:
        row.superseded_by === null ? null : `D${row.superseded_by}`,
      links: this.storedLinks(row.links),
      created_at: row.created_at,
    };
  }

  private toTask(row: TaskRow): Task {
    return {
      id: `T${row.id}`,
      title: this.filter.redact(row.title),
      status: row.status,
      notes: this.filter.redact(row.notes),
      links: this.storedLinks(row.links),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  private storedLinks(json: string): string[] {
    return (JSON.parse(json) as string[]).map((id) =>
      this.evidence.present(id),
    );
  }

  /** Input arrives from JavaScript and JSON too: refuse any field not listed. */
  private fields(
    input: unknown,
    what: string,
    allowed: readonly string[],
  ): Record<string, unknown> {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new TypeError(`A ${what} must be an object`);
    }
    for (const key of Object.keys(input)) {
      if (!allowed.includes(key)) {
        throw new TypeError(
          `Unknown ${what} field ${JSON.stringify(this.filter.redact(key))}; expected ${allowed.join(", ")}`,
        );
      }
    }
    return input as Record<string, unknown>;
  }

  /** A title is trimmed and must not be empty; body and notes are kept as given. */
  private text(field: "title" | "body" | "notes", value: unknown): string {
    if (typeof value !== "string") {
      throw new TypeError(`${field} must be a string`);
    }
    const line = field === "title";
    const text = line ? value.trim() : value;
    const max = line ? memoryLimits.title : memoryLimits.text;
    if (line && !text) throw new TypeError(`${field} must not be empty`);
    if (text.length > max) {
      throw new RangeError(`${field} is longer than ${max} characters`);
    }
    if ((line ? lineControls : textControls).test(text)) {
      throw new TypeError(`${field} contains control characters`);
    }
    this.refuseForbidden(field, text);
    return text;
  }

  private refuseForbidden(field: string, text: string): void {
    const redacted = this.filter.redact(text);
    if (redacted !== text) {
      // Markers already in the text quote redacted evidence; they are not findings.
      const quoted = [...text.matchAll(redactionMarker)].map((m) => m[1]!);
      const found = [...redacted.matchAll(redactionMarker)]
        .map((m) => m[1]!)
        .filter((type) => {
          const index = quoted.indexOf(type);
          if (index === -1) return true;
          quoted.splice(index, 1);
          return false;
        });
      throw new ForbiddenContentError(field, "credential", [...new Set(found)]);
    }
    const unescaped = unescapeHtml(text);
    const reasoning = reasoningMarkers
      .filter(({ pattern }) => pattern.test(unescaped))
      .map(({ type }) => type);
    if (reasoning.length > 0) {
      throw new ForbiddenContentError(field, "model-reasoning", reasoning);
    }
  }

  private choice<T extends string>(
    field: string,
    value: unknown,
    allowed: readonly T[],
  ): T {
    if (typeof value !== "string" || !allowed.includes(value as T)) {
      throw new TypeError(`${field} must be one of ${allowed.join(", ")}`);
    }
    return value as T;
  }

  private number(kind: "decision" | "task", id: unknown): number {
    const match = typeof id === "string" ? ids[kind].exec(id) : null;
    if (!match) {
      const example = kind === "decision" ? "D1" : "T1";
      throw new TypeError(
        `Invalid ${kind} id; expected an id such as ${example}`,
      );
    }
    return Number(match[1]);
  }

  private existingDecision(id: unknown): number {
    const number = this.number("decision", id);
    const found = this.db
      .prepare<[number], number>("SELECT 1 FROM memory_decisions WHERE id = ?")
      .pluck()
      .get(number);
    if (found === undefined) {
      throw new UnknownRecordError("decision", `D${number}`);
    }
    return number;
  }

  /** Resolve evidence ids in this project and add them to `existing`, once each. */
  private links(value: unknown, existing: readonly string[]): string[] {
    if (value === undefined) return [...existing];
    if (
      !Array.isArray(value) ||
      !value.every((id) => typeof id === "string" && id !== "")
    ) {
      throw new TypeError("links must be an array of evidence ids");
    }
    const tooMany = () =>
      new RangeError(
        `A decision or task links to at most ${memoryLimits.links} evidence ids`,
      );
    if (value.length > memoryLimits.links) throw tooMany();
    const links = [...existing];
    for (const id of value as string[]) {
      const resolved = this.evidence.resolve(id);
      if (resolved === undefined) {
        throw new UnknownRecordError("evidence", this.filter.redact(id));
      }
      if (!links.includes(resolved)) links.push(resolved);
    }
    if (links.length > memoryLimits.links) throw tooMany();
    return links;
  }
}
