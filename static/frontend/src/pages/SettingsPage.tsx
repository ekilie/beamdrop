import { useId, type KeyboardEvent, type ReactNode } from "react";
import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { type Theme, useTheme } from "@/components/ThemeProvider";
import { useSettings } from "@/context/settings";
import { cn } from "@/lib/utils";

const THEME_OPTIONS: { value: Theme; label: string; icon: LucideIcon }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

function Section({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="grid gap-4 border-t border-border py-8 first:border-t-0 first:pt-0 md:grid-cols-[200px_1fr] md:gap-10"
    >
      <div>
        <h2 id={id} className="text-sm font-semibold text-foreground">
          {title}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">{description}</p>
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

function SwitchRow({
  label,
  description,
  checked,
  onCheckedChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-6 rounded-lg border border-border bg-card p-4">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-medium text-foreground">
          {label}
        </label>
        <p id={`${id}-desc`} className="mt-0.5 text-sm text-muted-foreground">
          {description}
        </p>
      </div>
      <Switch
        id={id}
        aria-describedby={`${id}-desc`}
        checked={checked}
        onCheckedChange={onCheckedChange}
        className="mt-0.5"
      />
    </div>
  );
}

function ThemePicker() {
  const { theme, setTheme } = useTheme();

  // Radio-group keyboard model: arrows move and select, one tab stop.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? -1
          : 0;
    if (!step) return;
    e.preventDefault();
    const i = THEME_OPTIONS.findIndex((o) => o.value === theme);
    const next =
      THEME_OPTIONS[(i + step + THEME_OPTIONS.length) % THEME_OPTIONS.length];
    setTheme(next.value);
    e.currentTarget
      .querySelector<HTMLButtonElement>(`[data-value="${next.value}"]`)
      ?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      onKeyDown={onKeyDown}
      className="grid max-w-md grid-cols-3 gap-2"
    >
      {THEME_OPTIONS.map(({ value, label, icon: Icon }) => {
        const active = theme === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={active}
            data-value={value}
            tabIndex={active ? 0 : -1}
            onClick={() => setTheme(value)}
            className={cn(
              "flex flex-col items-start gap-3 rounded-lg border bg-card p-3 text-left text-sm transition-colors duration-150 ease-smooth",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
              active
                ? "border-primary bg-primary-soft text-foreground"
                : "border-border text-muted-foreground hover:border-border-strong hover:text-foreground",
            )}
          >
            <Icon
              className={cn("size-4", active && "text-primary")}
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span className="font-medium">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

export default function SettingsPage() {
  const { showHiddenFiles, setShowHiddenFiles } = useSettings();

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-6 animate-fade-in md:px-6">
      <header className="mb-8">
        <h1 className="text-2xl font-semibold text-foreground">Settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Preferences for this browser. They are stored locally and do not
          change the server.
        </p>
      </header>

      <Section
        title="Appearance"
        description="Pick a theme, or follow your system setting."
      >
        <ThemePicker />
      </Section>

      <Section title="Files" description="How the file browser lists items.">
        <SwitchRow
          label="Show hidden files"
          description="Display files and folders whose names start with a dot."
          checked={showHiddenFiles}
          onCheckedChange={setShowHiddenFiles}
        />
      </Section>

      <Section title="About" description="Beamdrop is a self-hosted file server.">
        <div className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
          Developed by{" "}
          <a
            href="https://github.com/tacherasasi"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline-offset-4 hover:underline"
          >
            Tachera Sasi
          </a>
          . Source and issues on{" "}
          <a
            href="https://github.com/ekilie/beamdrop"
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline-offset-4 hover:underline"
          >
            GitHub
          </a>
          .
        </div>
      </Section>
    </div>
  );
}
