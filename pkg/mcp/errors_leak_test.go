package mcp

import (
	"errors"
	"strings"
	"testing"
)

func TestStorageError_DoesNotLeakInternalDetails(t *testing.T) {
	err := errors.New("open /srv/share/buckets/photos/x: permission denied")
	r := storageError(err)
	if !r.IsError {
		t.Fatal("expected error result")
	}
	if text := r.Content[0].Text; strings.Contains(text, "/srv/share") {
		t.Fatalf("tool error leaks a server path: %q", text)
	}
}
