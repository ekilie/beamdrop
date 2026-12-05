package reqctx

import (
	"context"
	"strings"
	"testing"
)

func TestWithExistingRequestID_RejectsUnsafeValues(t *testing.T) {
	bad := []string{
		"abc\ndef",
		"\x1b[31mred",
		"has space",
		strings.Repeat("a", maxRequestIDLen+1),
		"<script>",
	}
	for _, id := range bad {
		got := GetRequestID(WithExistingRequestID(context.Background(), id))
		if got == id || got == "" {
			t.Fatalf("unsafe request ID %q was accepted (got %q)", id, got)
		}
	}
	for _, id := range []string{"existing-id", "req-123", "0d2f6c1e-1b1a-4c55-9a4b-7f7b2d0a8c11", "trace:abc.def_1"} {
		if got := GetRequestID(WithExistingRequestID(context.Background(), id)); got != id {
			t.Fatalf("safe request ID %q replaced by %q", id, got)
		}
	}
}
