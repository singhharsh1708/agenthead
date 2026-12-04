import type { Context, Rule } from "./types.js";

function semverAtLeast(actual: string, minimum: string): boolean {
  const parse = (version: string) =>
    version.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const [a, b] = [parse(actual), parse(minimum)];
  for (let index = 0; index < 3; index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}

/** Whether a rule matches; a rule on a missing attribute never does. */
export function matches(rule: Rule, context: Context): boolean {
  const value = context.attributes?.[rule.attribute];
  if (value === undefined) return false;
  switch (rule.op) {
    case "equals":
      return value === rule.values[0];
    case "in":
      return rule.values.includes(value);
    case "startsWith":
      return rule.values.some((prefix) => value.startsWith(prefix));
    case "semverAtLeast":
      return (
        rule.values[0] !== undefined && semverAtLeast(value, rule.values[0])
      );
  }
}
