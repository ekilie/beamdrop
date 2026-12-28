//go:build !unix

package storage

import "os"

// fileID is unavailable on this platform: sidecars are validated by size and
// mtime only.
func fileID(os.FileInfo) (dev, ino uint64, ok bool) { return 0, 0, false }
