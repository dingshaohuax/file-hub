type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 413 | 416 | 500 | 503;

export class RequestError extends Error {
  constructor(
    readonly status: ErrorStatus,
    readonly code: string,
    message: string,
    readonly headers?: HeadersInit,
  ) {
    super(message);
  }
}
