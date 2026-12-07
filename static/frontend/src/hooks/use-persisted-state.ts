import { useCallback, useState } from "react";

/**
 * useState backed by localStorage. `validate` guards against stale or
 * hand-edited values; anything it rejects falls back to `initial`.
 */
export function usePersistedState<T extends string>(
  key: string,
  initial: T,
  validate: (value: string) => value is T,
): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => {
    if (typeof window === "undefined") return initial;
    try {
      const stored = window.localStorage.getItem(key);
      return stored !== null && validate(stored) ? stored : initial;
    } catch {
      return initial;
    }
  });

  const set = useCallback(
    (next: T) => {
      setValue(next);
      try {
        window.localStorage.setItem(key, next);
      } catch {
        /* storage unavailable (private mode); keep in memory */
      }
    },
    [key],
  );

  return [value, set];
}
