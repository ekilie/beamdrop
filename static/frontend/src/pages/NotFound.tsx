import { Link, useRouterState } from "@tanstack/react-router";
import { AnimateIcon } from "@animate-ui/react/icons";
import { Button } from "@/components/ui/button";
import { LogoMark } from "@/components/brand/Logo";
import { PlaceIcon } from "@/components/icons/actions";

const NotFound = () => {
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  return (
    <div className="dot-grid relative flex min-h-svh items-center justify-center bg-background px-4 py-12">
      {/* Fade the dot grid out towards the edges */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_0%,hsl(var(--background))_70%)]"
      />

      <main className="relative w-full max-w-md animate-rise-in text-center">
        <Link
          to="/"
          aria-label="Beamdrop home"
          className="mx-auto mb-10 inline-flex items-center gap-2 rounded-md"
        >
          <LogoMark className="size-6" />
          <span className="font-display text-base font-semibold tracking-[-0.035em] text-foreground">
            beamdrop
          </span>
        </Link>

        <p className="eyebrow mb-3">Error 404</p>
        <h1 className="text-4xl font-semibold text-foreground sm:text-5xl">
          Nothing beamed here
        </h1>
        <p className="mx-auto mt-4 max-w-[46ch] text-sm text-muted-foreground">
          There is no page at{" "}
          <code className="break-all rounded-sm bg-sunken px-1.5 py-0.5 font-mono text-xs text-foreground">
            {pathname}
          </code>
          . It may have moved, or the link was mistyped.
        </p>

        <AnimateIcon animateOnHover asChild>
          <Button asChild className="mt-8">
            <Link to="/">
              <PlaceIcon.files size={16} />
              Back to files
            </Link>
          </Button>
        </AnimateIcon>
      </main>
    </div>
  );
};

export default NotFound;
