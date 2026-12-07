import { ThemeProvider as NextThemesProvider, useTheme as useNextTheme } from "next-themes";

export type Theme = "dark" | "light" | "system";

type ThemeProviderProps = {
  children: React.ReactNode;
  defaultTheme?: Theme;
  storageKey?: string;
};

// Thin wrapper over next-themes so Watermelon/Animate UI components that call
// next-themes' useTheme share the same state as the rest of the app.
export function ThemeProvider({
  children,
  defaultTheme = "system",
  storageKey = "beamdrop-ui-theme",
}: ThemeProviderProps) {
  return (
    <NextThemesProvider
      attribute="class"
      defaultTheme={defaultTheme}
      storageKey={storageKey}
      enableSystem
      disableTransitionOnChange
    >
      {children}
    </NextThemesProvider>
  );
}

export const useTheme = () => {
  const { theme, setTheme, resolvedTheme } = useNextTheme();
  return {
    theme: (theme ?? "system") as Theme,
    resolvedTheme: (resolvedTheme ?? "light") as "light" | "dark",
    setTheme: (t: Theme) => setTheme(t),
  };
};
