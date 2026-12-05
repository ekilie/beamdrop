import { useEffect, useState } from "react";
import { FloatingInput } from "@/components/watermelon/floating-input";
import { Eye } from "@/components/animate-ui/icons/eye";
import { EyeOff } from "@/components/animate-ui/icons/eye-off";
import { cn } from "@/lib/utils";

interface PasswordFieldProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  label?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  autoComplete?: string;
  invalid?: boolean;
  describedBy?: string;
}

/** Floating-label password input with a show/hide toggle. */
export function PasswordField({
  id,
  value,
  onChange,
  label = "Password",
  disabled,
  autoFocus,
  autoComplete = "current-password",
  invalid,
  describedBy,
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);

  // Hide again once the field is cleared (e.g. after a failed attempt).
  useEffect(() => {
    if (!value) setVisible(false);
  }, [value]);

  return (
    <div className="relative">
      <FloatingInput
        id={id}
        name="password"
        label={label}
        aria-label={label}
        type={visible ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        autoFocus={autoFocus}
        autoComplete={autoComplete}
        spellCheck={false}
        autoCapitalize="off"
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        className={cn(
          "h-11 rounded-md border-border-strong bg-card py-0 pr-12 font-mono text-sm shadow-subtle",
          "focus:ring-2 focus:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-60",
          invalid && "border-destructive focus:border-destructive focus:ring-destructive/20",
        )}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        disabled={disabled}
        aria-label={visible ? "Hide password" : "Show password"}
        aria-pressed={visible}
        aria-controls={id}
        className="absolute right-1.5 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
      >
        {visible ? <EyeOff size={16} animateOnHover /> : <Eye size={16} animateOnHover />}
      </button>
    </div>
  );
}

/** Seconds remaining until `until` (epoch ms), ticking once per second. */
export function useCooldown(until: number | null): number {
  const compute = () => (until ? Math.max(0, Math.ceil((until - Date.now()) / 1000)) : 0);
  const [remaining, setRemaining] = useState(compute);

  useEffect(() => {
    setRemaining(compute());
    if (!until) return;
    const id = window.setInterval(() => {
      const next = compute();
      setRemaining(next);
      if (next <= 0) window.clearInterval(id);
    }, 1000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [until]);

  return remaining;
}

export function pluralSeconds(n: number) {
  return `${n} second${n === 1 ? "" : "s"}`;
}
