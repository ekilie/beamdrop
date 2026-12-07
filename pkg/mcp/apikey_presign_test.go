package mcp

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/ekilie/beamdrop/config"
	"github.com/ekilie/beamdrop/pkg/crypto"
	"github.com/ekilie/beamdrop/pkg/db"
)

// setupMCPDB points the shared database at a temp file once per test binary
// (db.Init only runs once) and makes sure the tables exist.
func setupMCPDB(t *testing.T) {
	t.Helper()
	crypto.SetEncryptionKey(make([]byte, 32)) // API key secrets are encrypted at rest
	if db.GetDB() == nil {
		dir, err := os.MkdirTemp("", "mcp-db-")
		if err != nil {
			t.Fatal(err)
		}
		config.InitDataDir(dir)
		config.DBPath = filepath.Join(dir, ".beamdrop", "test.db")
		db.Init()
		db.AutoMigrate()
	}
}

func resultText(t *testing.T, r *CallToolResult) string {
	t.Helper()
	if r == nil || len(r.Content) == 0 {
		t.Fatal("empty result")
	}
	return r.Content[0].Text
}

// #167: the schema's array form and the string form must store the same
// canonical permissions as POST /api/v1/keys, never JSON or an empty value.
func TestToolCreateAPIKey_StoresCanonicalPermissions(t *testing.T) {
	setupMCPDB(t)
	s := NewServer(t.TempDir())

	cases := []struct {
		perms any
		want  string
	}{
		{[]any{"read"}, "read"},
		{[]any{"write"}, "write"},
		{[]any{"read", "write"}, "read,write"},
		{"read", "read"},
		{"read,write", "read,write"},
		{nil, "read,write"},
	}
	for _, c := range cases {
		args := map[string]any{"name": "t"}
		if c.perms != nil {
			args["permissions"] = c.perms
		}
		r, err := s.toolCreateAPIKey(args)
		if err != nil || r.IsError {
			t.Fatalf("perms %v: unexpected error: %v %v", c.perms, err, r)
		}
		var out map[string]any
		if err := json.Unmarshal([]byte(resultText(t, r)), &out); err != nil {
			t.Fatalf("perms %v: bad JSON: %v", c.perms, err)
		}
		if out["permissions"] != c.want {
			t.Errorf("perms %v: stored %q, want %q", c.perms, out["permissions"], c.want)
		}
	}
}

func TestToolCreateAPIKey_RejectsUnknownPermission(t *testing.T) {
	setupMCPDB(t)
	s := NewServer(t.TempDir())
	r, err := s.toolCreateAPIKey(map[string]any{"permissions": []any{"admin"}})
	if err != nil {
		t.Fatal(err)
	}
	if !r.IsError {
		t.Fatalf("expected an error result, got %q", resultText(t, r))
	}
}

// #168: delete_api_key accepts the access_key_id name the other tools return.
func TestToolDeleteAPIKey_AcceptsBothNames(t *testing.T) {
	setupMCPDB(t)
	s := NewServer(t.TempDir())
	for _, name := range []string{"access_key_id", "accessKeyId"} {
		key, _, err := db.CreateAPIKey("del", "read", "", nil)
		if err != nil {
			t.Fatal(err)
		}
		r, err := s.toolDeleteAPIKey(map[string]any{name: key.AccessKeyID})
		if err != nil || r.IsError {
			t.Fatalf("%s: delete failed: %v %v", name, err, r)
		}
	}
}

// #168: presigned links are only created for things that exist.
func TestToolCreatePresignedURL_RequiresExistingTarget(t *testing.T) {
	setupMCPDB(t)
	s := NewServer(t.TempDir())

	if r, _ := s.toolCreatePresignedURL(map[string]any{"bucket": "no-such-bucket", "key": "a.txt"}); !r.IsError {
		t.Fatal("GET link for a missing bucket should fail")
	}
	if r, _ := s.toolCreateBucket(map[string]any{"name": "presign-bucket"}); r.IsError {
		t.Fatalf("create bucket: %s", resultText(t, r))
	}
	if r, _ := s.toolCreatePresignedURL(map[string]any{"bucket": "presign-bucket", "key": "missing.txt"}); !r.IsError {
		t.Fatal("GET link for a missing object should fail")
	}
	if r, _ := s.toolCreatePresignedURL(map[string]any{"bucket": "presign-bucket", "key": "new.txt", "method": "PUT"}); r.IsError {
		t.Fatalf("PUT link into an existing bucket should work: %s", resultText(t, r))
	}
	if r, _ := s.toolPutObject(map[string]any{"bucket": "presign-bucket", "key": "here.txt", "content": "x"}); r.IsError {
		t.Fatalf("put object: %s", resultText(t, r))
	}
	if r, _ := s.toolCreatePresignedURL(map[string]any{"bucket": "presign-bucket", "key": "here.txt"}); r.IsError {
		t.Fatalf("GET link for an existing object should work: %s", resultText(t, r))
	}
}
