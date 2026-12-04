import { parseCacheControl } from "./headers.js";
import type { HttpResponse } from "./transport.js";

export interface CacheOptions {
  maxEntries?: number;
  private?: boolean;
}

interface Entry {
  etag: string;
  response: HttpResponse;
}

export class EtagCache {
  readonly #entries = new Map<string, Entry>();
  readonly #maxEntries: number;
  readonly #private: boolean;

  constructor(options: CacheOptions = {}) {
    this.#maxEntries = options.maxEntries ?? 500;
    this.#private = options.private ?? false;
  }

  lookup(url: string): Entry | undefined {
    const entry = this.#entries.get(url);
    if (entry) {
      this.#entries.delete(url);
      this.#entries.set(url, entry);
    }
    return entry;
  }

  store(url: string, response: HttpResponse): void {
    const etag = response.headers["etag"];
    const control = parseCacheControl(response.headers["cache-control"]);
    if (
      !etag ||
      control.has("no-store") ||
      (control.has("private") && !this.#private)
    )
      return;
    this.#entries.delete(url);
    this.#entries.set(url, { etag, response });
    while (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
  }

  get size(): number {
    return this.#entries.size;
  }
}
