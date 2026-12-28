package storage

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// DefaultMaxKeys is the S3 default and maximum page size.
const DefaultMaxKeys = 1000

// ListParams selects a page of a bucket listing.
//
//   - Prefix: only keys starting with Prefix.
//   - Delimiter: any non-empty string; keys whose remainder after Prefix
//     contains it are rolled up into CommonPrefixes (Prefix + remainder up to
//     and including the first Delimiter).
//   - StartAfter: only keys (and common prefixes) strictly greater than it.
//     Pass NextStartAfter of the previous page to continue (V1 marker, V2
//     start-after and decoded continuation token all map here). A common
//     prefix equal to StartAfter is not repeated and its keys are skipped.
//   - MaxKeys: <= 0 => 1000 (the zero value lists a full page), capped at
//     1000. Objects and common prefixes both count. S3's max-keys=0 (empty,
//     non-truncated result) must be answered by the caller without List.
type ListParams struct {
	Prefix, Delimiter, StartAfter string
	MaxKeys                       int
}

// ListPage is one page of results, each list in S3 (UTF-8 byte) order.
type ListPage struct {
	Objects        []S3Object
	CommonPrefixes []string
	IsTruncated    bool
	NextStartAfter string // last key or common prefix emitted
}

// listEntry is a directory child with its S3 sort key.
type listEntry struct {
	name  string
	sort  string // name for files, name+"/" for directories
	isDir bool
}

type lister struct {
	s         *S3Store
	bucket    string
	p         ListParams
	max       int
	page      *ListPage
	count     int
	lastCP    string
	done      bool
	err       error
	bucketDir string
}

// List returns one page of the bucket listing with S3 semantics. Keys are
// produced in byte order by a sorted depth-first walk (children ordered by
// name, directories as name+"/"), so "a-b" < "a/b" < "a.b" exactly as S3 sorts
// them. Directories that cannot contain matching keys (prefix / start-after)
// are not entered, and directories entirely rolled up into a common prefix are
// only probed for one object.
func (s *S3Store) List(bucket string, p ListParams) (*ListPage, error) {
	bucketDir, err := s.bucketDir(bucket)
	if err != nil {
		return nil, err
	}
	max := p.MaxKeys
	if max <= 0 || max > DefaultMaxKeys {
		max = DefaultMaxKeys
	}
	page := &ListPage{Objects: []S3Object{}, CommonPrefixes: []string{}}
	l := &lister{s: s, bucket: bucket, p: p, max: max, page: page, bucketDir: bucketDir}
	l.walk(bucketDir, "")
	if l.err != nil {
		return nil, l.err
	}
	return page, nil
}

// listReadDir reads a directory for List; replaceable in tests to observe pruning.
var listReadDir = readSortedEntries

func readSortedEntries(dir string) ([]listEntry, error) {
	des, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	out := make([]listEntry, 0, len(des))
	for _, de := range des {
		name := de.Name()
		if strings.HasPrefix(name, internalNamePrefix) {
			continue // AtomicWriter temp files, .beamdrop state, trash
		}
		t := de.Type()
		switch {
		case t.IsDir():
			out = append(out, listEntry{name: name, sort: name + "/", isDir: true})
		case t.IsRegular():
			out = append(out, listEntry{name: name, sort: name})
		}
		// symlinks, sockets, devices are not objects
	}
	sort.Slice(out, func(i, j int) bool { return out[i].sort < out[j].sort })
	return out, nil
}

func (l *lister) emit(obj *S3Object, cp string) {
	if l.count >= l.max {
		l.page.IsTruncated = true
		l.done = true
		return
	}
	l.count++
	if obj != nil {
		l.page.Objects = append(l.page.Objects, *obj)
		l.page.NextStartAfter = obj.Key
	} else {
		l.page.CommonPrefixes = append(l.page.CommonPrefixes, cp)
		l.page.NextStartAfter = cp
		l.lastCP = cp
	}
}

