package auth

import (
	"net/http"
	"strings"

	"github.com/ekilie/beamdrop/pkg/metrics"
)

// PublicRoutes are routes that don't require authentication
var PublicRoutes = []string{
	"/",                 // Landing page (will check auth status)
	"/auth/login",       // Login endpoint
	"/auth/status",      // Auth status check
	"/health",           // Health index
	"/health/live",      // Liveness probe
	"/health/ready",     // Readiness probe
	"/health/startup",   // Startup probe
	"/ready",            // Legacy readiness check
	"/metrics",          // Prometheus metrics
	"/favicon.ico",      // Browser tab icon, shown before login
	"/icon-192x192.png", // Logo mark on the login page
	"/api/v1/buckets",   // S3-compatible API (has its own HMAC auth)
}

// StaticPrefixes are static asset prefixes that don't require authentication
var StaticPrefixes = []string{
	"/assets/",
	"/static/",
	"/share/",             // Shareable link frontend pages (public SPA routes)
	"/api/shares/access/", // Shareable link access API (has its own password protection)
	"/api/v1/buckets/",    // S3-compatible API (has its own HMAC-SHA256 auth middleware)
	"/api/v1/presign",     // Presigned URL API (has its own HMAC-SHA256 auth middleware)
	"/dl/",                // Presigned URL downloads (public but token-protected)
}

// AuthMiddleware handles authentication for protected routes
type AuthMiddleware struct {
	passwordService *PasswordService
	// apiKeyRoutes are exact paths that authenticate with their own API key
	// (HMAC) middleware and must not also require a web session.
	apiKeyRoutes []string
}

// AllowAPIKeyRoute exempts an exact path from the session check because its
// handler authenticates requests with an API key signature instead. Only call
// it when that API key check is actually enabled.
func (m *AuthMiddleware) AllowAPIKeyRoute(path string) {
	m.apiKeyRoutes = append(m.apiKeyRoutes, path)
}

// NewAuthMiddleware creates a new auth middleware
func NewAuthMiddleware(ps *PasswordService) *AuthMiddleware {
	return &AuthMiddleware{
		passwordService: ps,
	}
}

// IsPublicRoute checks if the given path is a public route
func (m *AuthMiddleware) IsPublicRoute(path string) bool {
	// Check exact matches
	for _, route := range PublicRoutes {
		if path == route {
			return true
		}
	}

	for _, route := range m.apiKeyRoutes {
		if path == route {
			return true
		}
	}

	// Check static prefixes
	for _, prefix := range StaticPrefixes {
		if strings.HasPrefix(path, prefix) {
			return true
		}
	}

	return false
}

// RequireAuth wraps a handler with authentication checking
func (m *AuthMiddleware) RequireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// If auth is not enabled, pass through
		if !m.passwordService.IsEnabled() {
			next.ServeHTTP(w, r)
			return
		}

		// Check if it's a public route
		if m.IsPublicRoute(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}

		// Check for Authorization header
		authHeader := r.Header.Get("Authorization")
		if authHeader != "" {
			// Extract Bearer token
			parts := strings.SplitN(authHeader, " ", 2)
			if len(parts) == 2 && strings.ToLower(parts[0]) == "bearer" {
				token := parts[1]
				if m.passwordService.ValidateToken(token) {
					next.ServeHTTP(w, r)
					return
				}
			}
		}

		// Check for token in cookie
		cookie, err := r.Cookie("beamdrop_token")
		if err == nil && cookie.Value != "" {
			if m.passwordService.ValidateToken(cookie.Value) {
				next.ServeHTTP(w, r)
				return
			}
		}

		// Determine failure reason for metrics
		if authHeader != "" {
			metrics.AuthFailuresTotal.WithLabelValues("invalid_token").Inc()
		} else if cookie != nil {
			metrics.AuthFailuresTotal.WithLabelValues("expired_token").Inc()
		} else {
			metrics.AuthFailuresTotal.WithLabelValues("missing_token").Inc()
		}

		// Unauthorized
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		w.Write([]byte(`{"error": "unauthorized", "message": "Authentication required"}`))
	})
}

// Middleware returns the middleware function for use in the server
func (m *AuthMiddleware) Middleware(next http.Handler) http.Handler {
	return m.RequireAuth(next)
}
