import { Auth, type AuthOptions } from "./auth.js";
import { EtagCache, type CacheOptions } from "./cache.js";
import { HttpError, NetworkError } from "./errors.js";
import { mergeHeaders } from "./headers.js";
import { resolvePolicy, type RetryPolicy } from "./policy.js";
import { computeDelay, shouldRetry } from "./retry.js";
import {
  fetchTransport,
  type HttpResponse,
  type Transport,
} from "./transport.js";
import { joinUrl } from "./url.js";

export interface ClientOptions {
  baseUrl: string;
  transport?: Transport;
  retry?: Partial<RetryPolicy>;
  cache?: CacheOptions;
  auth?: AuthOptions;
  headers?: Record<string, string>;
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export class HttpClient {
  readonly #options: ClientOptions;
  readonly #policy: RetryPolicy;
  readonly #transport: Transport;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #cache: EtagCache;
  readonly #auth?: Auth;

  constructor(options: ClientOptions) {
    this.#options = options;
    this.#policy = resolvePolicy(options.retry);
    this.#transport = options.transport ?? fetchTransport;
    this.#sleep = options.sleep ?? realSleep;
    this.#cache = new EtagCache(options.cache);
    this.#auth = options.auth ? new Auth(options.auth) : undefined;
  }

  async request(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<HttpResponse> {
    const url = joinUrl(this.#options.baseUrl, path);
    const cached = method === "GET" ? this.#cache.lookup(url) : undefined;
    for (let attempt = 1; ; attempt++) {
      const headers = mergeHeaders(
        this.#options.headers,
        body === undefined ? undefined : { "content-type": "application/json" },
        cached ? { "if-none-match": cached.etag } : undefined,
        this.#auth ? { authorization: await this.#auth.header() } : undefined,
      );
      let response: HttpResponse | undefined;
      let networkError = false;
      try {
        response = await this.#transport({
          method,
          url,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch (error) {
        if (!(error instanceof NetworkError)) throw error;
        networkError = true;
        if (
          attempt > this.#policy.maxRetries ||
          !shouldRetry(method, { networkError })
        )
          throw error;
      }
      if (response) {
        if (response.status === 304 && cached) return cached.response;
        if (response.status < 400) {
          if (method === "GET") this.#cache.store(url, response);
          return response;
        }
        if (response.status === 401 && this.#auth && attempt === 1) {
          await this.#auth.invalidate();
          continue;
        }
        if (
          attempt > this.#policy.maxRetries ||
          !shouldRetry(method, { status: response.status })
        )
          throw new HttpError(response.status, response.body, attempt);
      }
      const retryAfter = networkError
        ? undefined
        : response?.headers["retry-after"];
      await this.#sleep(computeDelay(attempt, this.#policy, retryAfter));
    }
  }
}
