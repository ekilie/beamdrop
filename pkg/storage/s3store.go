package storage

// S3Store implements S3-correct object semantics on top of the bucket
// directories managed by BucketManager (see issue #147, "Interface contract B").
//
// Layout
//
//	<sharedDir>/buckets/<bucket>/<key path>                 object data (keys ending in "/" are directories)
//	<sharedDir>/.beamdrop/s3/meta/<bucket>/<sha256(key)>.json sidecar metadata
//	<sharedDir>/.beamdrop/s3/uploads/<uploadId>/            multipart state (upload.json, part-NNNNN, part-NNNNN.json)
//
// A sidecar is trusted only while the data file's size and mtime (unix nanos)
// match the values recorded in it. Otherwise (file replaced through the web UI
// or /api/v1) the object is described by computed values: Content-Type from
// the file extension and an ETag that depends on the operation:
//   - GetObject / HeadObject (Open, Stat) compute the content MD5 lazily for
//     files up to LazyMD5Limit and cache it in a new sidecar; larger files get
//     a synthetic, stable multipart-style ETag ("<md5(key|size|mtime)>-1"),
//     also cached, so clients do not mistake it for a content MD5.
//   - List never reads file contents and never writes sidecars, so the cost
//     of a listing does not depend on object sizes: files without a valid
//     sidecar are listed with the synthetic ETag. Once a GET/HEAD has cached
//     the real MD5, listings show it too.
//
// Concurrency: writers stream into an AtomicWriter temp file without holding
// the object lock and take the LockManager write lock only to commit (rename)
// and write the sidecar, so a data file and its sidecar always change together.
// Readers take the read lock while opening the file and reading the sidecar.
// On non-Windows systems Open releases the read lock right away (the open
// descriptor keeps the old content alive across a rename) and returns a no-op
// unlock; on Windows the lock is held until unlock is called.
//
// Deviations from / additions to the contract (documented for part C):
//   - NewS3Store(sharedDir, om): om may be nil; its LockManager is shared.
//   - Open of a folder marker returns an open, empty regular file, so callers
//     can always serve f.
//   - Put/PutPart: checksum entries in meta.Checksums (or the checksums arg)
//     with an empty value mean "compute this algorithm"; non-empty values are
//     verified (ErrBadDigest). If the reader implements ChecksumReporter its
//     values are merged after EOF.
//   - Copy to the same key without replaceMeta returns ErrCopyToSelf.
//   - ListParams.MaxKeys <= 0 means 1000 (so the zero value is useful); an
//     explicit S3 max-keys=0 must be answered by the gateway without List.
//   - CopyPart signature: (uploadID, bucket, key, n, srcBucket, srcKey, start, end)
//     with an inclusive byte range; start < 0 copies the whole source.
//   - CreateUpload takes the checksum type from meta.ChecksumType.
//   - Extra: DeleteBucket (S3 emptiness rules + meta/upload cleanup),
//     RunUploadCleanup, Buckets, NewChecksumHash, ChecksumReporter, and the
//     errors ErrKeyTooLong, ErrPathEscape, ErrMarkerHasContent, ErrCopyToSelf,
//     ErrBadDigest, ErrInvalidChecksumAlgorithm, ErrInvalidPartNumber,
//     ErrInvalidRange (plus the contract's ErrNoSuchUpload, ErrInvalidPart,
//     ErrInvalidPartOrder, ErrEntityTooSmall, ErrKeyConflict). Key validation
//     errors wrap ErrInvalidKey.
//   - ListUploads orders uploads of the same key by upload ID (S3 says
//     "initiation time"; IDs are random, so this only affects ordering among
//     concurrent uploads of one key) and keyMarker/uploadIDMarker follow that.
//
// Known limitations: a key cannot exist both as a file and as a directory
// prefix ("a" and "a/b") -> ErrKeyConflict; keys ending in "/" can only hold
// empty objects (ErrMarkerHasContent); on case-insensitive filesystems keys
// differing only by case collide; deleting the last object below a directory
// removes the now-empty parent directories (unless they are folder markers).

