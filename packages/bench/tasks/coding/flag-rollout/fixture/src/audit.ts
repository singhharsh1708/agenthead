import type { Context } from "./types.js";

export interface AuditEntry {
  flag: string;
  userId: string;
  result: boolean;
  at: string;
}

/** Keeps the most recent evaluations for the debug endpoint. */
export class AuditLog {
  readonly #entries: AuditEntry[] = [];
  constructor(readonly capacity = 1000) {}

  record(
    flag: string,
    context: Context,
    result: boolean,
    now = new Date(),
  ): void {
    this.#entries.push({
      flag,
      userId: context.userId,
      result,
      at: now.toISOString(),
    });
    if (this.#entries.length > this.capacity)
      this.#entries.splice(0, this.#entries.length - this.capacity);
  }

  recent(flag?: string): AuditEntry[] {
    return this.#entries
      .filter((entry) => flag === undefined || entry.flag === flag)
      .reverse();
  }
}
