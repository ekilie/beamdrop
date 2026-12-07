/**
 * One error type for every way a request to the Beamdrop server can fail.
 *
 * The server answers errors in three shapes:
 *   - structured: `{ error: { code, message, category } }` (pkg/errors)
 *   - legacy:     `{ error: "..." }` or `{ message: "..." }`
 *   - plain text: `http.Error(w, "Forbidden", 403)`
 * and the browser adds its own failures (offline, unreachable, timeout,
 * aborted). `ApiError.kind` collapses all of them into a small set the UI can
 * act on; `notify.error` turns a kind into a useful toast.
 */

export type ErrorKind =
  | "validation" // 400: the request was rejected as invalid
  | "session" // 401: not signed in / session expired
  | "csrf" // 403 with a CSRF message: the page's security token is stale
  | "permission" // 403: signed in, but not allowed
  | "not_found" // 404
  | "conflict" // 409: already exists, not empty, changed meanwhile
  | "too_large" // 413
  | "storage_full" // 507 or STORAGE_FULL / QUOTA_EXCEEDED
  | "rate_limit" // 429
  | "offline" // the browser reports no network
  | "unreachable" // request never reached the server (stopped, restarted, wrong host)
  | "timeout" // gave up waiting
  | "aborted" // cancelled by the app (navigation, superseded request)
  | "server" // 5xx
  | "unknown";

export class ApiError extends Error {
  readonly kind: ErrorKind;
  readonly status: number | null;
  /** Server error code, e.g. "FILE_EXISTS", when the server sent one. */
  readonly code: string | null;
  /** The server's own message, when it sent a human-readable one. */
  readonly serverMessage: string | null;
  /** Seconds to wait before retrying (429). */
  readonly retryAfter: number | null;
  /** X-Request-ID of the failed response, for matching server logs. */
  readonly requestId: string | null;

  constructor(init: {
    kind: ErrorKind;
    status?: number | null;
    code?: string | null;
    serverMessage?: string | null;
    retryAfter?: number | null;
    requestId?: string | null;
    cause?: unknown;
  }) {
    super(init.serverMessage || init.kind);
    this.name = "ApiError";
    if (init.cause !== undefined) (this as { cause?: unknown }).cause = init.cause;
    this.kind = init.kind;
    this.status = init.status ?? null;
    this.code = init.code ?? null;
    this.serverMessage = init.serverMessage ?? null;
    this.retryAfter = init.retryAfter ?? null;
    this.requestId = init.requestId ?? null;
  }

  /** Worth retrying automatically: the same request may succeed later. */
  get isTransient(): boolean {
    return (
      this.kind === "unreachable" ||
      this.kind === "timeout" ||
      this.kind === "offline" ||
      (this.kind === "server" && this.status !== 501)
    );
  }
}

const CODE_KIND: Record<string, ErrorKind> = {
  UNAUTHORIZED: "session",
  SESSION_EXPIRED: "session",
  TOKEN_EXPIRED: "session",
  INVALID_TOKEN: "session",
  FORBIDDEN: "permission",
  PERMISSION_DENIED: "permission",
  FILE_TOO_LARGE: "too_large",
  STORAGE_FULL: "storage_full",
  QUOTA_EXCEEDED: "storage_full",
  RATE_LIMIT_EXCEEDED: "rate_limit",
  TOO_MANY_REQUESTS: "rate_limit",
  BUCKET_EXISTS: "conflict",
  OBJECT_EXISTS: "conflict",
  FILE_EXISTS: "conflict",
  BUCKET_NOT_EMPTY: "conflict",
  VERSION_CONFLICT: "conflict",
  BUCKET_NOT_FOUND: "not_found",
  OBJECT_NOT_FOUND: "not_found",
  FILE_NOT_FOUND: "not_found",
  PATH_NOT_FOUND: "not_found",
  LINK_NOT_FOUND: "not_found",
};

function kindFromStatus(status: number): ErrorKind {
  if (status === 400 || status === 422) return "validation";
  if (status === 401) return "session";
  if (status === 403) return "permission";
  if (status === 404 || status === 410) return "not_found";
  if (status === 409) return "conflict";
  if (status === 413) return "too_large";
  if (status === 429) return "rate_limit";
  if (status === 507) return "storage_full";
  if (status === 408 || status === 504) return "timeout";
  if (status === 502 || status === 503) return "unreachable";
  if (status >= 500) return "server";
  return "unknown";
}

/** Retry-After as whole seconds (delta-seconds or HTTP date). */
export function parseRetryAfterHeader(value: string | null): number | null {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return Math.ceil(secs);
  const date = Date.parse(value);
  if (Number.isNaN(date)) return null;
  return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

/** Pull a human message and code out of any of the server's body shapes. */
function readBody(body: unknown, text: string): { message: string | null; code: string | null } {
  if (body && typeof body === "object") {
    const b = body as { error?: unknown; message?: unknown; code?: unknown };
    if (b.error && typeof b.error === "object") {
      const e = b.error as { message?: unknown; code?: unknown };
      return {
        message: typeof e.message === "string" && e.message ? e.message : null,
        code: typeof e.code === "string" ? e.code : null,
      };
    }
    if (typeof b.error === "string" && b.error) return { message: b.error, code: null };
    if (typeof b.message === "string" && b.message) {
      return { message: b.message, code: typeof b.code === "string" ? b.code : null };
    }
  }
  // Plain-text bodies: keep short single-line messages, never HTML pages.
  const t = text.trim();
  if (t && t.length <= 200 && !t.startsWith("<") && !t.includes("\n")) {
    return { message: t, code: null };
  }
  return { message: null, code: null };
}

/** Build an ApiError from a non-2xx Response. Consumes the body. */
export async function errorFromResponse(response: Response): Promise<ApiError> {
  let text = "";
  try {
    text = await response.text();
  } catch {
    // Body already consumed or stream failed; fall back to the status alone.
  }
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      // Not JSON: readBody falls back to the plain text.
    }
  }
  const { message, code } = readBody(body, text);
  let kind = (code && CODE_KIND[code]) || kindFromStatus(response.status);
  if (response.status === 403 && message && /csrf/i.test(message)) kind = "csrf";

  return new ApiError({
    kind,
    status: response.status,
    code,
    serverMessage: message,
    retryAfter: parseRetryAfterHeader(response.headers.get("Retry-After")),
    requestId: response.headers.get("X-Request-ID"),
  });
}

/** Normalise anything thrown (fetch TypeError, AbortError, ApiError, …) to an ApiError. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof DOMException) {
    if (error.name === "TimeoutError") return new ApiError({ kind: "timeout", cause: error });
    if (error.name === "AbortError") return new ApiError({ kind: "aborted", cause: error });
  }
  if (error instanceof TypeError) {
    // fetch rejects with TypeError when the request never got a response.
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    return new ApiError({ kind: offline ? "offline" : "unreachable", cause: error });
  }
  return new ApiError({
    kind: "unknown",
    serverMessage: error instanceof Error ? error.message : null,
    cause: error,
  });
}

/** True for cancellations the user caused or expects; never worth a toast. */
export function isAbort(error: unknown): boolean {
  return toApiError(error).kind === "aborted";
}