import (
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

var (
	// ErrCopyToSelf: copying an object onto itself without replacing metadata.
	ErrCopyToSelf = errors.New("copy to itself without changing metadata is not allowed")
)

// DefaultLazyMD5Limit is the largest foreign (non-S3-written) file whose MD5
// is computed on demand for its ETag.
const DefaultLazyMD5Limit int64 = 256 << 20

// holdReadLock: whether Open keeps the read lock until unlock is called.
var holdReadLock = runtime.GOOS == "windows"

// S3Store provides S3 object semantics. Create with NewS3Store.
type S3Store struct {
	sharedDir   string
	buckets     *BucketManager
	locks       *LockManager
	s3Root      string
	metaRoot    string
	uploadsRoot string

	// dirMu orders directory creation (MkdirAll + temp file creation) against
	// pruning of empty directories after deletes. Lock order: object lock, then dirMu.
	dirMu sync.RWMutex

	// MinPartSize is the minimum size of every multipart part except the last
	// (S3: 5 MiB). Exposed for tests.
	MinPartSize int64
	// LazyMD5Limit: see package doc above. <= 0 disables hashing of foreign files.
	LazyMD5Limit int64
}

// NewS3Store creates an S3Store for sharedDir. If om is non-nil its
// LockManager is shared so /api/v1 and S3 writes to the same key serialize.
func NewS3Store(sharedDir string, om *ObjectManager) *S3Store {
	var lm *LockManager
	if om != nil && om.LockManager != nil {
		lm = om.LockManager
	} else {
		lm = NewLockManager(DefaultLockTimeout)
	}
	root := filepath.Join(sharedDir, ".beamdrop", "s3")
	return &S3Store{
		sharedDir:    sharedDir,
		buckets:      NewBucketManager(sharedDir),
		locks:        lm,
		s3Root:       root,
		metaRoot:     filepath.Join(root, "meta"),
		uploadsRoot:  filepath.Join(root, "uploads"),
		MinPartSize:  5 << 20,
		LazyMD5Limit: DefaultLazyMD5Limit,
	}
}

// Buckets returns the BucketManager used by the store.
func (s *S3Store) Buckets() *BucketManager { return s.buckets }

func (s *S3Store) bucketDir(bucket string) (string, error) {
	if err := ValidateBucketName(bucket); err != nil {
		return "", err
	}
	if !s.buckets.BucketExists(bucket) {
		return "", ErrBucketNotFound
	}
	return s.buckets.GetBucketPath(bucket)
}

func (s *S3Store) metaPath(bucket, key string) string {
	return filepath.Join(s.metaRoot, bucket, keyHash(key)+".json")
}

// resolve validates bucket+key and returns the bucket dir and object path.
func (s *S3Store) resolve(bucket, key string) (bucketDir, path string, err error) {
	if err := ValidateS3Key(key); err != nil {
		return "", "", err
	}
	bucketDir, err = s.bucketDir(bucket)
	if err != nil {
		return "", "", err
	}
	path, err = s3ObjectPath(bucketDir, key)
	if err != nil {
		return "", "", err
	}
	if err := checkConfined(bucketDir, path); err != nil {
		return "", "", err
	}
	return bucketDir, path, nil
}

// describe returns the object for key given its file info. f, if non-nil,
// is an open handle on the same file (used for lazy MD5 so the hash matches
// what the caller will read). Caller holds at least the read lock.
func (s *S3Store) describe(bucket, key, path string, fi os.FileInfo, f *os.File) (*S3Object, error) {
	if isDirMarkerKey(key) != fi.IsDir() || (!fi.IsDir() && !fi.Mode().IsRegular()) {
		return nil, ErrObjectNotFound
	}
	mp := s.metaPath(bucket, key)
	if sc, err := readSidecar(mp); err == nil && sc.validFor(key, fi) {
		return sc.object(), nil
	}
	if fi.IsDir() {
		// A directory without a marker sidecar is just an implicit prefix.
		return nil, ErrObjectNotFound
	}
	sc := computedSidecar(key, fi)
	if s.LazyMD5Limit > 0 && fi.Size() <= s.LazyMD5Limit {
		var src io.Reader
		if f != nil {
			src = io.NewSectionReader(f, 0, fi.Size())
		} else {
			file, err := os.Open(path)
			if err != nil {
				if isNotExist(err) {
					return nil, ErrObjectNotFound
				}
				return nil, err
			}
			defer file.Close()
			src = file
		}
		hs, _ := newHashSet(nil)
		if _, err := io.Copy(hs, src); err != nil {
			return nil, err
		}
		sc.ETag = hs.md5Hex()
	}
	if err := writeJSONAtomic(mp, sc); err != nil {
		slog.Warn("s3: failed to cache object metadata", "bucket", bucket, "key", key, "error", err)
	}
	return sc.object(), nil
}

// computedSidecar describes a file that has no valid sidecar: Content-Type
// from the extension and the synthetic ETag (see syntheticETag).
func computedSidecar(key string, fi os.FileInfo) *sidecar {
	sc := &sidecar{
		Key:   key,
		Size:  fi.Size(),
		MTime: fi.ModTime().UnixNano(),
		Meta:  ObjectMeta{ContentType: contentTypeForKey(key), StorageClass: DefaultStorageClass},
	}
	sc.ETag = syntheticETag(key, sc.Size, sc.MTime)
	return sc
}

// syntheticETag is the stable ETag of a file whose content MD5 is not known:
// "<md5(key|size|mtime)>-1", multipart-shaped so clients do not take it for a
// content MD5.
func syntheticETag(key string, size, mtime int64) string {
	hs, _ := newHashSet(nil)
	fmt.Fprintf(hs, "%s|%d|%d", key, size, mtime)
	return hs.md5Hex() + "-1"
}

func (s *S3Store) statLocked(bucket, key, path string) (*S3Object, error) {
	fi, err := os.Lstat(path)
	if err != nil {
		if isNotExist(err) {
			return nil, ErrObjectNotFound
		}
		return nil, err
	}
	return s.describe(bucket, key, path, fi, nil)
}

// Stat returns the object's metadata.
func (s *S3Store) Stat(bucket, key string) (*S3Object, error) {
	_, path, err := s.resolve(bucket, key)
	if err != nil {
		return nil, err
	}
	unlock, err := s.locks.RLock(bucket, key)
	if err != nil {
		return nil, err
	}
	defer unlock()
	return s.statLocked(bucket, key, path)
}

func (s *S3Store) emptyFile() (*os.File, error) {
	p := filepath.Join(s.s3Root, "empty")
	if fi, err := os.Stat(p); err != nil || fi.Size() != 0 {
		if err := os.MkdirAll(s.s3Root, 0755); err != nil {
			return nil, err
		}
		if err := os.WriteFile(p, nil, 0644); err != nil {
			return nil, err
		}
	}
	return os.Open(p)
}

// Open opens the object for reading. The caller must close f and call unlock.
// For folder markers f is an empty file.
func (s *S3Store) Open(bucket, key string) (f *os.File, obj *S3Object, unlock func(), err error) {
	_, path, err := s.resolve(bucket, key)
	if err != nil {
		return nil, nil, nil, err
	}
	unlockFn, err := s.locks.RLock(bucket, key)
	if err != nil {
		return nil, nil, nil, err
	}
	fail := func(e error) (*os.File, *S3Object, func(), error) {
		if f != nil {
			f.Close()
		}
		unlockFn()
		return nil, nil, nil, e
	}
	if isDirMarkerKey(key) {
		if obj, err = s.statLocked(bucket, key, path); err != nil {
			return fail(err)
		}
		if f, err = s.emptyFile(); err != nil {
			return fail(err)
		}
	} else {
		fi, lerr := os.Lstat(path)
		if lerr != nil {
			if isNotExist(lerr) {
				return fail(ErrObjectNotFound)
			}
			return fail(lerr)
		}
		if !fi.Mode().IsRegular() {
			return fail(ErrObjectNotFound)
		}
		if f, err = os.Open(path); err != nil {
			if isNotExist(err) {
				return fail(ErrObjectNotFound)
			}
			return fail(err)
		}
		if fi, err = f.Stat(); err != nil {
			return fail(err)
		}
		if obj, err = s.describe(bucket, key, path, fi, f); err != nil {
			return fail(err)
		}
	}
	if holdReadLock {
		return f, obj, unlockFn, nil
	}
	unlockFn()
	return f, obj, func() {}, nil
}

// Put stores an object, computing its MD5 ETag while streaming.
func (s *S3Store) Put(bucket, key string, r io.Reader, meta ObjectMeta) (*S3Object, error) {
	bucketDir, path, err := s.resolve(bucket, key)
	if err != nil {
		return nil, err
	}
	meta = normalizeMeta(meta)
	if meta.ContentType == "" {
		meta.ContentType = DefaultS3ContentType
	}
	if meta.StorageClass == "" {
		meta.StorageClass = DefaultStorageClass
	}
	if isDirMarkerKey(key) {
		return s.putMarker(bucket, key, bucketDir, path, r, meta)
	}
	aw, err := s.prepareWrite(bucketDir, path)
	if err != nil {
		return nil, err
	}
	hs, err := newHashSet(checksumAlgos(meta.Checksums))
	if err != nil {
		aw.Abort()
		return nil, err
	}
	if _, err := io.Copy(io.MultiWriter(aw, hs), r); err != nil {
		aw.Abort()
		return nil, err
	}
	sums, err := finalizeChecksums(meta.Checksums, hs.checksums(), r)
	if err != nil {
		aw.Abort()
		return nil, err
	}
	meta.Checksums = sums
	if len(sums) > 0 && meta.ChecksumType == "" {
		meta.ChecksumType = ChecksumTypeFullObject
	}
	return s.commitWrite(bucket, key, path, aw, hs.md5Hex(), meta)
}

// prepareWrite creates parent directories and an AtomicWriter for path,
// detecting file/directory conflicts.
func (s *S3Store) prepareWrite(bucketDir, path string) (*AtomicWriter, error) {
	if fi, err := os.Lstat(path); err == nil && fi.IsDir() {
		return nil, ErrKeyConflict
	}
	s.dirMu.RLock()
	defer s.dirMu.RUnlock()
	if hasFileAncestor(bucketDir, path) {
		return nil, ErrKeyConflict
	}
	if err := mkdirBelow(bucketDir, filepath.Dir(path)); err != nil {
		if hasFileAncestor(bucketDir, path) {
			return nil, ErrKeyConflict
		}
		return nil, err
	}
	aw, err := newAtomicWriterInDir(path)
	if err != nil {
		if !isDir(bucketDir) {
			return nil, ErrBucketNotFound
		}
		if hasFileAncestor(bucketDir, path) {
			return nil, ErrKeyConflict
		}
		return nil, err
	}
	return aw, nil
}

// mkdirBelow creates dir and its missing parents, but only beneath an
// existing bucketDir: it never creates bucketDir itself (unlike MkdirAll), so
// a write racing DeleteBucket cannot resurrect the bucket. It returns
// ErrBucketNotFound if bucketDir is gone. Callers hold dirMu (read).
func mkdirBelow(bucketDir, dir string) error {
	if !isDir(bucketDir) {
		return ErrBucketNotFound
	}
	rel, err := filepath.Rel(bucketDir, dir)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return ErrPathEscape
	}
	if rel == "." {
		return nil
	}
	cur := bucketDir
	for _, seg := range strings.Split(rel, string(filepath.Separator)) {
		cur = filepath.Join(cur, seg)
		if err := os.Mkdir(cur, 0755); err != nil {
			if errors.Is(err, os.ErrExist) && isDir(cur) {
				continue
			}
			if isNotExist(err) && !isDir(bucketDir) {
				return ErrBucketNotFound
			}
			return err
		}
	}
	return nil
}

