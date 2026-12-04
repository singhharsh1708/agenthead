export type HeaderSet = Record<string, string> | undefined;

/** Merge header sets left to right, with lowercase names. */
export function mergeHeaders(...sets: HeaderSet[]): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const set of sets) {
    if (!set) continue;
    for (const [name, value] of Object.entries(set))
      merged[name.toLowerCase()] = value;
  }
  return merged;
}

export function parseCacheControl(
  value: string | undefined,
): Map<string, string | true> {
  const directives = new Map<string, string | true>();
  for (const part of (value ?? "").split(",")) {
    const [name, argument] = part.trim().split("=", 2);
    if (name)
      directives.set(
        name.toLowerCase(),
        argument?.replace(/^"|"$/g, "") ?? true,
      );
  }
  return directives;
}
