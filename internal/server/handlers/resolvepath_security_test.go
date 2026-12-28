package handlers

import (
	"os"
	"path/filepath"
	"testing"
)

// The share root and a sibling directory whose name has the root as a
// prefix: a plain strings.HasPrefix containment check confuses the two.
func siblingDirs(t *testing.T) (share, secret string) {
	t.Helper()
	base := t.TempDir()
	share = filepath.Join(base, "share")
	secret = filepath.Join(base, "share-secret")
	for _, d := range []string{share, secret} {
		if err := os.MkdirAll(d, 0755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(secret, "key.txt"), []byte("s3cret"), 0644); err != nil {
		t.Fatal(err)
	}
	return share, secret
}

func TestResolvePath_RejectsSiblingPrefixEscape(t *testing.T) {
	share, _ := siblingDirs(t)
	for _, p := range []string{"../share-secret/key.txt", "../share-secret", "x/../../share-secret/key.txt"} {
		if got, err := ResolvePath(share, p); err == nil {
			t.Fatalf("ResolvePath(%q) = %q, want error", p, got)
		}
	}
}

func TestResolvePath_RejectsSymlinkEscape(t *testing.T) {
	share, secret := siblingDirs(t)
	if err := os.Symlink(secret, filepath.Join(share, "link-dir")); err != nil {
		t.Skipf("symlinks unsupported: %v", err)
	}
	if err := os.Symlink(filepath.Join(secret, "key.txt"), filepath.Join(share, "link-file")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(share, "missing"), filepath.Join(share, "dangling")); err != nil {
		t.Fatal(err)
	}

	for _, p := range []string{"link-dir", "link-dir/key.txt", "link-dir/new-upload.txt", "link-file", "dangling"} {
		if got, err := ResolvePath(share, p); err == nil {
			t.Fatalf("ResolvePath(%q) = %q, want error (symlink escape)", p, got)
		}
	}
}

func TestResolvePath_AllowsInternalSymlinkAndNormalPaths(t *testing.T) {
	share, _ := siblingDirs(t)
	if err := os.MkdirAll(filepath.Join(share, "docs"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(share, "docs"), filepath.Join(share, "docs-link")); err != nil {
		t.Skipf("symlinks unsupported: %v", err)
	}

	cases := map[string]string{
		"":                     share,
		".":                    share,
		"/":                    share,
		"docs":                 filepath.Join(share, "docs"),
		"/etc/passwd":          filepath.Join(share, "etc", "passwd"), // rooted paths stay inside
		"docs/../docs/new.txt": filepath.Join(share, "docs", "new.txt"),
		"docs-link/new.txt":    filepath.Join(share, "docs-link", "new.txt"),
	}
	for in, want := range cases {
		got, err := ResolvePath(share, in)
		if err != nil {
			t.Fatalf("ResolvePath(%q) unexpected error: %v", in, err)
		}
		if got != want {
			t.Fatalf("ResolvePath(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestResolvePath_RejectsNUL(t *testing.T) {
	if _, err := ResolvePath(t.TempDir(), "a\x00b"); err == nil {
		t.Fatal("expected error for NUL byte")
	}
}
