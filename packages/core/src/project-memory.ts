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

/** How memory reaches the evidence that shares its database. */
export interface EvidenceIds {
  /** The id the store reports for a caller's evidence id, if it exists. */
  resolve(id: string): string | undefined;
  /** A stored evidence id, as the store reports it under the current policy. */
  present(id: string): string;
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

const decisionQuery = `
  SELECT d.id, d.title, d.body, d.status, d.supersedes, d.links, d.created_at,
         s.id AS superseded_by
  FROM memory_decisions d LEFT JOIN memory_decisions s ON s.supersedes = d.id`;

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
 * text that looks like model reasoning. Reads apply the filter again.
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
            `INSERT INTO memory_decisions (title, body, status, supersedes, links, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            title,
            body,
            status,
            supersedes,
            JSON.stringify(links),
            new Date().toISOString(),
          );
        return this.decision(Number(lastInsertRowid))!;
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
            `INSERT INTO memory_tasks (title, status, notes, links, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(title, status, notes, JSON.stringify(links), now, now);
        return this.task(Number(lastInsertRowid))!;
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
        ? this.db
            .prepare<[], TaskRow>("SELECT * FROM memory_tasks ORDER BY id")
            .all()
        : this.db
            .prepare<[string], TaskRow>(
              "SELECT * FROM memory_tasks WHERE status = ? ORDER BY id",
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
          .prepare<[number], TaskRow>("SELECT * FROM memory_tasks WHERE id = ?")
          .get(number);
        if (!row) throw new UnknownRecordError("task", `T${number}`);
        const links = this.links(fields.links, JSON.parse(row.links));
        this.db
          .prepare(
            `UPDATE memory_tasks
             SET title = ?, status = ?, notes = ?, links = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            title ?? row.title,
            status ?? row.status,
            notes ?? row.notes,
            JSON.stringify(links),
            new Date().toISOString(),
            number,
          );
        return this.task(number)!;
      })
      .immediate();
  }

  private decision(id: number): Decision | undefined {
    const row = this.db
      .prepare<[number], DecisionRow>(`${decisionQuery} WHERE d.id = ?`)
      .get(id);
    return row && this.toDecision(row);
  }

  private task(id: number): Task | undefined {
    const row = this.db
      .prepare<[number], TaskRow>("SELECT * FROM memory_tasks WHERE id = ?")
      .get(id);
    return row && this.toTask(row);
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