// commonPrefix returns the common prefix for key, or "" if none.
func (l *lister) commonPrefix(key string) string {
	if l.p.Delimiter == "" {
		return ""
	}
	rest := key[len(l.p.Prefix):]
	if i := strings.Index(rest, l.p.Delimiter); i >= 0 {
		return l.p.Prefix + rest[:i+len(l.p.Delimiter)]
	}
	return ""
}

// visit handles a candidate key (file or folder marker).
func (l *lister) visit(key, path string, isMarker bool) {
	if !strings.HasPrefix(key, l.p.Prefix) || key <= l.p.StartAfter {
		return
	}
	if cp := l.commonPrefix(key); cp != "" {
		if cp == l.lastCP || cp == l.p.StartAfter {
			return
		}
		// Only roll up keys that are real objects.
		if !l.isObject(key, path, isMarker) {
			return
		}
		l.emit(nil, cp)
		return
	}
	obj, ok := l.object(key, path)
	if ok {
		l.emit(obj, "")
	}
}

// isObject reports cheaply whether key at path is an object (files always
// are; directories only with a marker sidecar).
func (l *lister) isObject(key, path string, isMarker bool) bool {
	if !isMarker {
		return true
	}
	return l.s.isMarker(l.bucket, key)
}

func (l *lister) object(key, path string) (*S3Object, bool) {
	fi, err := os.Lstat(path)
	if err != nil {
		return nil, false
	}
	// Fast path: valid sidecar, no lock needed.
	if sc, err := readSidecar(l.s.metaPath(l.bucket, key)); err == nil && sc.validFor(key, fi) {
		return sc.object(), true
	}
	if fi.IsDir() {
		return nil, false
	}
	// Fallback computes and caches metadata; do it under the read lock so a
	// concurrent Put's sidecar is never overwritten with stale values.
	unlock, err := l.s.locks.RLock(l.bucket, key)
	if err != nil {
		l.err = err
		l.done = true
		return nil, false
	}
	defer unlock()
	obj, err := l.s.statLocked(l.bucket, key, path)
	if err != nil {
		if err != ErrObjectNotFound {
			l.err = err
			l.done = true
		}
		return nil, false
	}
	return obj, true
}

func (s *S3Store) isMarker(bucket, key string) bool {
	sc, err := readSidecar(s.metaPath(bucket, key))
	return err == nil && sc.DirMarker && sc.Key == key
}

func (l *lister) walk(dir, dirKey string) {
	if dirKey != "" {
		l.visit(dirKey, dir, true)
		if l.done {
			return
		}
	}
	entries, err := listReadDir(dir)
	if err != nil {
		if dirKey == "" {
			l.err = err
			l.done = true
		}
		return
	}
	prefix, startAfter := l.p.Prefix, l.p.StartAfter
	for _, e := range entries {
		if l.done {
			return
		}
		key := dirKey + e.sort
		path := filepath.Join(dir, e.name)
		if !e.isDir {
			l.visit(key, path, false)
			continue
		}
		// Prune: subtree keys all start with key.
		if !strings.HasPrefix(key, prefix) && !strings.HasPrefix(prefix, key) {
			continue
		}
		if key < startAfter && !strings.HasPrefix(startAfter, key) {
			continue // every key in the subtree is < startAfter
		}
		if strings.HasPrefix(key, prefix) {
			if cp := l.commonPrefix(key); cp != "" && len(cp) <= len(key) {
				// The whole subtree rolls up into cp.
				if cp == l.lastCP || cp == startAfter {
					continue
				}
				if cp > startAfter {
					if l.hasObject(path, key) {
						l.emit(nil, cp)
					}
					continue
				}
			}
		}
		l.walk(path, key)
	}
}

// hasObject reports whether the subtree rooted at dir (key prefix dirKey)
// contains at least one object.
func (l *lister) hasObject(dir, dirKey string) bool {
	if l.s.isMarker(l.bucket, dirKey) {
		return true
	}
	entries, err := listReadDir(dir)
	if err != nil {
		return false
	}
	for _, e := range entries {
		if !e.isDir {
			return true
		}
	}
	for _, e := range entries {
		if e.isDir && l.hasObject(filepath.Join(dir, e.name), dirKey+e.sort) {
			return true
		}
	}
	return false
}
