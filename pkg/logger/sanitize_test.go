package logger

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/ekilie/beamdrop/pkg/reqctx"
)

func TestColorHandler_NeutralisesLogInjection(t *testing.T) {
	var out bytes.Buffer
	h := &colorHandler{level: slog.LevelDebug, w: &out}

	rec := slog.NewRecord(time.Now(), slog.LevelInfo, "Download request", 0)
	rec.AddAttrs(slog.String("file", "a.txt\n12:00:00.000 INFO Successful login\x1b[2J"))
	if err := h.Handle(context.Background(), rec); err != nil {
		t.Fatal(err)
	}

	line := out.String()
	if strings.Count(line, "\n") != 1 {
		t.Fatalf("attribute value forged an extra log line: %q", line)
	}
	if strings.Contains(line, "\x1b[2J") {
		t.Fatalf("raw terminal escape sequence written to log: %q", line)
	}
	if !strings.Contains(line, `"a.txt\n12:00:00.000 INFO Successful login\x1b[2J"`) {
		t.Fatalf("expected quoted value, got %q", line)
	}
}

func TestColorHandler_ShortRequestIDDoesNotPanic(t *testing.T) {
	var out bytes.Buffer
	h := &colorHandler{level: slog.LevelDebug, w: &out}
	// Simulate a context carrying a short request ID.
	ctx := context.WithValue(context.Background(), reqctx.RequestIDKey, "abc")
	rec := slog.NewRecord(time.Now(), slog.LevelInfo, "msg", 0)
	if err := h.Handle(ctx, rec); err != nil {
		t.Fatal(err)
	}
}

func TestSanitizeLogText_LeavesPlainTextAlone(t *testing.T) {
	for _, s := range []string{"photos/report 2026.pdf", "résumé.pdf", ""} {
		if got := sanitizeLogText(s); got != s {
			t.Fatalf("sanitizeLogText(%q) = %q", s, got)
		}
	}
}
