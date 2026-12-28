package beam

import (
	"os"
	"path/filepath"
	"testing"
)

func TestResolvePath_RejectsSiblingPrefix(t *testing.T) {
	base := t.TempDir()
	share := filepath.Join(base, "share")
	if err := os.MkdirAll(filepath.Join(base, "share-secret"), 0755); err != nil {
		t.Fatal(err)
	}
	if got, err := ResolvePath(share, "../share-secret/key.txt"); err == nil {
		t.Fatalf("expected sibling-prefix path to be rejected, got %q", got)
	}
}
