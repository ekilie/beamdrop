// Package middleware provides HTTP middleware, including per-IP rate limiting.
package middleware

import (
	"mime"
	"net/http"
	"path"
	"strings"
)

// AppCSP is the Content-Security-Policy for the application itself.
// blob: is allowed for media, frames and workers because previews of
// password-protected shares are fetched with a header and rendered from blob:
// URLs; frames are limited to the app's own origin.
const AppCSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' blob:; " +
	"worker-src 'self' blob:; font-src 'self' data:; connect-src 'self' ws: wss:; " +
	"object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'"

// SecurityHeaders adds security-related HTTP headers to all responses
func SecurityHeaders(enableHSTS bool, disableCSP bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// Prevent clickjacking attacks. SAMEORIGIN (not DENY) so the app
			// can frame its own file previews (PDF iframes).
			w.Header().Set("X-Frame-Options", "SAMEORIGIN")

			// Prevent MIME type sniffing
			w.Header().Set("X-Content-Type-Options", "nosniff")

			// Referrer policy for privacy
			w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")

			// Content Security Policy (skip when running behind CDN/proxy that injects scripts)
			if !disableCSP {
				w.Header().Set("Content-Security-Policy", AppCSP)
			}

			// Restrict browser features
			w.Header().Set("Permissions-Policy", "geolocation=(), microphone=(), camera=()")

			// Only add HSTS if TLS is enabled
			if enableHSTS && r.TLS != nil {
				// Enforce HTTPS for 1 year
				w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
			}

			next.ServeHTTP(w, r)
		})
	}
}

// UserContentCSP is the Content-Security-Policy applied to every response that
// serves a user-supplied file (uploads, share links, presigned URLs, S3
// objects). The "sandbox" directive gives the document an opaque origin and
// disables script execution, so an uploaded HTML or SVG file cannot run
// JavaScript against the application origin (stored XSS) even when opened
// directly. Images, media and plain text still render normally, and the file
// may be framed by the app itself for previews.
const UserContentCSP = "sandbox; default-src 'none'; img-src 'self' data: blob:; " +
	"media-src 'self' blob:; style-src 'unsafe-inline'; frame-ancestors 'self'"

// userContentPDFCSP is used for PDFs instead of UserContentCSP: browsers'
// built-in PDF viewers refuse to render inside a sandboxed document, which
// would break in-app PDF previews. A PDF served with nosniff and an
// application/pdf type cannot execute script in the app origin.
const userContentPDFCSP = "frame-ancestors 'self'"

// SetUserContentHeaders sets the defensive headers for serving the
// user-supplied file called name. It overrides the application CSP and frame
// options set by SecurityHeaders, and is applied even when -disable-csp is
// set because it is what keeps uploaded markup from executing.
func SetUserContentHeaders(w http.ResponseWriter, name string) {
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "SAMEORIGIN")
	ext := strings.ToLower(path.Ext(name))
	if ext == ".pdf" {
		h.Set("Content-Security-Policy", userContentPDFCSP)
	} else {
		h.Set("Content-Security-Policy", UserContentCSP)
	}
	// An uploaded .js/.css file served with its real type would satisfy the
	// app's script-src/style-src 'self' and could be pulled into a page as a
	// script gadget. Serve it as plain text; with nosniff the browser then
	// refuses to execute or apply it.
	if isActiveContentExt(ext) {
		h.Set("Content-Type", "text/plain; charset=utf-8")
	}
}

// isActiveContentExt reports whether files with extension ext (lower-case,
// with dot) would be executed or applied by a browser when loaded as a
// script or stylesheet.
func isActiveContentExt(ext string) bool {
	switch ext {
	case ".js", ".mjs", ".cjs", ".css", ".wasm":
		return true
	}
	t := mime.TypeByExtension(ext)
	return strings.Contains(t, "javascript") || strings.Contains(t, "ecmascript")
}

// ContentDisposition builds a Content-Disposition header value with a safely
// escaped filename (quoted-string, or RFC 2231 filename* for non-ASCII), so a
// file name containing quotes or control characters cannot break out of the
// header parameter.
func ContentDisposition(dispositionType, name string) string {
	// Plain printable-ASCII names keep the familiar quoted form.
	plain := name != ""
	for i := 0; i < len(name); i++ {
		if c := name[i]; c < 0x20 || c > 0x7e || c == '"' || c == '\\' {
			plain = false
			break
		}
	}
	if plain {
		return dispositionType + `; filename="` + name + `"`
	}
	if v := mime.FormatMediaType(dispositionType, map[string]string{"filename": name}); v != "" {
		return v
	}
	// FormatMediaType rejects some inputs (e.g. control characters); fall back
	// to a conservative ASCII-only name.
	safe := strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f || r > 0x7e || r == '"' || r == '\\' {
			return '_'
		}
		return r
	}, name)
	if v := mime.FormatMediaType(dispositionType, map[string]string{"filename": safe}); v != "" {
		return v
	}
	return dispositionType
}
