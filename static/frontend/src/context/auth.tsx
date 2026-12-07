import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { errorFromResponse } from "@/lib/api/errors";
import { SESSION_EXPIRED_EVENT } from "@/lib/api/client";
import { notify } from "@/lib/notify";

/**
 * Outcome of a login attempt. The session itself lives in an HttpOnly,
 * SameSite=Strict cookie set by the server; the client never sees or stores
 * the token.
 */
export type LoginResult =
    | { status: "ok" }
    | { status: "invalid" }
    | { status: "rate_limited"; retryAfter: number }
    | { status: "network" }
    | { status: "server"; message?: string };

interface AuthContextType {
    isAuthenticated: boolean;
    isAuthEnabled: boolean;
    isLoading: boolean;
    login: (password: string) => Promise<LoginResult>;
    logout: () => Promise<void>;
    checkAuthStatus: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/** Key used by older builds that kept the JWT in localStorage. */
const LEGACY_TOKEN_KEY = "beamdrop_token";

const DEFAULT_RETRY_SECONDS = 60;

/**
 * Parse a Retry-After header (delta-seconds or HTTP-date) into whole seconds.
 * Falls back to a conservative default when absent or malformed.
 */
export function parseRetryAfter(value: string | null, fallback = DEFAULT_RETRY_SECONDS): number {
    if (!value) return fallback;
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
        return Math.max(1, parseInt(trimmed, 10));
    }
    const date = Date.parse(trimmed);
    if (!Number.isNaN(date)) {
        return Math.max(1, Math.ceil((date - Date.now()) / 1000));
    }
    return fallback;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const [isAuthenticated, setIsAuthenticated] = useState(false);
    const [isAuthEnabled, setIsAuthEnabled] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const queryClient = useQueryClient();

    // One-time cleanup: purge any token an older build left in localStorage,
    // where any injected script could read it.
    useEffect(() => {
        try {
            window.localStorage.removeItem(LEGACY_TOKEN_KEY);
        } catch {
            // Storage may be unavailable (privacy mode); nothing to clean.
        }
    }, []);

    const checkAuthStatus = useCallback(async () => {
        try {
            const response = await fetch("/auth/status", { credentials: "same-origin" });
            if (!response.ok) throw await errorFromResponse(response);
            const data = await response.json();
            setIsAuthEnabled(Boolean(data.authEnabled));
            setIsAuthenticated(Boolean(data.authenticated));
        } catch (error) {
            notify.error("Couldn't check your session", error, {
                retry: () => void checkAuthStatusRef.current(),
            });
        } finally {
            setIsLoading(false);
        }
    }, []);

    const checkAuthStatusRef = useRef(checkAuthStatus);
    checkAuthStatusRef.current = checkAuthStatus;

    useEffect(() => {
        checkAuthStatus();
    }, [checkAuthStatus]);

    // Any API call that gets a 401 (lib/api/client.ts) means the session
    // ended server-side: drop cached data and return to the sign-in screen,
    // announcing it once instead of failing each request separately.
    useEffect(() => {
        const onExpired = () => {
            if (!isAuthEnabled || !isAuthenticated) return;
            setIsAuthenticated(false);
            queryClient.clear();
            notify.warning("You've been signed out", {
                id: "session-expired",
                description: "Your session expired. Sign in again to pick up where you left off.",
            });
        };
        window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
        return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
    }, [isAuthEnabled, isAuthenticated, queryClient]);

    const login = useCallback(async (password: string): Promise<LoginResult> => {
        let response: Response;
        try {
            // Goes through the global fetch interceptor (lib/csrf.ts), which
            // attaches X-CSRF-Token to state-changing requests.
            response = await fetch("/auth/login", {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ password }),
            });
        } catch {
            return { status: "network" };
        }

        if (response.status === 429) {
            return {
                status: "rate_limited",
                retryAfter: parseRetryAfter(response.headers.get("Retry-After")),
            };
        }

        let data: { success?: boolean; message?: string } = {};
        try {
            data = await response.json();
        } catch {
            // Non-JSON body (proxy error page etc.) — handled by status below.
        }

        if (response.ok && data.success) {
            // The server set the HttpOnly session cookie; never persist the
            // token client-side.
            setIsAuthenticated(true);
            return { status: "ok" };
        }

        if (response.status === 401) {
            return { status: "invalid" };
        }

        return { status: "server", message: data.message };
    }, []);

    const logout = useCallback(async (): Promise<void> => {
        try {
            const response = await fetch("/auth/logout", { method: "POST", credentials: "same-origin" });
            if (!response.ok) throw await errorFromResponse(response);
        } catch {
            notify.warning("Signed out on this device", {
                description:
                    "Couldn't reach the server to end the session there. It expires on its own within 24 hours.",
            });
        } finally {
            setIsAuthenticated(false);
            queryClient.clear();
        }
    }, [queryClient]);

    return (
        <AuthContext.Provider
            value={{
                isAuthenticated,
                isAuthEnabled,
                isLoading,
                login,
                logout,
                checkAuthStatus,
            }}
        >
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() {
    const context = useContext(AuthContext);
    if (context === undefined) {
        throw new Error("useAuth must be used within an AuthProvider");
    }
    return context;
}
