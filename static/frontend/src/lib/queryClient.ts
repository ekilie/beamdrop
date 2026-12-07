import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { toApiError } from "@/lib/api/errors";
import { notify } from "@/lib/notify";

/**
 * Shared React Query client.
 *
 * Retries: only failures that can succeed on their own (server unreachable,
 * timeout, 5xx), at most twice with backoff. 4xx answers are final.
 *
 * Errors: a query or mutation can opt into a toast by setting
 * `meta: { errorTitle: "Couldn't load share links" }`. Without it the caller
 * owns the error (usually inline UI for queries, notify.error for mutations).
 */
declare module "@tanstack/react-query" {
  interface Register {
    queryMeta: { errorTitle?: string };
    mutationMeta: { errorTitle?: string };
  }
}

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => {
      const title = query.meta?.errorTitle;
      // Background refetch failures for data already on screen get a toast;
      // first-load failures are shown inline by the component.
      if (title && query.state.data !== undefined) {
        notify.error(title, error, { retry: () => void query.fetch() });
      }
    },
  }),
  mutationCache: new MutationCache({
    onError: (error, _vars, _ctx, mutation) => {
      const title = mutation.meta?.errorTitle;
      if (title) notify.error(title, error);
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: true,
      retry: (failureCount, error) => failureCount < 2 && toApiError(error).isTransient,
      retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
    },
    mutations: { retry: false },
  },
});
