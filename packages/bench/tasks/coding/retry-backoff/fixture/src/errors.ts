export class HttpError extends Error {
  override readonly name = "HttpError";
  constructor(
    readonly status: number,
    readonly body: string,
    readonly attempts: number,
  ) {
    super(`Request failed with status ${status} after ${attempts} attempt(s)`);
  }
}

export class NetworkError extends Error {
  override readonly name = "NetworkError";
}

export class AuthError extends Error {
  override readonly name = "AuthError";
}
