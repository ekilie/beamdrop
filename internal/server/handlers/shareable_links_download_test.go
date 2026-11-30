package handlers

import (
	"archive/zip"
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/ekilie/beamdrop/pkg/db"
)

func createSharedFolder(t *testing.T, sharedDir string) {
	t.Helper()

	folder := filepath.Join(sharedDir, "folder")
	if err := os.MkdirAll(filepath.Join(folder, "nested"), 0755); err != nil {
		t.Fatalf("failed to create nested dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(folder, "a.txt"), []byte("hello"), 0644); err != nil {
		t.Fatalf("failed to create file: %v", err)
	}
	if err := os.WriteFile(filepath.Join(folder, "nested", "b.txt"), []byte("world"), 0644); err != nil {
		t.Fatalf("failed to create nested file: %v", err)
	}
}

func assertZipEntries(t *testing.T, body []byte) {
	t.Helper()

	reader, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	if err != nil {
		t.Fatalf("expected valid zip body, got error: %v", err)
	}

	entries := map[string]bool{}
	for _, file := range reader.File {
		entries[file.Name] = true
	}

	if !entries["a.txt"] {
		t.Fatalf("expected zip to contain a.txt, got entries: %v", entries)
	}
	if !entries["nested/b.txt"] {
		t.Fatalf("expected zip to contain nested/b.txt, got entries: %v", entries)
	}
}

func TestShareableLink_DownloadRaw_DirectoryStreamsZIP(t *testing.T) {
	setupDownloadZipTestDB(t)

	sharedDir := t.TempDir()
	createSharedFolder(t, sharedDir)

	link, err := db.CreateShareableLink("folder", "", nil)
	if err != nil {
		t.Fatalf("failed to create shareable link: %v", err)
	}

	handler := NewShareableLinkHandler(sharedDir)
	req := httptest.NewRequest(http.MethodGet, "/api/shares/download/"+link.Token, nil)
	rec := httptest.NewRecorder()

	handler.DownloadRaw(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "application/zip" {
		t.Fatalf("expected application/zip content type, got %q", got)
	}
	if got := rec.Header().Get("Content-Disposition"); got != `attachment; filename="folder.zip"` {
		t.Fatalf("unexpected content disposition: %q", got)
	}

	assertZipEntries(t, rec.Body.Bytes())
}

func TestShareableLink_Access_DirectoryDownloadStreamsZIP(t *testing.T) {
	setupDownloadZipTestDB(t)

	sharedDir := t.TempDir()
	createSharedFolder(t, sharedDir)

	link, err := db.CreateShareableLink("folder", "", nil)
	if err != nil {
		t.Fatalf("failed to create shareable link: %v", err)
	}

	handler := NewShareableLinkHandler(sharedDir)
	req := httptest.NewRequest(http.MethodGet, "/api/shares/access/"+link.Token+"?mode=download", nil)
	rec := httptest.NewRecorder()

	handler.Access(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "application/zip" {
		t.Fatalf("expected application/zip content type, got %q", got)
	}
	if got := rec.Header().Get("Content-Disposition"); got != `attachment; filename="folder.zip"` {
		t.Fatalf("unexpected content disposition: %q", got)
	}

	assertZipEntries(t, rec.Body.Bytes())
}

func TestShareableLink_Access_DownloadsFileInsideSharedDirectory(t *testing.T) {
	setupDownloadZipTestDB(t)

	sharedDir := t.TempDir()
	createSharedFolder(t, sharedDir)

	link, err := db.CreateShareableLink("folder", "", nil)
	if err != nil {
		t.Fatalf("failed to create shareable link: %v", err)
	}

	handler := NewShareableLinkHandler(sharedDir)
	req := httptest.NewRequest(http.MethodGet, "/api/shares/access/"+link.Token+"?mode=download&file=folder%2Fa.txt", nil)
	rec := httptest.NewRecorder()

	handler.Access(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if got := rec.Body.String(); got != "hello" {
		t.Fatalf("expected file contents %q, got %q", "hello", got)
	}
}

func TestShareableLink_Access_RejectsFilesOutsideSharedDirectory(t *testing.T) {
	setupDownloadZipTestDB(t)

	sharedDir := t.TempDir()
	createSharedFolder(t, sharedDir)
	if err := os.MkdirAll(filepath.Join(sharedDir, "other"), 0755); err != nil {
		t.Fatalf("failed to create other dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(sharedDir, "other", "secret.txt"), []byte("secret"), 0644); err != nil {
		t.Fatalf("failed to create secret file: %v", err)
	}

	link, err := db.CreateShareableLink("folder", "", nil)
	if err != nil {
		t.Fatalf("failed to create shareable link: %v", err)
	}

	handler := NewShareableLinkHandler(sharedDir)
	req := httptest.NewRequest(http.MethodGet, "/api/shares/access/"+link.Token+"?mode=download&file=other%2Fsecret.txt", nil)
	rec := httptest.NewRecorder()

	handler.Access(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected status 400, got %d: %s", rec.Code, rec.Body.String())
	}
}
