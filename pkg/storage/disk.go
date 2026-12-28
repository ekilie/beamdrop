package storage

import (
	"errors"
	"fmt"
	"io/fs"
	"path/filepath"
	"sync"
	"time"

	"github.com/ekilie/beamdrop/pkg/system"
)

// DirUsage represents storage usage for a directory.
type DirUsage struct {
	UsedBytes    uint64    `json:"usedBytes"`
	TotalBytes   uint64    `json:"totalBytes,omitempty"`
	FreeBytes    uint64    `json:"freeBytes,omitempty"`
	UsagePercent float64   `json:"usagePercent"`
	LastUpdated  time.Time `json:"lastUpdated"`
}

// Cached usage (per directory) to avoid frequent disk walks.
var (
	usageCache     = map[string]DirUsage{}
	usageCacheLock sync.RWMutex
	usageCacheTTL  = 15 * time.Second
)

// GetDirStorageUsage returns cached or freshly computed usage for dir. The
// used figure is what -max-storage is enforced against: user files plus
// in-progress S3 multipart part data (see calculateDirSize).
func GetDirStorageUsage(dir string) (DirUsage, error) {
	usageCacheLock.RLock()
	if cached, ok := usageCache[dir]; ok && time.Since(cached.LastUpdated) < usageCacheTTL && cached.UsedBytes > 0 {
		usageCacheLock.RUnlock()
		return cached, nil
	}
	usageCacheLock.RUnlock()

	var usage DirUsage
	usage.TotalBytes, usage.FreeBytes = getFilesystemStats(dir)

	used, err := calculateDirSize(dir)
	if err != nil {
		return DirUsage{}, fmt.Errorf("failed to calculate directory size: %w", err)
	}

	usage.UsedBytes = used
	usage.setPercent()
	usage.LastUpdated = time.Now()

	usageCacheLock.Lock()
	usageCache[dir] = usage
	usageCacheLock.Unlock()

	return usage, nil
}

func (u *DirUsage) setPercent() {
	if u.TotalBytes > 0 {
		u.UsagePercent = float64(u.UsedBytes) / float64(u.TotalBytes) * 100
	}
}

// AddDirUsage adds n bytes to the cached usage of dir (if cached) so that
// writes made within the cache TTL are not invisible to quota checks. The
// next refresh replaces the estimate with a real walk.
func AddDirUsage(dir string, n int64) {
	if n <= 0 {
		return
	}
	usageCacheLock.Lock()
	defer usageCacheLock.Unlock()
	if u, ok := usageCache[dir]; ok {
		u.UsedBytes += uint64(n)
		u.setPercent()
		usageCache[dir] = u
	}
}

// s3UploadsDir is where S3 multipart part data lives (see S3Store).
func s3UploadsDir(root string) string {
	return filepath.Join(root, ".beamdrop", "s3", "uploads")
}

// calculateDirSize walks root, summing file sizes. Internal state
// (.beamdrop, .beamdrop_data, .beamdrop_trash) is skipped, except S3
// multipart part data under .beamdrop/s3/uploads: it is user data on its way
// to becoming an object, so it counts towards usage and -max-storage.
func calculateDirSize(root string) (uint64, error) {
	size, err := walkSize(root, true)
	if err != nil {
		return 0, err
	}
	uploads, err := walkSize(s3UploadsDir(root), false)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return 0, err
	}
	return size + uploads, nil
}

// walkSize sums the sizes of the regular files below root. Entries that
// vanish during the walk (concurrent deletes) are ignored.
func walkSize(root string, skipInternal bool) (uint64, error) {
	var size uint64
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			if path != root && errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}

		if d.IsDir() {
			name := d.Name()
			if skipInternal && (name == ".beamdrop" || name == ".beamdrop_data" || name == ".beamdrop_trash") {
				return filepath.SkipDir
			}
			return nil
		}

		if info, err := d.Info(); err == nil && !info.IsDir() {
			size += uint64(info.Size())
		}
		return nil
	})

	return size, err
}

// getFilesystemStats returns total and free bytes via statfs syscall.
func getFilesystemStats(path string) (total, free uint64) {
	stat := system.GetDiskUsage(path)
	return stat.Total, stat.Free
}

// ValidateMaxStorage checks that maxBytes does not exceed the filesystem's total capacity.
func ValidateMaxStorage(dir string, maxBytes int64) error {
	if maxBytes <= 0 {
		return nil
	}
	total, _ := getFilesystemStats(dir)
	if total == 0 {
		return fmt.Errorf("unable to determine filesystem size for %q", dir)
	}
	if uint64(maxBytes) > total {
		return fmt.Errorf(
			"max-storage (%d bytes) exceeds filesystem capacity (%d bytes) on %q",
			maxBytes, total, dir,
		)
	}
	return nil
}
