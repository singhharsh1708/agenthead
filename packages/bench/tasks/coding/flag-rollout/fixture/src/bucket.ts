import { fnv1a32 } from "./hash.js";

/** The user's rollout bucket for a flag, from 0 to 99. */
export function bucketFor(flagKey: string, userId: string): number {
  return fnv1a32(`${flagKey}:${userId}`) % 100;
}
