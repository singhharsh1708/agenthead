import { object } from "./usage.js";

/** Unwrap Cursor/command JSON when present; native adapters already extract text. */
export function responseText(stdout: string): string {
  const text = (value: unknown): string | undefined => {
    const record = object(value);
    if (record?.type === "result" && typeof record.result === "string")
      return record.result;
    const item = object(record?.item);
    if (
      record?.type === "item.completed" &&
      item?.type === "agent_message" &&
      typeof item.text === "string"
    )
      return item.text;
    return undefined;
  };
  try {
    const result = text(JSON.parse(stdout));
    if (result !== undefined) return result;
  } catch {
    /* JSONL or a plain command response. */
  }
  let last: string | undefined;
  let events = false;
  for (const line of stdout.split("\n")) {
    try {
      const value: unknown = JSON.parse(line);
      events ||= typeof object(value)?.type === "string";
      last = text(value) ?? last;
    } catch {
      /* Ignore non-JSON diagnostic lines. */
    }
  }
  return last ?? (events || /^\s*\{\s*"type"\s*:/.test(stdout) ? "" : stdout);
}
