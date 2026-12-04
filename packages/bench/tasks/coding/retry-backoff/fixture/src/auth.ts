import { AuthError } from "./errors.js";

export interface Token {
  value: string;
  expiresAt: number;
}

export interface AuthOptions {
  token: Token;
  refresh: () => Promise<Token>;
  refreshSkewMs?: number;
  now?: () => number;
}

export class Auth {
  #token: Token;
  #pending?: Promise<Token>;
  readonly #options: AuthOptions;

  constructor(options: AuthOptions) {
    this.#options = options;
    this.#token = options.token;
  }

  async header(): Promise<string> {
    const now = (this.#options.now ?? Date.now)();
    if (this.#token.expiresAt - now <= (this.#options.refreshSkewMs ?? 30_000))
      await this.invalidate();
    return `Bearer ${this.#token.value}`;
  }

  async invalidate(): Promise<void> {
    this.#pending ??= this.#options.refresh().finally(() => {
      this.#pending = undefined;
    });
    try {
      this.#token = await this.#pending;
    } catch (error) {
      throw new AuthError(
        `Token refresh failed: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  describeAuth(): string {
    return `Bearer token expiring at ${new Date(this.#token.expiresAt).toISOString()}`;
  }
}
