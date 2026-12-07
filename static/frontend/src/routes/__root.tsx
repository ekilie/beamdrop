import { createRootRoute, Outlet } from "@tanstack/react-router";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/components/ThemeProvider";
import NotFound from "@/pages/NotFound";
import { useNetworkStatusToasts } from "@/hooks/use-network-status-toasts";

export const Route = createRootRoute({
  component: RootLayout,
  notFoundComponent: NotFound,
});

function RootLayout() {
  useNetworkStatusToasts();
  return (
    <ThemeProvider defaultTheme="system" storageKey="beamdrop-ui-theme">
      <TooltipProvider delayDuration={200} skipDelayDuration={300}>
        <Toaster />
        <Sonner />
        <Outlet />
      </TooltipProvider>
    </ThemeProvider>
  );
}
