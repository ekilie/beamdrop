//go:build unix

package storage

import (
	"os"
	"syscall"
)

// fileID returns the device and inode of fi, so a sidecar can tell a file
// replaced by an atomic rename (same size and mtime, new inode) from the one
// it describes.
func fileID(fi os.FileInfo) (dev, ino uint64, ok bool) {
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !ok {
		return 0, 0, false
	}
	// The field types differ between platforms (e.g. Dev is int32 on darwin).
	return uint64(st.Dev), uint64(st.Ino), true
}