func isDir(path string) bool {
	fi, err := os.Lstat(path)
	return err == nil && fi.IsDir()
}

// commitWrite takes the object lock, renames the temp file into place and
// writes the sidecar.
func (s *S3Store) commitWrite(bucket, key, path string, aw *AtomicWriter, etag string, meta ObjectMeta) (*S3Object, error) {
	unlock, err := s.locks.Lock(bucket, key)
	if err != nil {
		aw.Abort()
		return nil, err
	}
	defer unlock()
	if fi, err := os.Lstat(path); err == nil && fi.IsDir() {
		aw.Abort()
		return nil, ErrKeyConflict
	}
	if err := aw.Commit(); err != nil {
		return nil, err
	}
	fi, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	sc := &sidecar{Key: key, Size: fi.Size(), MTime: fi.ModTime().UnixNano(), ETag: etag, Meta: meta}
	if err := writeJSONAtomic(s.metaPath(bucket, key), sc); err != nil {
		return nil, fmt.Errorf("write object metadata: %w", err)
	}
	return sc.object(), nil
}

func (s *S3Store) putMarker(bucket, key, bucketDir, path string, r io.Reader, meta ObjectMeta) (*S3Object, error) {
	if r != nil {
		var b [1]byte
		n, err := io.ReadFull(r, b[:])
		if n > 0 {
			return nil, ErrMarkerHasContent
		}
		if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
			return nil, err
		}
	}
	hs, err := newHashSet(checksumAlgos(meta.Checksums))
	if err != nil {
		return nil, err
	}
	sums, err := finalizeChecksums(meta.Checksums, hs.checksums(), r)
	if err != nil {
		return nil, err
	}
	meta.Checksums = sums
	if len(sums) > 0 && meta.ChecksumType == "" {
		meta.ChecksumType = ChecksumTypeFullObject
	}

	unlock, err := s.locks.Lock(bucket, key)
	if err != nil {
		return nil, err
	}
	defer unlock()
	s.dirMu.RLock()
	defer s.dirMu.RUnlock()
	if fi, err := os.Lstat(path); err == nil && !fi.IsDir() {
		return nil, ErrKeyConflict
	}
	if hasFileAncestor(bucketDir, path) {
		return nil, ErrKeyConflict
	}
	if err := mkdirBelow(bucketDir, path); err != nil {
		if hasFileAncestor(bucketDir, path) {
			return nil, ErrKeyConflict
		}
		return nil, err
	}
	sc := &sidecar{Key: key, MTime: time.Now().UnixNano(), ETag: emptyMD5, DirMarker: true, Meta: meta}
	if err := writeJSONAtomic(s.metaPath(bucket, key), sc); err != nil {
		return nil, fmt.Errorf("write object metadata: %w", err)
	}
	return sc.object(), nil
}

