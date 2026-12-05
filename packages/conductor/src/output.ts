import { isAbsolute } from "node:path";
import { SecretFilter } from "@singhharsh1708/cortex-core";
import { credentials } from "./codex-auth.js";

export const OUTPUT_TAIL_BYTES = 4096;
export const FINAL_MESSAGE_BYTES = 256 * 1024;
const TRUNCATION_MARKER = "\n[truncated at 256 KiB]";
const filter = new SecretFilter({
  patterns: [
    {
      type: "credential",
      pattern:
        /\b(?:bearer\s+|authorization["']?\s*[:=]\s*["']?(?:bearer\s+)?|(?:[\w-]*(?:token|api[_-]?key|secret|password))["']?\s*[:=]\s*["']?)[^\s"',;}]+/i,
    },
  ],
});

function environmentSecrets(env: Readonly<NodeJS.ProcessEnv>): string[] {
  return credentials(env).filter(
    (value) =>
      value.length >= 8 &&
      !/^(?:true|false|\d+)$/i.test(value) &&
      !isAbsolute(value) &&
      !/^(?:[a-z]:[/\\]|\.{1,2}[/\\]|~[/\\]|\\\\)/i.test(value),
  );
}

/** Keep a UTF-8 prefix and explicit truncation marker within the byte cap. */
export function messagePrefix(text: string): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= FINAL_MESSAGE_BYTES) return text;
  let end = FINAL_MESSAGE_BYTES - Buffer.byteLength(TRUNCATION_MARKER);
  while ((bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8") + TRUNCATION_MARKER;
}

export function scrubFinalMessage(
  text: string,
  env: Readonly<NodeJS.ProcessEnv>,
  secrets: readonly string[],
): string {
  for (const secret of [...secrets, ...environmentSecrets(env)].sort(
    (a, b) => b.length - a.length,
  ))
    text = text.replaceAll(secret, "[REDACTED]");
  return messagePrefix(filter.redact(text));
}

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
    // Conductor filters environment literals; bench keeps the shared scrubber's
    // existing behavior by calling scrubOutputTail directly.
    return scrubOutputTail(this.#bytes, this.#truncated, {}, [
      ...secrets,
      ...environmentSecrets(env),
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
