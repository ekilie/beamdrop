import { useState } from "react";
import { AnimateIcon } from "@animate-ui/react/icons";
import { ArrowRight } from "@/components/animate-ui/icons/arrow-right";
import { CircleAlert } from "@/components/animate-ui/icons/circle-alert";
import { LoaderCircle } from "@/components/animate-ui/icons/loader-circle";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/brand/Logo";
import { MeshPanel, CaptionCarousel } from "@/components/brand/MeshHero";
import { LOGIN_GLYPHS } from "@/components/brand/FloatingFileGlyphs";
import { PasswordField, useCooldown, pluralSeconds } from "@/components/brand/PasswordField";
import { useAuth, type LoginResult } from "@/context/auth";
import { ApiError } from "@/lib/api/errors";
import { describeError } from "@/lib/notify";

const CAPTIONS = [
  "Drop a file. Beam it to any device on your network.",
  "S3-compatible API for your scripts and CI.",
  "Password-protected, expiring share links.",
];

type FormError =
  | { kind: "message"; text: string }
  | { kind: "rate_limited"; seconds: number }
  | null;

const Login = () => {
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<FormError>(null);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const remaining = useCooldown(lockedUntil);
  const locked = remaining > 0;
  const { login } = useAuth();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (locked || submitting) return;

    if (!password) {
      setError({ kind: "message", text: "Enter the server password to continue." });
      return;
    }

    setError(null);
    setSubmitting(true);
    let result: LoginResult;
    try {
      result = await login(password);
    } catch {
      // login() reports failures as results; a throw here is unexpected.
      result = { status: "server" };
    } finally {
      setSubmitting(false);
    }

    switch (result.status) {
      case "ok":
        return;
      case "invalid":
        setError({ kind: "message", text: "That password didn't match. Try again." });
        break;
      case "rate_limited":
        setLockedUntil(Date.now() + result.retryAfter * 1000);
        setError({ kind: "rate_limited", seconds: result.retryAfter });
        break;
      case "network":
        // Distinguish "this device is offline" from "the server is down".
        setError({
          kind: "message",
          text: describeError(new ApiError({ kind: navigator.onLine ? "unreachable" : "offline" })),
        });
        break;
      default: {
        // A short server message (e.g. a stale security token) is more useful
        // than a generic line; never show HTML pages or long bodies.
        const msg = result.message?.trim();
        const specific = msg && msg.length <= 200 && !msg.startsWith("<");
        setError({
          kind: "message",
          text: msg && /csrf/i.test(msg)
            ? describeError(new ApiError({ kind: "csrf" }))
            : specific
            ? msg.replace(/\.?$/, ". Try again in a moment.")
            : "Something went wrong on the server. Try again in a moment.",
        });
      }
    }
  };

  // The lockout message is only shown while the cooldown is running.
  const visibleError = error?.kind === "rate_limited" && !locked ? null : error;

  return (
    <div className="min-h-dvh bg-background p-3 lg:grid lg:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)] lg:gap-4 lg:p-4">
      {/* Brand panel: short banner on mobile, tall inset card on desktop */}
      <MeshPanel
        glyphs={LOGIN_GLYPHS}
        className="h-40 sm:h-52 lg:sticky lg:top-4 lg:h-[calc(100dvh-2rem)] lg:min-h-[560px]"
      >
        <div className="flex h-full flex-col justify-end p-5 sm:p-7 lg:p-9">
          <CaptionCarousel captions={CAPTIONS} className="hidden lg:flex" />
        </div>
      </MeshPanel>

      {/* Form */}
      <main className="flex items-center justify-center px-3 py-10 sm:px-6 lg:py-6">
        <div className="w-full max-w-[22rem] animate-rise-in">
          <Logo markClassName="size-8" wordmarkClassName="text-[1.3125rem]" />

          <h1 className="mt-10 font-display text-3xl font-semibold tracking-[-0.03em] text-foreground">
            Sign in to your drop
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            This server is password-protected. Use the password set by whoever runs it.
          </p>

          <form onSubmit={handleSubmit} className="mt-8 space-y-4" noValidate>
            <PasswordField
              id="login-password"
              value={password}
              onChange={(v) => {
                setPassword(v);
                if (error?.kind === "message") setError(null);
              }}
              disabled={submitting}
              autoFocus
              invalid={visibleError?.kind === "message"}
              describedBy={visibleError ? "login-error" : undefined}
            />

            {visibleError && (
              <p
                id="login-error"
                role="alert"
                className="flex items-start gap-2 text-sm text-destructive animate-fade-in"
              >
                <CircleAlert size={16} className="mt-0.5 shrink-0" />
                {visibleError.kind === "rate_limited" ? (
                  <span>
                    Too many attempts.{" "}
                    <span aria-hidden="true">
                      Try again in <span className="tabular-nums">{remaining}</span>{" "}
                      {remaining === 1 ? "second" : "seconds"}.
                    </span>
                    <span className="sr-only">Try again in {pluralSeconds(visibleError.seconds)}.</span>
                  </span>
                ) : (
                  <span>{visibleError.text}</span>
                )}
              </p>
            )}

            <AnimateIcon animateOnHover asChild>
              <Button type="submit" size="lg" className="w-full" disabled={submitting || locked}>
                {submitting ? (
                  <>
                    <LoaderCircle size={16} className="animate-spin" />
                    Signing in…
                  </>
                ) : locked ? (
                  <span>
                    Try again in <span className="tabular-nums">{remaining}s</span>
                  </span>
                ) : (
                  <>
                    Sign in
                    <ArrowRight size={16} />
                  </>
                )}
              </Button>
            </AnimateIcon>
          </form>
        </div>
      </main>
    </div>
  );
};

export default Login;
