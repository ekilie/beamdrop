package api

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestGetObject_IsSandboxed(t *testing.T) {
	sharedDir := t.TempDir()
	bucketDir := filepath.Join(sharedDir, "buckets", "photos")
	if err := os.MkdirAll(bucketDir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bucketDir, "evil.html"), []byte("<script>alert(1)</script>"), 0644); err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	NewObjectHandler(sharedDir, nil).Handle(rec, httptest.NewRequest(http.MethodGet, "/api/v1/buckets/photos/evil.html", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("expected nosniff, got %q", got)
	}
	if csp := rec.Header().Get("Content-Security-Policy"); !strings.HasPrefix(csp, "sandbox") {
		t.Fatalf("expected sandbox CSP, got %q", csp)
	}
}
