package handlers

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestHealthChecks_DoNotLeakPaths(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "secret-mount-point")
	st := checkStorage(missing)
	if st.Status == "ok" {
		t.Fatal("expected storage check to fail for missing dir")
	}
	if strings.Contains(st.Message, "secret-mount-point") || strings.Contains(st.Message, string(filepath.Separator)) {
		t.Fatalf("health message leaks path: %q", st.Message)
	}
}
