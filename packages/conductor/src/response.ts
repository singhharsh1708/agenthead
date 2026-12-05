import { object } from "./usage.js";

/** Extract final assistant text from native JSON/JSONL tails or plain commands. */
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
  for (const line of stdout.split("\n")) {
    try {
      last = text(JSON.parse(line)) ?? last;
    } catch {
      /* Ignore non-JSON diagnostic lines. */
    }
  }
  return last ?? stdout;
}
