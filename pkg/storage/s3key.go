package storage

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unicode/utf8"
)

// MaxS3KeyLength is the maximum length of an S3 object key in bytes.
const MaxS3KeyLength = 1024

// maxSegmentLength is the longest file name most filesystems accept (bytes).
const maxSegmentLength = 255

// internalNamePrefix marks names reserved for Beamdrop internals (temp files of
// AtomicWriter, .beamdrop state dirs, trash, ...). Keys with a segment starting
// with it are rejected because such files are hidden or cleaned up.
const internalNamePrefix = ".beamdrop"

var (
	// ErrKeyTooLong is returned for keys longer than 1024 bytes (S3 KeyTooLongError).
	// errors.Is(ErrKeyTooLong, ErrInvalidKey) is true.
	ErrKeyTooLong = fmt.Errorf("%w: key exceeds %d bytes", ErrInvalidKey, MaxS3KeyLength)
	// ErrKeyConflict is returned when a key needs a path that is already used
	// in the other role (file vs directory), e.g. writing "a/b" while object
	// "a" exists, or writing "a" while "a/..." objects exist.
	ErrKeyConflict = errors.New("object key conflicts with an existing object (file/directory collision)")
	// ErrMarkerHasContent is returned when a key ending in "/" (folder marker)
	// is written with a non-empty body. Such keys are stored as directories.
	ErrMarkerHasContent = errors.New("keys ending in '/' can only hold empty objects")
	// ErrPathEscape is returned when a key resolves outside its bucket directory
	// (for example through a symlinked parent directory).
	ErrPathEscape = errors.New("object path escapes the bucket directory")
)

func invalidKey(reason string) error {
	return fmt.Errorf("%w: %s", ErrInvalidKey, reason)
}

// ValidateS3Key checks that an S3 object key can be mapped safely to the
// filesystem. S3 keys are arbitrary UTF-8 (max 1024 bytes); this rejects only:
//   - the empty key and invalid UTF-8
//   - a leading "/" and empty segments ("a//b")
//   - segments equal to "." or ".."   ("a..b" and "..a" are fine)
//   - NUL bytes (and backslash plus <>:"|?* and control chars on Windows)
//   - segments longer than 255 bytes (filesystem name limit)
//   - segments starting with ".beamdrop" (reserved for internal files)
//
// A trailing "/" is allowed and denotes a folder marker object.
func ValidateS3Key(key string) error {
	if key == "" {
		return invalidKey("empty key")
	}
	if len(key) > MaxS3KeyLength {
		return ErrKeyTooLong
	}
	if !utf8.ValidString(key) {
		return invalidKey("key is not valid UTF-8")
	}
	if strings.IndexByte(key, 0) >= 0 {
		return invalidKey("key contains NUL byte")
	}
	if key[0] == '/' {
		return invalidKey("key starts with '/'")
	}
	body := strings.TrimSuffix(key, "/")
	for _, seg := range strings.Split(body, "/") {
		switch {
		case seg == "":
			return invalidKey("key contains an empty path segment")
		case seg == "." || seg == "..":
			return invalidKey("key contains a '.' or '..' path segment")
		case len(seg) > maxSegmentLength:
			return invalidKey("key path segment exceeds 255 bytes")
		case strings.HasPrefix(seg, internalNamePrefix):
			return invalidKey("key path segment uses the reserved .beamdrop prefix")
		}
		if runtime.GOOS == "windows" {
			if strings.ContainsAny(seg, "\\<>:\"|?*") {
				return invalidKey("key contains characters not allowed on Windows")
			}
			for _, r := range seg {
				if r < 0x20 {
					return invalidKey("key contains control characters")
				}
			}
			if strings.HasSuffix(seg, ".") || strings.HasSuffix(seg, " ") {
				return invalidKey("key segment ends with '.' or ' ' (not allowed on Windows)")
			}
		}
	}
	return nil
}

// isDirMarkerKey reports whether key is a folder marker ("photos/").
func isDirMarkerKey(key string) bool {
	return strings.HasSuffix(key, "/")
}

// s3ObjectPath maps a validated key to its path inside bucketDir. Folder
// marker keys map to the directory itself. The result is checked to stay
// lexically inside bucketDir.
func s3ObjectPath(bucketDir, key string) (string, error) {
	if err := ValidateS3Key(key); err != nil {
		return "", err
	}
	p := filepath.Join(bucketDir, filepath.FromSlash(strings.TrimSuffix(key, "/")))
	rel, err := filepath.Rel(bucketDir, p)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", ErrPathEscape
	}
	return p, nil
}

// checkConfined verifies that the deepest existing ancestor of path, after
// resolving symlinks, is still inside bucketDir. It protects against
// symlinked directories inside a bucket pointing elsewhere.
func checkConfined(bucketDir, path string) error {
	root, err := filepath.EvalSymlinks(bucketDir)
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	for {
		resolved, err := filepath.EvalSymlinks(dir)
		if err == nil {
			rel, rerr := filepath.Rel(root, resolved)
			if rerr != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
				return ErrPathEscape
			}
			return nil
		}
		if !errors.Is(err, os.ErrNotExist) && !isNotDir(err) {
			return err
		}
		parent := filepath.Dir(dir)
		if parent == dir || len(parent) < len(bucketDir) {
			return nil
		}
		dir = parent
	}
}

// hasFileAncestor reports whether some ancestor of path below bucketDir is a
// non-directory, meaning path cannot be created (file/dir key conflict).
func hasFileAncestor(bucketDir, path string) bool {
	dir := filepath.Dir(path)
	for len(dir) > len(bucketDir) {
		if fi, err := os.Lstat(dir); err == nil {
			return !fi.IsDir()
		}
		dir = filepath.Dir(dir)
	}
	return false
}
