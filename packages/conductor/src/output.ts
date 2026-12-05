import { isAbsolute } from "node:path";
import { SecretFilter } from "@atelyohq/cortex-core";
import { credentials } from "./codex-auth.js";

export const OUTPUT_TAIL_BYTES = 4096;
const filter = new SecretFilter({
  patterns: [
    {
      type: "credential",
      pattern:
        /\b(?:bearer\s+|authorization["']?\s*[:=]\s*["']?(?:bearer\s+)?|(?:[\w-]*(?:token|api[_-]?key|secret|password))["']?\s*[:=]\s*["']?)[^\s"',;}]+/i,
    },
  ],
});

/** Bounded diagnostics. Drop a cut first line before scrubbing partial secrets. */
export class OutputTail {
  #bytes = Buffer.alloc(0);
  #truncated = false;

  append(chunk: string | Buffer): void {
    const bytes = Buffer.concat([this.#bytes, Buffer.from(chunk)]);
    this.#truncated ||= bytes.length > OUTPUT_TAIL_BYTES;
    this.#bytes = bytes.subarray(-OUTPUT_TAIL_BYTES);
  }

  scrub(
    env: Readonly<NodeJS.ProcessEnv>,
    secrets: readonly string[] = [],
  ): string {
    const envSecrets = credentials(env).filter(
      (value) =>
        value.length >= 8 &&
        !/^(?:true|false|\d+)$/i.test(value) &&
        !isAbsolute(value) &&
        !/^(?:[a-z]:[/\\]|\.{1,2}[/\\]|~[/\\]|\\\\)/i.test(value),
    );
    // Conductor filters environment literals; bench keeps the shared scrubber's
    // existing behavior by calling scrubOutputTail directly.
    return scrubOutputTail(this.#bytes, this.#truncated, {}, [
      ...secrets,
      ...envSecrets,
    ]);
  }
}

/** Shared with bench, preserving its truncation and credential handling. */
export function scrubOutputTail(
  bytes: Buffer,
  truncated: boolean,
  env: Readonly<NodeJS.ProcessEnv>,
  secrets: readonly string[] = [],
): string {
  let text = bytes.toString("utf8");
  if (truncated) {
    const newline = text.indexOf("\n");
    text = newline < 0 ? "" : text.slice(newline + 1);
  }
  for (const secret of [...secrets, ...credentials(env)].sort(
    (a, b) => b.length - a.length,
  ))
    text = text.replaceAll(secret, "[REDACTED]");
  text = filter.redact(text);
  while (Buffer.byteLength(text) > OUTPUT_TAIL_BYTES) text = text.slice(1);
  return text;
}
