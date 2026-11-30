import { createFileRoute } from "@tanstack/react-router";
import Index from "@/pages/Index";
import { normalizeFilePath } from "@/lib/filePath";

export type FileManagerSearch = {
  path?: string;
};

export const Route = createFileRoute("/_authenticated/")({
  validateSearch: (
    search: Record<string, unknown>,
  ): FileManagerSearch => {
    const path = normalizeFilePath(
      typeof search.path === "string" ? search.path : undefined,
    );

    return path === "." ? {} : { path };
  },
  component: Index,
});
