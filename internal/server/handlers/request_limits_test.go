package handlers

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ekilie/beamdrop/pkg/auth"
)

func TestWrite_RejectsOversizedBody(t *testing.T) {
	setupDownloadZipTestDB(t)
	sharedDir := t.TempDir()
	h := NewFileOperationsHandler(sharedDir)

	big := `{"filePath":"big.txt","content":"` + strings.Repeat("a", maxWriteBodyBytes+1) + `"}`
	rec := httptest.NewRecorder()
	h.Write(rec, httptest.NewRequest(http.MethodPost, "/write", strings.NewReader(big)))
	if rec.Code == http.StatusOK {
		t.Fatal("oversized /write body must be rejected")
	}
	if _, err := os.Stat(filepath.Join(sharedDir, "big.txt")); err == nil {
		t.Fatal("oversized body must not be written")
	}
}

func TestFileOps_RejectOversizedJSON(t *testing.T) {
	setupDownloadZipTestDB(t)
	h := NewFileOperationsHandler(t.TempDir())
	big := `{"dirPath":"` + strings.Repeat("a", maxJSONBodyBytes+1) + `"}`
	rec := httptest.NewRecorder()
	h.Mkdir(rec, httptest.NewRequest(http.MethodPost, "/mkdir", strings.NewReader(big)))
	if rec.Code == http.StatusOK {
		t.Fatal("oversized JSON body must be rejected")
	}
}

func TestLogin_RejectsOversizedBody(t *testing.T) {
	setupDownloadZipTestDB(t)
	h := NewAuthHandler(auth.NewPasswordService("pw"))
	big := `{"password":"` + strings.Repeat("a", maxJSONBodyBytes+1) + `"}`
	rec := httptest.NewRecorder()
	h.Login(rec, httptest.NewRequest(http.MethodPost, "/auth/login", strings.NewReader(big)))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for oversized login body, got %d", rec.Code)
	}
}
