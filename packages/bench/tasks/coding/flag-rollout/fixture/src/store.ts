import type { Flag } from "./types.js";

export class FlagStore {
  readonly #flags = new Map<string, Flag>();

  static fromDefinitions(definitions: unknown[]): FlagStore {
    const store = new FlagStore();
    for (const definition of definitions) store.put(validate(definition));
    return store;
  }

  put(flag: Flag): void {
    this.#flags.set(flag.key, flag);
  }

  get(key: string): Flag | undefined {
    return this.#flags.get(key);
  }

  keys(): string[] {
    return [...this.#flags.keys()].sort();
  }
}

function validate(value: unknown): Flag {
  const flag = value as Flag;
  if (typeof flag?.key !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(flag.key))
    throw new Error(`Invalid flag key: ${JSON.stringify(flag?.key)}`);
  if (typeof flag.enabled !== "boolean")
    throw new Error(`${flag.key}: enabled must be a boolean`);
  if (!Number.isInteger(flag.rollout) || flag.rollout < 0 || flag.rollout > 100)
    throw new Error(`${flag.key}: rollout must be an integer from 0 to 100`);
  return flag;
}