// Delete removes an object. Deleting a missing key is not an error.
func (s *S3Store) Delete(bucket, key string) error {
	bucketDir, path, err := s.resolve(bucket, key)
	if err != nil {
		return err
	}
	unlock, err := s.locks.Lock(bucket, key)
	if err != nil {
		return err
	}
	defer unlock()

	mp := s.metaPath(bucket, key)
	fi, err := os.Lstat(path)
	switch {
	case err != nil:
		if !isNotExist(err) {
			return err
		}
	case isDirMarkerKey(key):
		if !fi.IsDir() {
			break
		}
		if err := os.Remove(mp); err != nil && !isNotExist(err) {
			return err
		}
		s.pruneDirs(bucket, bucketDir, path)
		return nil
	case fi.IsDir():
		// "a" names an implicit prefix, not an object.
	default:
		if err := os.Remove(path); err != nil && !isNotExist(err) {
			return err
		}
		if err := os.Remove(mp); err != nil && !isNotExist(err) {
			return err
		}
		s.pruneDirs(bucket, bucketDir, filepath.Dir(path))
		return nil
	}
	if err := os.Remove(mp); err != nil && !isNotExist(err) {
		return err
	}
	return nil
}

// pruneDirs removes dir and its ancestors below bucketDir while they are
// empty and not folder markers. This is deliberate S3 semantics: S3 has no
// directories, so once the last key under a prefix is deleted the prefix
// must disappear from listings (and from the web UI) as well.
func (s *S3Store) pruneDirs(bucket, bucketDir, dir string) {
	s.dirMu.Lock()
	defer s.dirMu.Unlock()
	for len(dir) > len(bucketDir) {
		rel, err := filepath.Rel(bucketDir, dir)
		if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return
		}
		markerKey := filepath.ToSlash(rel) + "/"
		if sc, err := readSidecar(s.metaPath(bucket, markerKey)); err == nil && sc.DirMarker && sc.Key == markerKey {
			return
		}
		if err := os.Remove(dir); err != nil {
			return
		}
		dir = filepath.Dir(dir)
	}
}

