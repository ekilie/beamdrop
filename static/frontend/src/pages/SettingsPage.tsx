import { useId, type ReactNode } from "react";
import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { type Theme, useTheme } from "@/components/ThemeProvider";
import { Page, PageHeader } from "@/components/layout/Page";
import { useSettings } from "@/context/settings";

const THEME_OPTIONS: { value: Theme; label: string; icon: LucideIcon }[] = [
  { value: "system", label: "Match system", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

/** A titled group of setting rows on one surface. */
function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h2 id={id} className="text-sm font-semibold text-foreground">
        {title}
      </h2>
      <div className="divide-y divide-border rounded-lg border border-border bg-card">{children}</div>
    </section>
  );
}

/** One setting: what it is on the left, its control on the right. */
function Row({
  label,
  description,
  htmlFor,
  control,
}: {
  label: string;
  description?: ReactNode;
  htmlFor?: string;
  control: ReactNode;
}) {
  const Label = htmlFor ? "label" : "p";
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3.5 sm:gap-6">
      <div className="min-w-0">
        <Label htmlFor={htmlFor} className="text-sm font-medium text-foreground">
          {label}
        </Label>
        {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}

export default function SettingsPage() {
  const { showHiddenFiles, setShowHiddenFiles } = useSettings();
  const { theme, setTheme } = useTheme();
  const themeId = useId();
  const hiddenId = useId();

  return (
    <Page width="reading">
      <PageHeader
        title="Settings"
        description="Preferences for this browser. They're saved on this device and don't change the server."
      />

      <Group title="Appearance">
        <Row
          label="Theme"
          description="Light, dark, or whatever your system uses."
          htmlFor={themeId}
          control={
            <Select value={theme} onValueChange={(v) => setTheme(v as Theme)}>
              <SelectTrigger id={themeId} className="w-40 sm:w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
                  <SelectItem key={value} value={value}>
                    <span className="flex items-center gap-2">
                      <Icon className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                      {label}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      </Group>

      <Group title="Files">
        <Row
          label="Show hidden files"
          description="List files and folders whose names start with a dot."
          htmlFor={hiddenId}
          control={<Switch id={hiddenId} checked={showHiddenFiles} onCheckedChange={setShowHiddenFiles} />}
        />
      </Group>

      <Group title="About">
        <Row
          label="Developer"
          control={
            <a
              href="https://github.com/tacherasasi"
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm text-primary underline-offset-4 hover:underline"
            >
              Tachera Sasi
            </a>
          }
        />
        <Row
          label="Source and issues"
          control={
            <a
              href="https://github.com/ekilie/beamdrop"
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm text-primary underline-offset-4 hover:underline"
            >
              ekilie/beamdrop
            </a>
          }
        />
      </Group>
    </Page>
  );
}
