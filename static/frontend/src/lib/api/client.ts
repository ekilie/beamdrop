/**
 * Fetch wrapper for the Beamdrop server: same-origin credentials, JSON in and
 * out, a timeout, and an `ApiError` for every failure. The global CSRF
 * interceptor (lib/csrf.ts) still adds X-CSRF-Token to unsafe methods.
 *
 *   const files = await api<FileEntry[]>(`/files?path=${p}`);
 *   await api("/rename", { method: "POST", json: { oldPath, newName } });
 */
import { ApiError, errorFromResponse, toApiError } from "./errors";

/** Fired on any 401 so the auth context can return to the sign-in screen. */
export const SESSION_EXPIRED_EVENT = "beamdrop:session-expired";

const DEFAULT_TIMEOUT_MS = 30_000;

export interface ApiOptions extends Omit<RequestInit, "body"> {
  /** Serialised as the JSON request body (sets Content-Type). */
  json?: unknown;
  /** Raw body (FormData, Blob, string). Ignored when `json` is set. */
  body?: BodyInit | null;
  /** Milliseconds before giving up; 0 disables. Default 30s. */
  timeout?: number;
  /** How to read a successful body. Default: JSON when the response says so, else text. */
  responseType?: "json" | "text" | "blob" | "response";
}

export async function api<T = unknown>(url: string, options: ApiOptions = {}): Promise<T> {
  const { json, body, timeout = DEFAULT_TIMEOUT_MS, responseType, headers, signal, ...init } = options;

  const h = new Headers(headers);
  let payload: BodyInit | null | undefined = body;
  if (json !== undefined) {
    h.set("Content-Type", "application/json");
    payload = JSON.stringify(json);
  }

  // Caller signal + timeout, combined by hand (AbortSignal.any needs Safari 17.4+).
  const controller = new AbortController();
  const forward = () => controller.abort(signal?.reason ?? new DOMException("Aborted", "AbortError"));
  if (signal?.aborted) forward();
  else signal?.addEventListener("abort", forward, { once: true });
  const timer =
    timeout > 0
      ? window.setTimeout(
          () => controller.abort(new DOMException("The request timed out", "TimeoutError")),
          timeout,
        )
      : undefined;
  const combined = controller.signal;

  let response: Response;
  try {
    response = await fetch(url, {
      credentials: "same-origin",
      ...init,
      headers: h,
      body: payload,
      signal: combined,
    });
  } catch (error) {
    // Report why we aborted (timeout vs caller cancel), not fetch's generic AbortError.
    if (combined.aborted && combined.reason instanceof DOMException) {
      throw toApiError(combined.reason);
    }
    throw toApiError(error);
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener("abort", forward);
  }

  if (!response.ok) {
    const error = await errorFromResponse(response);
    if (error.kind === "session") window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    throw error;
  }

  if (responseType === "response") return response as T;
  if (response.status === 204) return undefined as T;
  try {
    if (responseType === "blob") return (await response.blob()) as T;
    if (responseType === "text") return (await response.text()) as T;
    const type = response.headers.get("Content-Type") ?? "";
    if (responseType === "json" || type.includes("application/json")) {
      return (await response.json()) as T;
    }
    return (await response.text()) as T;
  } catch (error) {
    throw new ApiError({
      kind: "server",
      status: response.status,
      serverMessage: "The server sent a response the app couldn't read.",
      cause: error,
    });
  }
}
