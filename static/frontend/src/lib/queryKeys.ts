/**
 * React Query keys, in one place so invalidation is consistent.
 * Invalidate a prefix to refresh everything under it, e.g.
 * `queryClient.invalidateQueries({ queryKey: queryKeys.files.all })`.
 */
export const queryKeys = {
  files: {
    all: ["files"] as const,
    list: (path: string) => ["files", "list", path] as const,
    starred: ["files", "starred"] as const,
    search: (query: string, path: string) => ["files", "search", query, path] as const,
  },
  shares: { all: ["shares"] as const },
  apiKeys: { all: ["api-keys"] as const },
  webhooks: {
    all: ["webhooks"] as const,
    deliveries: (id: number | string) => ["webhooks", "deliveries", id] as const,
  },
  logs: { all: ["logs"] as const },
  mcp: { info: ["mcp", "info"] as const },
  stats: { all: ["stats"] as const },
} as const;
