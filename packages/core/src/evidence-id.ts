import { sha256 } from "./blobs.js";

// An evidence id that the secret filter would redact is reported as this
// prefix and the SHA-256 of the stored id, so it stays stable and distinct.
export const maskedId = /^\[REDACTED:evidence-id\]:([a-f0-9]{64})$/;

export function opaqueId(id: string): string {
  return "[REDACTED:evidence-id]:" + sha256(id);
}
