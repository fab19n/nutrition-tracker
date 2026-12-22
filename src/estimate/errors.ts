/**
 * Why the AI estimate couldn't run. The service falls back to the local estimator for all of them.
 * - notSignedIn: sign-in is configured but there's no session, or the server answered 401.
 * - forbidden: the server answered 403 (the account isn't allowed to use AI estimates).
 */
export type EstimateUnavailableReason =
  | 'notConfigured'
  | 'offline'
  | 'notSignedIn'
  | 'forbidden'
  | 'timeout'
  | 'network'
  | 'http'
  | 'badResponse'
  /** 429: the hourly estimate limit. `retryAfterSeconds` says when to try again. */
  | 'rateLimited'
  /** The deployed function doesn't know this kind of request yet. */
  | 'outdatedServer';

export class EstimateUnavailableError extends Error {
  override readonly name = 'EstimateUnavailableError';
  readonly reason: EstimateUnavailableReason;
  /** HTTP status, for reasons 'http', 'notSignedIn' (401) and 'forbidden' (403) from the server. */
  readonly status?: number;
  /** The server's Retry-After, for 'rateLimited'. */
  readonly retryAfterSeconds?: number;
  /** What the server said was wrong with the request, for a 400. Never shown. */
  readonly detail?: string;

  constructor(
    reason: EstimateUnavailableReason,
    message: string,
    options: { cause?: unknown; status?: number; retryAfterSeconds?: number; detail?: string } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.reason = reason;
    if (options.status !== undefined) this.status = options.status;
    if (options.retryAfterSeconds !== undefined) this.retryAfterSeconds = options.retryAfterSeconds;
    if (options.detail !== undefined) this.detail = options.detail;
  }
}
