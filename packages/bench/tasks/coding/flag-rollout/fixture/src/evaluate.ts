import { bucketFor } from "./bucket.js";
import { matches } from "./rules.js";
import type { Context, Flag } from "./types.js";

export function evaluate(flag: Flag, context: Context): boolean {
  if (!flag.enabled) return false;
  if (flag.denyUsers?.includes(context.userId)) return false;
  if (flag.allowUsers?.includes(context.userId)) return true;
  for (const rule of flag.rules ?? []) {
    if (matches(rule, context)) return rule.serve;
  }
  return bucketFor(flag.key, context.userId) < flag.rollout;
}
