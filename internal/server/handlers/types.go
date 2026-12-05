package handlers

import (
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

// File represents a file or directory in the file system
type File struct {
	Name      string `json:"name"`
	Size      string `json:"size"`
	IsDir     bool   `json:"isDir"`
	ModTime   string `json:"modTime"`
	Path      string `json:"path"`
	IsStarred bool   `json:"isStarred"`
}

// SensitiveSystemNames are file/directory names that must never be exposed
// through the file manager UI. They contain secrets, internal state, or
// infrastructure that end users should not see or operate on.
var SensitiveSystemNames = []string{
	".beamdrop",           // config dir: contains jwt_secret, beamdrop.db, beamdrop.log
	".beamdrop_trash",     // internal trash bin
	".beamdrop_data",      // legacy internal data dir
	"beamdrop.db",         // SQLite database (in case it ends up at the root)
	"beamdrop.db-journal", // SQLite journal file
	"beamdrop.db-shm",     // SQLite shared memory file
	"beamdrop.db-wal",     // SQLite write-ahead log
}

// IsSensitiveName reports whether a top-level entry name is a sensitive
// system file/directory that should be hidden from the file manager.
func IsSensitiveName(name string) bool {
	for _, n := range SensitiveSystemNames {
		if name == n {
			return true
		}
	}
	return false
}

// IsSensitivePath reports whether the given absolute path (already
// confirmed to live inside sharedDir) points to or inside any sensitive
// system directory. It walks each path segment from the shared dir root
// and checks against SensitiveSystemNames.
func IsSensitivePath(sharedDir, absTarget string) bool {
	absShared, err := filepath.Abs(sharedDir)
	if err != nil {
		return false
	}
	absChecked, err := filepath.Abs(absTarget)
	if err != nil {
		return false
	}
	rel, err := filepath.Rel(absShared, absChecked)
	if err != nil {
		return false
	}
	// Walk each segment of the relative path.
	for _, seg := range strings.Split(filepath.ToSlash(rel), "/") {
		if seg == "" || seg == "." {
			continue
		}
		if IsSensitiveName(seg) {
			return true
		}
	}
	return false
}

// IsSensitiveRequestPath reports whether a request-supplied path
// (relative to the shared dir) points to a sensitive system file/dir.
// It checks both the cleaned form and each leading segment.
func IsSensitiveRequestPath(reqPath string) bool {
	cleaned := strings.TrimPrefix(path.Clean("/"+reqPath), "/")
	if cleaned == "" {
		return false
	}
	for _, seg := range strings.Split(filepath.ToSlash(cleaned), "/") {
		if seg == "" || seg == "." {
			continue
		}
		if IsSensitiveName(seg) {
			return true
		}
	}
	return false
}

// errPathTraversal is returned by ResolvePath when a request path would
// resolve outside the shared directory.
var errPathTraversal = errors.New("path traversal attempt")

// ResolvePath safely resolves a relative path within the shared directory.
//
// The request path is always interpreted relative to sharedDir (a leading
// "/" does not reach the filesystem root). The result is rejected when it
// would land outside sharedDir, either lexically ("..", or a sibling such as
// /srv/share-secret for /srv/share — a plain prefix check is not enough) or
// through a symlink inside the share that points elsewhere. The returned path
// is the lexical absolute path (symlinks are not substituted).
func ResolvePath(sharedDir, reqPath string) (string, error) {
	if strings.ContainsRune(reqPath, 0) {
		return "", errPathTraversal
	}

	absShared, err := filepath.Abs(sharedDir)
	if err != nil {
		return "", err
	}

	// filepath.Join cleans the result and collapses "..".
	absTarget := filepath.Join(absShared, filepath.FromSlash(reqPath))
	if !isPathWithin(absShared, absTarget) {
		return "", errPathTraversal
	}

	// Defeat symlink escapes: resolve the deepest existing ancestor of the
	// target and make sure its real location is still inside the real share.
	realShared, err := filepath.EvalSymlinks(absShared)
	if err != nil {
		// The share root does not exist (yet); nothing below it can be a
		// symlink.
		return absTarget, nil
	}
	realTarget, err := evalDeepestExisting(absTarget)
	if err != nil || !isPathWithin(realShared, realTarget) {
		return "", errPathTraversal
	}

	return absTarget, nil
}

// evalDeepestExisting resolves symlinks in the longest existing prefix of p
// and re-appends the not-yet-existing remainder.
func evalDeepestExisting(p string) (string, error) {
	var suffix []string
	cur := p
	for {
		if _, err := os.Lstat(cur); err == nil {
			real, err := filepath.EvalSymlinks(cur)
			if err != nil {
				// Dangling symlink or permission problem: refuse.
				return "", errPathTraversal
			}
			for i := len(suffix) - 1; i >= 0; i-- {
				real = filepath.Join(real, suffix[i])
			}
			return real, nil
		} else if !os.IsNotExist(err) {
			return "", err
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return p, nil
		}
		suffix = append(suffix, filepath.Base(cur))
		cur = parent
	}
}

// isPathWithin reports whether target is base itself or lives inside base.
func isPathWithin(base, target string) bool {
	rel, err := filepath.Rel(base, target)
	if err != nil {
		return false
	}
	if rel == "." {
		return true
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

// IsFile checks if the given path is a file
func IsFile(path string) bool {
	info, err := os.Stat(path)
	if err != nil {
		return false
	}
	return !info.IsDir()
}

// FormatFileSize formats file size in human-readable format
func FormatFileSize(bytes int64) string {
	const unit = 1024
	if bytes < unit {
		return fmt.Sprintf("%d B", bytes)
	}
	div, exp := int64(unit), 0
	for n := bytes / unit; n >= unit; n /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %cB", float64(bytes)/float64(div), "KMGTPE"[exp])
}

// FormatModTime formats modification time
func FormatModTime(modTime string) string {
	t, err := time.Parse(time.RFC3339, modTime)
	if err != nil {
		return modTime
	}
	return t.Format("2006-01-02 15:04:05")
}
