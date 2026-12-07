/**
 * App-wide notifications on Sonner. Use these instead of calling `toast`
 * directly so every message type looks and behaves the same:
 *
 *   notify.success("Renamed to report-final.csv");
 *   notify.info("Link copied", { description: url });
 *   notify.warning("3 files skipped", { description: "Folders can't be dropped here." });
 *   notify.error("Couldn't rename notes.txt", err, { retry: () => rename() });
 *   notify.promise(upload(), { loading: "Uploading…", success: "Uploaded", error: "Couldn't upload" });
 *
 * Error toasts follow one recipe: the title says what failed (written by the
 * caller, naming the thing acted on), the description says why and what to do
 * next, and an action button appears only when there is a useful next step.
 */
import { toast, type ExternalToast } from "sonner";
import { type ApiError, type ErrorKind, toApiError } from "@/lib/api/errors";

type Options = Pick<ExternalToast, "description" | "action" | "id" | "duration">;

interface ErrorOptions {
  /** Offered as a "Try again" button for failures that may succeed on retry. */
  retry?: () => void;
  /** Overrides the derived description (still appended with the request id). */
  description?: string;
  /** Explicit toast id; defaults to the title so repeats replace each other. */
  id?: string | number;
}

const DURATION = { success: 4000, info: 5000, warning: 7000, error: 9000, errorWithAction: 12000 };

/** Kinds where the server's own message is specific and worth showing as-is. */
const TRUST_SERVER_MESSAGE: ReadonlySet<ErrorKind> = new Set([
  "validation",
  "conflict",
  "permission",
  "not_found",
  "too_large",
  "storage_full",
]);

const RETRYABLE: ReadonlySet<ErrorKind> = new Set(["unreachable", "timeout", "server", "unknown", "offline"]);

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Why it failed and what to do, for a given error. Exported for inline error UI. */
export function describeError(error: unknown): string {
  const e = toApiError(error);
  const server = e.serverMessage?.trim().replace(/\.?$/, ".");
  if (server && TRUST_SERVER_MESSAGE.has(e.kind)) {
    return e.kind === "not_found" ? `${server} It may have been moved or deleted.` : server;
  }
  switch (e.kind) {
    case "validation":
      return "The server rejected the request. Check the values and try again.";
    case "session":
      return "Your session has ended. Sign in again to continue.";
    case "csrf":
      return "This page's security token is out of date. Reload the page, then try again.";
    case "permission":
      return "You don't have permission to do this.";
    case "not_found":
      return "It may have been moved, renamed or deleted. Refresh to see the latest.";
    case "conflict":
      return "Something with that name already exists, or it changed while you were working.";
    case "too_large":
      return "It's larger than this server's upload limit (set with -max-upload-size).";
    case "storage_full":
      return "The server is out of storage space. Free up space or raise -max-storage.";
    case "rate_limit":
      return e.retryAfter
        ? `Too many requests. Try again in ${plural(e.retryAfter, "second")}.`
        : "Too many requests. Wait a moment, then try again.";
    case "offline":
      return "You're offline. Check your connection, then try again.";
    case "unreachable":
      return "Couldn't reach the Beamdrop server. It may have stopped or restarted.";
    case "timeout":
      return "The server took too long to respond. Try again.";
    case "server":
      return "The server hit an unexpected error. Try again; if it keeps happening, check the server logs.";
    case "aborted":
      return "The request was cancelled.";
    default:
      return e.serverMessage || "Something went wrong. Try again.";
  }
}

/** "a.txt, b.txt and 3 more: <reason>" for the description of a partial bulk failure. */
export function describeFailures(failures: { name: string; error: unknown }[]): string {
  if (failures.length === 0) return "";
  const names = failures.map((f) => f.name);
  const list =
    names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
  return `${list}: ${describeError(failures[0].error)}`;
}

function withRequestId(text: string, e: ApiError) {
  return e.requestId && (e.kind === "server" || e.kind === "unknown")
    ? `${text} Reference: ${e.requestId.slice(0, 8)}.`
    : text;
}

function error(title: string, err?: unknown, options: ErrorOptions = {}) {
  const e = toApiError(err ?? null);
  // Cancellations are intentional; an expired session is announced once by
  // the auth context, which also returns the user to the sign-in screen.
  if (err !== undefined && (e.kind === "aborted" || e.kind === "session")) return;

  const description = withRequestId(options.description ?? (err === undefined ? "" : describeError(e)), e);

  let action: ExternalToast["action"];
  if (e.kind === "csrf") {
    action = { label: "Reload", onClick: () => window.location.reload() };
  } else if (options.retry && RETRYABLE.has(e.kind)) {
    action = { label: "Try again", onClick: options.retry };
  }

  // Rate limits and connectivity are conditions to wait out, not failures.
  const show = e.kind === "rate_limit" || e.kind === "offline" ? toast.warning : toast.error;
  return show(title, {
    id: options.id ?? title,
    description: description || undefined,
    action,
    duration: action ? DURATION.errorWithAction : DURATION.error,
  });
}

export const notify = {
  success: (title: string, options?: Options) =>
    toast.success(title, { duration: DURATION.success, ...options }),
  info: (title: string, options?: Options) => toast.info(title, { duration: DURATION.info, ...options }),
  warning: (title: string, options?: Options) =>
    toast.warning(title, { duration: DURATION.warning, ...options }),
  error,
  /** Loading → success/error toast for one long-running operation. */
  promise<T>(
    promise: Promise<T>,
    messages: { loading: string; success: string | ((value: T) => string); error: string },
  ) {
    const id = toast.loading(messages.loading);
    promise.then(
      (value) =>
        toast.success(typeof messages.success === "function" ? messages.success(value) : messages.success, {
          id,
          duration: DURATION.success,
        }),
      (err) => {
        if (toApiError(err).kind === "session" || toApiError(err).kind === "aborted") toast.dismiss(id);
        else error(messages.error, err, { id });
      },
    );
    return promise;
  },
  dismiss: (id?: string | number) => toast.dismiss(id),
};
