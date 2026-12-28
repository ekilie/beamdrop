package handlers

import (
	"archive/zip"
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

// shareWithSecrets creates a share root containing the internal .beamdrop
// directory (JWT secret, database) next to normal user files.
func shareWithSecrets(t *testing.T) string {
	t.Helper()
	sharedDir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(sharedDir, ".beamdrop"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sharedDir, ".beamdrop", "jwt_secret"), []byte("TOPSECRET"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sharedDir, "beamdrop.db"), []byte("DB"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sharedDir, "notes.txt"), []byte("hello"), 0644); err != nil {
		t.Fatal(err)
	}
	return sharedDir
}

func TestListFiles_RefusesSensitiveFileAndDirectory(t *testing.T) {
	setupDownloadZipTestDB(t)
	sharedDir := shareWithSecrets(t)
	h := NewFileHandler(sharedDir, 0)

	for _, p := range []string{".beamdrop/jwt_secret", ".beamdrop", "/.beamdrop/jwt_secret", "beamdrop.db", "x/../.beamdrop/jwt_secret"} {
		rec := httptest.NewRecorder()
		h.ListFiles(rec, httptest.NewRequest(http.MethodGet, "/files?path="+p, nil))
		if rec.Code != http.StatusForbidden {
			t.Fatalf("path %q: expected 403, got %d", p, rec.Code)
		}
		if bytes.Contains(rec.Body.Bytes(), []byte("TOPSECRET")) {
			t.Fatalf("path %q leaked the JWT secret", p)
		}
	}
}

func zipNames(t *testing.T, body []byte) map[string]bool {
	t.Helper()
	zr, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		t.Fatalf("invalid zip: %v", err)
	}
	names := map[string]bool{}
	for _, f := range zr.File {
		names[f.Name] = true
	}
	return names
}

func TestDownload_RootZIPExcludesInternalStateAndSymlinks(t *testing.T) {
	setupDownloadZipTestDB(t)
	sharedDir := shareWithSecrets(t)

	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "host-secret"), []byte("HOSTSECRET"), 0644); err != nil {
		t.Fatal(err)
	}
	symlinks := true
	if err := os.Symlink(filepath.Join(outside, "host-secret"), filepath.Join(sharedDir, "evil-file")); err != nil {
		symlinks = false
	}
	if symlinks {
		if err := os.Symlink(outside, filepath.Join(sharedDir, "evil-dir")); err != nil {
			t.Fatal(err)
		}
	}

	h := NewFileHandler(sharedDir, 0)
	for _, p := range []string{"", ".", "/"} {
		rec := httptest.NewRecorder()
		h.Download(rec, httptest.NewRequest(http.MethodGet, "/download?file="+p, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("file=%q: expected 200, got %d", p, rec.Code)
		}
		body := rec.Body.Bytes()
		names := zipNames(t, body)
		if !names["notes.txt"] {
			t.Fatalf("file=%q: expected notes.txt in zip, got %v", p, names)
		}
		for n := range names {
			if n == ".beamdrop/" || n == ".beamdrop/jwt_secret" || n == "beamdrop.db" || n == "evil-file" || n == "evil-dir/" || n == "evil-dir/host-secret" {
				t.Fatalf("file=%q: zip must not contain %q", p, n)
			}
		}
		if bytes.Contains(body, []byte("TOPSECRET")) || bytes.Contains(body, []byte("HOSTSECRET")) {
			t.Fatalf("file=%q: zip leaked secret content", p)
		}
	}
}
