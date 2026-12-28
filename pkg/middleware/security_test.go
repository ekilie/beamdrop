package middleware

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSecurityHeaders_Default(t *testing.T) {
	handler := SecurityHeaders(false, false)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "/test", nil)
	handler.ServeHTTP(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}

	if v := w.Header().Get("X-Frame-Options"); v != "SAMEORIGIN" {
		t.Fatalf("expected X-Frame-Options: SAMEORIGIN, got %q", v)
	}
	if v := w.Header().Get("X-Content-Type-Options"); v != "nosniff" {
		t.Fatalf("expected X-Content-Type-Options: nosniff, got %q", v)
	}
	if v := w.Header().Get("Referrer-Policy"); v != "strict-origin-when-cross-origin" {
		t.Fatalf("expected Referrer-Policy header, got %q", v)
	}
	if v := w.Header().Get("Permissions-Policy"); v == "" {
		t.Fatal("expected Permissions-Policy header")
	}
	if v := w.Header().Get("Content-Security-Policy"); v == "" {
		t.Fatal("expected Content-Security-Policy header")
	}
}

func TestSecurityHeaders_NoCSP(t *testing.T) {
	handler := SecurityHeaders(false, true)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "/test", nil)
	handler.ServeHTTP(w, r)

	if v := w.Header().Get("Content-Security-Policy"); v != "" {
		t.Fatal("CSP should be empty when disabled")
	}
}

func TestSecurityHeaders_HSTS(t *testing.T) {
	handler := SecurityHeaders(true, false)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	// Without TLS, HSTS should NOT be set
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "/test", nil)
	handler.ServeHTTP(w, r)

	if v := w.Header().Get("Strict-Transport-Security"); v != "" {
		t.Fatal("HSTS should not be set without TLS")
	}

	// With TLS, HSTS should be set
	w2 := httptest.NewRecorder()
	r2 := httptest.NewRequest("GET", "/test", nil)
	r2.TLS = &tls.ConnectionState{}
	handler.ServeHTTP(w2, r2)

	if v := w2.Header().Get("Strict-Transport-Security"); v == "" {
		t.Fatal("HSTS should be set with TLS")
	}
}

func TestSecurityHeaders_AppCSPAllowsSameOriginPreviews(t *testing.T) {
	handler := SecurityHeaders(false, false)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest("GET", "/", nil))

	csp := w.Header().Get("Content-Security-Policy")
	for _, d := range []string{"media-src 'self' blob:", "frame-src 'self' blob:", "worker-src 'self' blob:", "frame-ancestors 'self'", "script-src 'self';", "object-src 'none'"} {
		if !strings.Contains(csp, d) {
			t.Fatalf("CSP %q missing %q", csp, d)
		}
	}
	if strings.Contains(csp, "unsafe-eval") || strings.Contains(csp, "script-src 'self' 'unsafe-inline'") {
		t.Fatalf("CSP must not allow inline/eval scripts: %q", csp)
	}
}

func TestSetUserContentHeaders(t *testing.T) {
	cases := []struct {
		name, cspPrefix, contentType string
	}{
		{"page.html", "sandbox", ""},
		{"image.svg", "sandbox", ""},
		{"doc.PDF", "frame-ancestors 'self'", ""},
		{"app.js", "sandbox", "text/plain; charset=utf-8"},
		{"style.css", "sandbox", "text/plain; charset=utf-8"},
	}
	for _, tc := range cases {
		w := httptest.NewRecorder()
		SetUserContentHeaders(w, tc.name)
		if got := w.Header().Get("Content-Security-Policy"); !strings.HasPrefix(got, tc.cspPrefix) {
			t.Fatalf("%s: CSP %q, want prefix %q", tc.name, got, tc.cspPrefix)
		}
		if got := w.Header().Get("X-Content-Type-Options"); got != "nosniff" {
			t.Fatalf("%s: expected nosniff", tc.name)
		}
		if got := w.Header().Get("Content-Type"); got != tc.contentType {
			t.Fatalf("%s: Content-Type %q, want %q", tc.name, got, tc.contentType)
		}
	}
}