// Copy copies an object. replaceMeta nil copies the source metadata
// (x-amz-metadata-directive COPY); non-nil replaces it (REPLACE). Checksums
// present on the source are recomputed for the destination.
func (s *S3Store) Copy(srcBucket, srcKey, dstBucket, dstKey string, replaceMeta *ObjectMeta) (*S3Object, error) {
	_, srcPath, err := s.resolve(srcBucket, srcKey)
	if err != nil {
		return nil, err
	}
	if _, _, err := s.resolve(dstBucket, dstKey); err != nil {
		return nil, err
	}
	if srcBucket == dstBucket && srcKey == dstKey {
		if replaceMeta == nil {
			return nil, ErrCopyToSelf
		}
		return s.replaceMetadata(srcBucket, srcKey, srcPath, *replaceMeta)
	}

	f, src, unlock, err := s.Open(srcBucket, srcKey)
	if err != nil {
		return nil, err
	}
	defer unlock()
	defer f.Close()

	meta := src.Meta
	if replaceMeta != nil {
		meta = normalizeMeta(*replaceMeta)
		if meta.StorageClass == "" {
			meta.StorageClass = src.Meta.StorageClass
		}
	}
	algos := checksumAlgos(src.Meta.Checksums)
	if replaceMeta != nil && len(replaceMeta.Checksums) > 0 {
		algos = checksumAlgos(replaceMeta.Checksums)
	}
	meta.Checksums = nil
	meta.ChecksumType = ""
	if len(algos) > 0 {
		meta.Checksums = map[string]string{}
		for _, a := range algos {
			meta.Checksums[a] = ""
		}
	}
	return s.Put(dstBucket, dstKey, io.NewSectionReader(f, 0, src.Size), meta)
}

