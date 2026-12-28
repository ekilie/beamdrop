package handlers

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ekilie/beamdrop/pkg/db"
	"github.com/ekilie/beamdrop/pkg/middleware"
)

const xssPayload = `<html><body><script>fetch('/api/v1/keys',{method:'POST'})</script></body></html>`

func writeUserFiles(t *testing.T, dir string) {
	t.Helper()
	files := map[string]string{
		"evil.html": xssPayload,
		"evil.svg":  `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>`,
		"gadget.js": `alert(document.cookie)`,
		"doc.pdf":   "%PDF-1.4\n",
		"pic.png":   "\x89PNG\r\n\x1a\n",
		"notes.txt": "hello",
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0644); err != nil {
			t.Fatal(err)
		}
	}
}

func assertSandboxed(t *testing.T, label string, h http.Header) {
	t.Helper()
	if got := h.Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("%s: expected nosniff, got %q", label, got)
	}
	csp := h.Get("Content-Security-Policy")
	if !strings.HasPrefix(csp, "sandbox") {
		t.Fatalf("%s: expected sandbox CSP, got %q", label, csp)
	}
}

func TestListFiles_ServesFilesSandboxedWithRealType(t *testing.T) {
	setupDownloadZipTestDB(t)
	sharedDir := t.TempDir()
	writeUserFiles(t, sharedDir)
	h := NewFileHandler(sharedDir, 0)

	get := func(p string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h.ListFiles(rec, httptest.NewRequest(http.MethodGet, "/files?path="+p, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: expected 200, got %d", p, rec.Code)
		}
		return rec
	}

	for _, p := range []string{"evil.html", "evil.svg", "notes.txt", "pic.png"} {
		rec := get(p)
		assertSandboxed(t, p, rec.Header())
		if ct := rec.Header().Get("Content-Type"); strings.HasPrefix(ct, "application/json") {
			t.Fatalf("%s: file served with JSON content type %q", p, ct)
		}
	}
	if ct := get("pic.png").Header().Get("Content-Type"); ct != "image/png" {
		t.Fatalf("pic.png: expected image/png, got %q", ct)
	}
	// Uploaded scripts must not be usable as same-origin <script src>.
	if ct := get("gadget.js").Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/plain") {
		t.Fatalf("gadget.js: expected text/plain, got %q", ct)
	}
	// PDFs cannot render in a sandboxed document: frame-ancestors only.
	pdf := get("doc.pdf").Header()
	if csp := pdf.Get("Content-Security-Policy"); csp != "frame-ancestors 'self'" {
		t.Fatalf("doc.pdf: unexpected CSP %q", csp)
	}
	if pdf.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatal("doc.pdf: expected nosniff")
	}

	// Directory listings stay JSON.
	rec := httptest.NewRecorder()
	h.ListFiles(rec, httptest.NewRequest(http.MethodGet, "/files?path=", nil))
	if ct := rec.Header().Get("Content-Type"); ct != "application/json" {
		t.Fatalf("listing: expected application/json, got %q", ct)
	}
}

func TestDownload_ForcesAttachment(t *testing.T) {
	setupDownloadZipTestDB(t)
	sharedDir := t.TempDir()
	writeUserFiles(t, sharedDir)
	h := NewFileHandler(sharedDir, 0)

	rec := httptest.NewRecorder()
	h.Download(rec, httptest.NewRequest(http.MethodGet, "/download?file=evil.html", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	assertSandboxed(t, "download", rec.Header())
	if ct := rec.Header().Get("Content-Type"); ct != "application/octet-stream" {
		t.Fatalf("expected octet-stream, got %q", ct)
	}
	if cd := rec.Header().Get("Content-Disposition"); cd != `attachment; filename="evil.html"` {
		t.Fatalf("unexpected Content-Disposition %q", cd)
	}
}

func TestShareAccess_InlineAndDownloadAreSandboxed(t *testing.T) {
	setupDownloadZipTestDB(t)
	sharedDir := t.TempDir()
	writeUserFiles(t, sharedDir)

	link, err := db.CreateShareableLink("evil.html", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	h := NewShareableLinkHandler(sharedDir)

	for _, mode := range []string{"inline", "download"} {
		rec := httptest.NewRecorder()
		h.Access(rec, httptest.NewRequest(http.MethodGet, "/api/shares/access/"+link.Token+"?mode="+mode, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("mode=%s: expected 200, got %d", mode, rec.Code)
		}
		assertSandboxed(t, "share "+mode, rec.Header())
	}

	rec := httptest.NewRecorder()
	h.DownloadRaw(rec, httptest.NewRequest(http.MethodGet, "/api/shares/download/"+link.Token, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("raw download: expected 200, got %d", rec.Code)
	}
	assertSandboxed(t, "share raw download", rec.Header())
	if cd := rec.Header().Get("Content-Disposition"); !strings.HasPrefix(cd, "attachment") {
		t.Fatalf("raw download: expected attachment, got %q", cd)
	}
}

func TestContentDisposition_EscapesHostileNames(t *testing.T) {
	cases := map[string]string{
		"report.pdf":   `attachment; filename="report.pdf"`,
		`a"; x=y.html`: `attachment; filename="a\"; x=y.html"`,
		"résumé.pdf":   `attachment; filename*=utf-8''r%C3%A9sum%C3%A9.pdf`,
	}
	for in, want := range cases {
		if got := middleware.ContentDisposition("attachment", in); got != want {
			t.Fatalf("ContentDisposition(%q) = %q, want %q", in, got, want)
		}
	}
	if got := middleware.ContentDisposition("attachment", "a\r\nSet-Cookie: x=1"); strings.ContainsAny(got, "\r\n") {
		t.Fatalf("header injection not prevented: %q", got)
	}
}

func TestPresignedDownload_IsSandboxed(t *testing.T) {
	setupDownloadZipTestDB(t)
	sharedDir := t.TempDir()
	bucketDir := filepath.Join(sharedDir, "buckets", "photos")
	if err := os.MkdirAll(bucketDir, 0755); err != nil {
		t.Fatal(err)
	}
	writeUserFiles(t, bucketDir)

	for _, key := range []string{"evil.html", "evil.svg", "gadget.js"} {
		p, err := db.CreatePresignedURL("photos", key, "GET", "test", nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		rec := httptest.NewRecorder()
		NewDownloadHandler(sharedDir, nil).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/dl/"+p.Token, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: expected 200, got %d", key, rec.Code)
		}
		assertSandboxed(t, "/dl "+key, rec.Header())
		if key == "gadget.js" && !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/plain") {
			t.Fatalf("gadget.js served as %q", rec.Header().Get("Content-Type"))
		}
	}
}
