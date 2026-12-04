export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }

  toJSON() {
    return { error: { code: this.code, message: this.message } };
  }
}

export class BadRequestError extends ApiError {
  override readonly name = "BadRequestError";
  constructor(message: string) {
    super(400, "bad_request", message);
  }
}

export class NotFoundError extends ApiError {
  override readonly name = "NotFoundError";
  constructor(message: string) {
    super(404, "not_found", message);
  }
}