func (s *S3Store) replaceMetadata(bucket, key, path string, newMeta ObjectMeta) (*S3Object, error) {
	unlock, err := s.locks.Lock(bucket, key)
	if err != nil {
		return nil, err
	}
	defer unlock()
	obj, err := s.statLocked(bucket, key, path)
	if err != nil {
		return nil, err
	}
	meta := normalizeMeta(newMeta)
	if meta.ContentType == "" {
		meta.ContentType = DefaultS3ContentType
	}
	if meta.StorageClass == "" {
		meta.StorageClass = obj.Meta.StorageClass
	}
	meta.Checksums = obj.Meta.Checksums
	meta.ChecksumType = obj.Meta.ChecksumType

	now := time.Now()
	if err := os.Chtimes(path, now, now); err != nil {
		return nil, err
	}
	fi, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	sc := &sidecar{Key: key, Size: obj.Size, MTime: fi.ModTime().UnixNano(), ETag: obj.ETag, DirMarker: obj.DirMarker, Meta: meta}
	if obj.DirMarker {
		sc.MTime = now.UnixNano()
	}
	if err := writeJSONAtomic(s.metaPath(bucket, key), sc); err != nil {
		return nil, err
	}
	return sc.object(), nil
}

// DeleteBucket deletes a bucket following S3 rules: it must contain no
// objects (empty leftover directories and stale sidecars do not count).
// Pending multipart uploads of the bucket and its metadata dir are removed.
// Emptiness is decided before anything is removed, under dirMu (which every
// S3 write holds while creating directories and temp files): any object, or
// any other file such as an in-flight write's temp file, makes it fail with
// ErrBucketNotEmpty and leaves the bucket unchanged.
func (s *S3Store) DeleteBucket(bucket string) error {
	bucketDir, err := s.bucketDir(bucket)
	if err != nil {
		return err
	}
	s.dirMu.Lock()
	err = s.removeEmptyBucketDir(bucket, bucketDir)
	s.dirMu.Unlock()
	if err != nil {
		return err
	}
	if err := os.RemoveAll(filepath.Join(s.metaRoot, bucket)); err != nil {
		slog.Warn("s3: failed to remove bucket metadata", "bucket", bucket, "error", err)
	}
	s.abortBucketUploads(bucket)
	return nil
}

// removeEmptyBucketDir removes bucketDir if it holds nothing but empty
// directories. Caller holds dirMu.
func (s *S3Store) removeEmptyBucketDir(bucket, bucketDir string) error {
	page, err := s.List(bucket, ListParams{MaxKeys: 1})
	if err != nil {
		return err
	}
	if len(page.Objects) > 0 || len(page.CommonPrefixes) > 0 {
		return ErrBucketNotEmpty
	}
	var dirs []string
	err = filepath.WalkDir(bucketDir, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() {
			return ErrBucketNotEmpty
		}
		if p != bucketDir {
			dirs = append(dirs, p)
		}
		return nil
	})
	if err != nil {
		return err
	}
	for i := len(dirs) - 1; i >= 0; i-- {
		if err := os.Remove(dirs[i]); err != nil {
			return s.notEmptyIfPresent(bucketDir, err)
		}
	}
	if err := os.Remove(bucketDir); err != nil {
		return s.notEmptyIfPresent(bucketDir, err)
	}
	return nil
}

// notEmptyIfPresent maps a failed removal to ErrBucketNotEmpty while the
// bucket still exists (something was written outside the S3 store meanwhile).
func (s *S3Store) notEmptyIfPresent(bucketDir string, err error) error {
	if isDir(bucketDir) {
		return ErrBucketNotEmpty
	}
	return err
}
