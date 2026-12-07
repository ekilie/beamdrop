import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

interface SettingsContextType {
  /** Show files and folders whose name starts with a dot. */
  showHiddenFiles: boolean;
  setShowHiddenFiles: (show: boolean) => void;
}

const STORAGE_KEYS = {
  showHiddenFiles: "show-hidden-files",
} as const;

function readBool(key: string, fallback: boolean): boolean {
  try {
    const v = window.localStorage.getItem(key);
    return v === null ? fallback : v === "true";
  } catch {
    return fallback;
  }
}

function writeBool(key: string, value: boolean) {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // Storage unavailable (private mode, quota): keep the in-memory value.
  }
}

export const SettingContext = createContext<SettingsContextType | undefined>(
  undefined,
);

export const useSettings = () => {
  const context = useContext(SettingContext);
  if (!context) {
    throw new Error("useSettings must be used within a SettingsProvider");
  }
  return context;
};

export const SettingsProvider = ({ children }: { children: ReactNode }) => {
  const [showHiddenFiles, setShowHiddenFilesState] = useState<boolean>(() =>
    typeof window === "undefined"
      ? false
      : readBool(STORAGE_KEYS.showHiddenFiles, false),
  );

  useEffect(() => {
    writeBool(STORAGE_KEYS.showHiddenFiles, showHiddenFiles);
  }, [showHiddenFiles]);

  // Keep several open tabs in sync.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEYS.showHiddenFiles && e.newValue !== null) {
        setShowHiddenFilesState(e.newValue === "true");
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const setShowHiddenFiles = useCallback((show: boolean) => {
    setShowHiddenFilesState(show);
  }, []);

  const value = useMemo(
    () => ({ showHiddenFiles, setShowHiddenFiles }),
    [showHiddenFiles, setShowHiddenFiles],
  );

  return (
    <SettingContext.Provider value={value}>{children}</SettingContext.Provider>
  );
};
