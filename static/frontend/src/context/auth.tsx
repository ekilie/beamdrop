import React, { createContext, useContext, useState, useEffect, useCallback } from "react";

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
            if (response.ok) {
                const data = await response.json();
                setIsAuthEnabled(Boolean(data.authEnabled));
                setIsAuthenticated(Boolean(data.authenticated));
            }
        } catch (error) {
            console.error("Failed to check auth status:", error);
        } finally {
            setIsLoading(false);
        }
    }, []);

    useEffect(() => {
        checkAuthStatus();
    }, [checkAuthStatus]);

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
        } catch (error) {
            console.error("Login request failed:", error);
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
            await fetch("/auth/logout", { method: "POST", credentials: "same-origin" });
        } catch (error) {
            console.error("Logout failed:", error);
        } finally {
            setIsAuthenticated(false);
        }
    }, []);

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
