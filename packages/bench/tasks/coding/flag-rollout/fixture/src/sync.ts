import { FlagStore } from "./store.js";

export interface SyncOptions {
  url: string;
  sdkKey: string;
  intervalMs?: number;
  fetch?: typeof fetch;
}

/** Polls the flagpole service and swaps in new definitions when they change. */
export class Syncer {
  #etag?: string;
  #timer?: ReturnType<typeof setInterval>;
  store = new FlagStore();

  constructor(readonly options: SyncOptions) {}

  async once(): Promise<boolean> {
    const doFetch = this.options.fetch ?? fetch;
    const response = await doFetch(this.options.url, {
      headers: {
        authorization: `Bearer ${this.options.sdkKey}`,
        ...(this.#etag ? { "if-none-match": this.#etag } : {}),
      },
    });
    if (response.status === 304) return false;
    if (!response.ok)
      throw new Error(`Flag sync failed with ${response.status}`);
    this.#etag = response.headers.get("etag") ?? undefined;
    this.store = FlagStore.fromDefinitions(
      (await response.json()) as unknown[],
    );
    return true;
  }

  start(): void {
    this.#timer ??= setInterval(
      () => void this.once().catch(() => {}),
      this.options.intervalMs ?? 30_000,
    );
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }
}
