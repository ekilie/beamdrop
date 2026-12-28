package handlers

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ekilie/beamdrop/pkg/db"
)

// shareTree creates base/share (the shared dir, with internal state) and a
// file outside it at base/outside.txt.
func shareTree(t *testing.T) (sharedDir string) {
	t.Helper()
	base := t.TempDir()
	sharedDir = filepath.Join(base, "share")
	if err := os.MkdirAll(filepath.Join(sharedDir, ".beamdrop"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sharedDir, ".beamdrop", "jwt_secret"), []byte("TOPSECRET"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sharedDir, "public.txt"), []byte("hi"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(base, "outside.txt"), []byte("HOSTFILE"), 0644); err != nil {
		t.Fatal(err)
	}
	return sharedDir
}

func TestShareCreate_RejectsTraversalAndInternalPaths(t *testing.T) {
	setupDownloadZipTestDB(t)
	sharedDir := shareTree(t)
	h := NewShareableLinkHandler(sharedDir)

	for _, p := range []string{"../outside.txt", "x/../../outside.txt", ".beamdrop", ".beamdrop/jwt_secret", "/.beamdrop"} {
		body, _ := json.Marshal(map[string]string{"path": p})
		rec := httptest.NewRecorder()
		h.Create(rec, httptest.NewRequest(http.MethodPost, "/api/shares", bytes.NewReader(body)))
		if rec.Code == http.StatusCreated {
			t.Fatalf("path %q: share link must not be created", p)
		}
	}

	body, _ := json.Marshal(map[string]string{"path": "public.txt"})
	rec := httptest.NewRecorder()
	h.Create(rec, httptest.NewRequest(http.MethodPost, "/api/shares", bytes.NewReader(body)))
	if rec.Code != http.StatusCreated {
		t.Fatalf("valid share: expected 201, got %d: %s", rec.Code, rec.Body.String())
	}
}

// Links stored before this fix (or written to the DB directly) must still
// be confined when they are served.
func TestShareDownloadRaw_ConfinesStoredPath(t *testing.T) {
	setupDownloadZipTestDB(t)
	sharedDir := shareTree(t)
	h := NewShareableLinkHandler(sharedDir)

	for _, p := range []string{"../outside.txt", ".beamdrop/jwt_secret"} {
		link, err := db.CreateShareableLink(p, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		endpoints := []struct {
			prefix  string
			handler func(http.ResponseWriter, *http.Request)
		}{
			{"/api/shares/download/", h.DownloadRaw},
			{"/api/shares/access/", h.Access},
		}
		for _, ep := range endpoints {
			rec := httptest.NewRecorder()
			ep.handler(rec, httptest.NewRequest(http.MethodGet, ep.prefix+link.Token+"?mode=download", nil))
			if rec.Code == http.StatusOK {
				t.Fatalf("stored path %q served with 200", p)
			}
			if bytes.Contains(rec.Body.Bytes(), []byte("HOSTFILE")) || bytes.Contains(rec.Body.Bytes(), []byte("TOPSECRET")) {
				t.Fatalf("stored path %q leaked file content", p)
			}
		}
	}
}

func TestShareAccess_RootShareHidesInternalState(t *testing.T) {
	setupDownloadZipTestDB(t)
	sharedDir := shareTree(t)
	h := NewShareableLinkHandler(sharedDir)

	link, err := db.CreateShareableLink(".", "", nil)
	if err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	h.Access(rec, httptest.NewRequest(http.MethodGet, "/api/shares/access/"+link.Token, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("listing: expected 200, got %d", rec.Code)
	}
	if strings.Contains(rec.Body.String(), ".beamdrop") {
		t.Fatalf("listing exposes internal directory: %s", rec.Body.String())
	}

	rec = httptest.NewRecorder()
	h.Access(rec, httptest.NewRequest(http.MethodGet, "/api/shares/access/"+link.Token+"?mode=download&file=.beamdrop/jwt_secret", nil))
	if rec.Code == http.StatusOK || bytes.Contains(rec.Body.Bytes(), []byte("TOPSECRET")) {
		t.Fatalf("?file= served internal state (status %d)", rec.Code)
	}
}

func TestShareDelete_DoesNotEchoInternalErrors(t *testing.T) {
	setupDownloadZipTestDB(t)
	h := NewShareableLinkHandler(t.TempDir())
	rec := httptest.NewRecorder()
	h.Delete(rec, httptest.NewRequest(http.MethodDelete, "/api/shares/delete?token=nope", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "Shareable link not found") {
		t.Fatalf("unexpected body %s", rec.Body.String())
	}
}
