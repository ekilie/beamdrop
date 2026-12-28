package storage

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
)

func TestValidateS3Key(t *testing.T) {
	valid := []string{
		"a", "a/b", "a/b/", "dir/", "a..b", "..a", "a..", "a/..b/c", "with space", "plus+sign",
		"100%", "%2F", "ünïcödé/ключ/日本語.txt", "a.b", "a-b", ".hidden", "a/.b", "...", "a/.../b",
		strings.Repeat("x", 255), strings.Repeat("a/", 512), // 1024 bytes
	}
	for _, k := range valid {
		if err := ValidateS3Key(k); err != nil {
			t.Errorf("ValidateS3Key(%q) = %v, want nil", k, err)
		}
	}
	invalid := []string{
		"", "/a", "/", "a//b", "a//", "a/./b", "a/../b", "..", ".", "a/..", "./a", "../a", "a/.",
		"a\x00b", "\xff\xfe", strings.Repeat("x", 256), ".beamdrop_tmp_123", "x/.beamdrop/y", ".beamdrop",
	}
	for _, k := range invalid {
		err := ValidateS3Key(k)
		if err == nil || !errors.Is(err, ErrInvalidKey) {
			t.Errorf("ValidateS3Key(%q) = %v, want ErrInvalidKey", k, err)
		}
	}
	long := strings.Repeat("a", 1025)
	if err := ValidateS3Key(long); !errors.Is(err, ErrKeyTooLong) || !errors.Is(err, ErrInvalidKey) {
		t.Errorf("long key: %v", err)
	}
}

func TestS3ObjectPath(t *testing.T) {
	base := filepath.Join(t.TempDir(), "bucket")
	cases := map[string]string{
		"a":        filepath.Join(base, "a"),
		"a/b/c":    filepath.Join(base, "a", "b", "c"),
		"dir/":     filepath.Join(base, "dir"),
		"a..b/..c": filepath.Join(base, "a..b", "..c"),
	}
	for k, want := range cases {
		got, err := s3ObjectPath(base, k)
		if err != nil || got != want {
			t.Errorf("s3ObjectPath(%q) = %q, %v; want %q", k, got, err, want)
		}
	}
	if _, err := s3ObjectPath(base, "a/../../etc"); err == nil {
		t.Error("expected traversal to be rejected")
	}
}
