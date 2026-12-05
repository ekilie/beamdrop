import { createFileRoute, Outlet, useRouterState } from "@tanstack/react-router";
import { AnimateIcon } from "@animate-ui/react/icons";
import { PanelLeft } from "@/components/animate-ui/icons/panel-left";
import { LoaderCircle } from "@/components/animate-ui/icons/loader-circle";
import { SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { AppSidebar, findNavItem } from "@/components/AppSidebar";
import { AuthProvider, useAuth } from "@/context/auth";
import Login from "@/pages/Login";

export const Route = createFileRoute("/_authenticated")({
  component: AuthenticatedLayout,
});

const isMac =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

function AuthenticatedLayout() {
  return (
    <AuthProvider>
      <ProtectedRoute>
        <MainLayout />
      </ProtectedRoute>
    </AuthProvider>
  );
}

function FullPageLoader() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-svh items-center justify-center bg-background"
    >
      <div className="flex animate-fade-in items-center gap-2.5 text-muted-foreground">
        <LoaderCircle animate loop size={18} className="text-primary" />
        <span className="text-sm">Loading beamdrop…</span>
      </div>
    </div>
  );
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isAuthEnabled, isLoading } = useAuth();

  if (isLoading) return <FullPageLoader />;
  if (isAuthEnabled && !isAuthenticated) return <Login />;

  return <>{children}</>;
}

function SidebarToggle() {
  const { toggleSidebar } = useSidebar();
  return (
    <Tooltip>
      <AnimateIcon animateOnHover asChild>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={toggleSidebar}
            aria-label="Toggle sidebar"
            className="text-muted-foreground hover:text-foreground"
          >
            <PanelLeft size={16} />
          </Button>
        </TooltipTrigger>
      </AnimateIcon>
      <TooltipContent side="bottom" className="flex items-center gap-2">
        Toggle sidebar
        <kbd className="rounded-sm bg-background/20 px-1 font-mono text-2xs">
          {isMac ? "⌘" : "Ctrl"} B
        </kbd>
      </TooltipContent>
    </Tooltip>
  );
}

function TopBar() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const match = findNavItem(pathname);
  const title = match?.item.label ?? "Not found";
  const section = match?.group.label;

  return (
    <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background/85 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/70 md:px-4">
      <SidebarToggle />
      <div className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
      <nav
        aria-label="Location"
        className="flex min-w-0 items-center gap-1.5 text-sm"
      >
        {section && section !== title && (
          <>
            <span className="hidden text-muted-foreground sm:inline">
              {section}
            </span>
            <span
              aria-hidden="true"
              className="hidden font-mono text-xs text-border-strong sm:inline"
            >
              /
            </span>
          </>
        )}
        <span
          aria-current="page"
          className="truncate font-medium text-foreground"
        >
          {title}
        </span>
      </nav>
    </header>
  );
}

function MainLayout() {
  return (
    <SidebarProvider>
      <AppSidebar />
      <div className="flex min-h-svh min-w-0 flex-1 flex-col bg-background">
        <TopBar />
        <main className="flex-1">
          <Outlet />
        </main>
      </div>
    </SidebarProvider>
  );
}
