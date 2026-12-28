package s3

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"github.com/ekilie/beamdrop/config"
	"github.com/ekilie/beamdrop/pkg/crypto"
	"github.com/ekilie/beamdrop/pkg/db"
)

// TestMain initialises a temporary database: webhook emission and API key
// lookups need it.
func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "beamdrop-s3-gw-test-*")
	if err != nil {
		panic(err)
	}
	config.SetDBPath(filepath.Join(dir, "beamdrop.db"))
	crypto.SetEncryptionKey(bytes.Repeat([]byte("k"), 32))
	db.Init()
	db.AutoMigrate()
	code := m.Run()
	_ = db.Close()
	os.RemoveAll(dir)
	os.Exit(code)
}
