package storage

import (
	"crypto/md5"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const (
	// MinPartNumber and MaxPartNumber bound multipart part numbers.
	MinPartNumber = 1
	MaxPartNumber = 10000
	// DefaultStaleUploadAge is how old an unfinished multipart upload must be
	// before CleanupStaleUploads removes it.
	DefaultStaleUploadAge = 7 * 24 * time.Hour
	// uploadLockBucket namespaces upload locks in the LockManager (not a valid bucket name).
	uploadLockBucket = " s3-upload"
)

var (
	ErrNoSuchUpload      = errors.New("the specified multipart upload does not exist")
	ErrInvalidPart       = errors.New("one or more of the specified parts could not be found or the ETag did not match")
	ErrInvalidPartOrder  = errors.New("the list of parts was not in ascending order")
	ErrEntityTooSmall    = errors.New("proposed upload is smaller than the minimum allowed object size")
	ErrInvalidPartNumber = errors.New("part number must be an integer between 1 and 10000")
	ErrInvalidRange      = errors.New("the requested range is not satisfiable")
)

// Upload describes an in-progress multipart upload.
type Upload struct {
	ID                string     `json:"id"`
	Bucket            string     `json:"bucket"`
	Key               string     `json:"key"`
	Initiated         time.Time  `json:"initiated"`
	Meta              ObjectMeta `json:"meta"`
	ChecksumAlgorithm string     `json:"checksum_algorithm,omitempty"` // lower case
}

// Part describes an uploaded part.
type Part struct {
	Number       int               `json:"number"`
	ETag         string            `json:"etag"` // unquoted hex MD5
	Size         int64             `json:"size"`
	LastModified time.Time         `json:"last_modified"`
	Checksums    map[string]string `json:"checksums,omitempty"`
}

// CompletePart is one entry of a CompleteMultipartUpload request.
type CompletePart struct {
	Number int
	ETag   string // quoted or unquoted
}

// partRecord is the on-disk part-NNNNN.json; MTime validates it against the data file.
type partRecord struct {
	Part
	MTime int64 `json:"mtime"`
}

func newUploadID() (string, error) {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(b[:]), nil
}

func validUploadID(id string) bool {
	if len(id) != 64 {
		return false
	}
	_, err := hex.DecodeString(id)
	return err == nil
}

func (s *S3Store) uploadDir(id string) string { return filepath.Join(s.uploadsRoot, id) }

func partDataName(n int) string { return fmt.Sprintf("part-%05d", n) }

func (s *S3Store) readUpload(id string) (*Upload, error) {
	if !validUploadID(id) {
		return nil, ErrNoSuchUpload
	}
	data, err := os.ReadFile(filepath.Join(s.uploadDir(id), "upload.json"))
	if err != nil {
		if isNotExist(err) {
			return nil, ErrNoSuchUpload
		}
		return nil, err
	}
	var u Upload
	if err := json.Unmarshal(data, &u); err != nil {
		return nil, fmt.Errorf("corrupt upload state: %w", err)
	}
	return &u, nil
}

func (s *S3Store) loadUpload(id, bucket, key string) (*Upload, error) {
	u, err := s.readUpload(id)
	if err != nil {
		return nil, err
	}
	if u.Bucket != bucket || u.Key != key {
		return nil, ErrNoSuchUpload
	}
	return u, nil
}

// CreateUpload starts a multipart upload. checksumAlgo (crc32, crc32c, sha1,
// sha256, crc64nvme or "") selects a checksum computed for every part;
// meta.ChecksumType selects COMPOSITE (default, except crc64nvme) or FULL_OBJECT.
func (s *S3Store) CreateUpload(bucket, key string, meta ObjectMeta, checksumAlgo string) (*Upload, error) {
	bucketDir, path, err := s.resolve(bucket, key)
	if err != nil {
		return nil, err
	}
	if isDirMarkerKey(key) {
		return nil, ErrMarkerHasContent
	}
	if fi, err := os.Lstat(path); (err == nil && fi.IsDir()) || hasFileAncestor(bucketDir, path) {
		return nil, ErrKeyConflict
	}
	algo := strings.ToLower(checksumAlgo)
	meta = normalizeMeta(meta)
	meta.Checksums = nil
	if algo != "" {
		if _, err := NewChecksumHash(algo); err != nil {
			return nil, err
		}
		switch meta.ChecksumType {
		case "":
			if algo == ChecksumCRC64NVME {
				meta.ChecksumType = ChecksumTypeFullObject
			} else {
				meta.ChecksumType = ChecksumTypeComposite
			}
		case ChecksumTypeComposite:
			if algo == ChecksumCRC64NVME {
				return nil, fmt.Errorf("%w: crc64nvme supports only FULL_OBJECT", ErrInvalidChecksumAlgorithm)
			}
		case ChecksumTypeFullObject:
			if algo == ChecksumSHA1 || algo == ChecksumSHA256 {
				return nil, fmt.Errorf("%w: %s supports only COMPOSITE", ErrInvalidChecksumAlgorithm, algo)
			}
		default:
			return nil, fmt.Errorf("%w: unknown checksum type %q", ErrInvalidChecksumAlgorithm, meta.ChecksumType)
		}
	} else {
		meta.ChecksumType = ""
	}
	if meta.ContentType == "" {
		meta.ContentType = DefaultS3ContentType
	}
	if meta.StorageClass == "" {
		meta.StorageClass = DefaultStorageClass
	}
	id, err := newUploadID()
	if err != nil {
		return nil, err
	}
	u := &Upload{ID: id, Bucket: bucket, Key: key, Initiated: time.Now().UTC(), Meta: meta, ChecksumAlgorithm: algo}
	dir := s.uploadDir(id)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return nil, err
	}
	// upload.json is written last: a directory without it is ignored and
	// eventually removed by CleanupStaleUploads. It is written under dirMu
	// with the bucket checked again, so an upload either exists before a
	// racing DeleteBucket starts (and is aborted by it) or sees the bucket gone.
	s.dirMu.RLock()
	err = ErrBucketNotFound
	if isDir(bucketDir) {
		err = writeJSONAtomic(filepath.Join(dir, "upload.json"), u)
	}
	s.dirMu.RUnlock()
	if err != nil {
		os.RemoveAll(dir)
		return nil, err
	}
	return u, nil
}

// PutPart stores part n (1..10000) of an upload, replacing any previous part
// with the same number. checksums: algo -> base64; empty values request
// computation, non-empty values are verified. The upload's checksum algorithm
// is always computed.
func (s *S3Store) PutPart(uploadID, bucket, key string, n int, r io.Reader, checksums map[string]string) (*Part, error) {
	if n < MinPartNumber || n > MaxPartNumber {
		return nil, ErrInvalidPartNumber
	}
	if _, err := s.bucketDir(bucket); err != nil {
		return nil, err
	}
	u, err := s.loadUpload(uploadID, bucket, key)
	if err != nil {
		return nil, err
	}
	algos := checksumAlgos(checksums)
	if u.ChecksumAlgorithm != "" {
		algos = append(algos, u.ChecksumAlgorithm)
	}
	hs, err := newHashSet(algos)
	if err != nil {
		return nil, err
	}
	dataPath := filepath.Join(s.uploadDir(uploadID), partDataName(n))
	aw, err := s.newPartWriter(uploadID, bucket, key, dataPath)
	if err != nil {
		return nil, err
	}
	if _, err := io.Copy(io.MultiWriter(aw, hs), r); err != nil {
		aw.Abort()
		return nil, err
	}
	sums, err := finalizeChecksums(checksums, hs.checksums(), r)
	if err != nil {
		aw.Abort()
		return nil, err
	}

	// Commit under the upload read lock (excludes Complete/Abort) and the part lock.
	uunlock, err := s.locks.RLock(uploadLockBucket, uploadID)
	if err != nil {
		aw.Abort()
		return nil, err
	}
	defer uunlock()
	punlock, err := s.locks.Lock(uploadLockBucket, uploadID+"/"+partDataName(n))
	if err != nil {
		aw.Abort()
		return nil, err
	}
	defer punlock()
	if _, err := s.loadUpload(uploadID, bucket, key); err != nil {
		aw.Abort() // the temp file went with the aborted upload's dir
		return nil, err
	}
	if err := aw.Commit(); err != nil {
		if _, serr := os.Stat(s.uploadDir(uploadID)); serr != nil {
			return nil, ErrNoSuchUpload
		}
		return nil, err
	}
	fi, err := os.Stat(dataPath)
	if err != nil {
		return nil, err
	}
	rec := partRecord{
		Part: Part{
			Number:       n,
			ETag:         hs.md5Hex(),
			Size:         fi.Size(),
			LastModified: fi.ModTime().UTC(),
			Checksums:    sums,
		},
		MTime: fi.ModTime().UnixNano(),
	}
	if err := writeJSONAtomic(dataPath+".json", rec); err != nil {
		return nil, err
	}
	p := rec.Part
	return &p, nil
}

// newPartWriter creates the temp file for a part inside the upload dir under
// the upload read lock, after checking the upload still exists. Every change
// to an upload dir thus happens under the upload lock (temp creation and
// commit under the read lock; Complete, Abort and cleanup under the write
// lock), so an Abort racing UploadPart neither fails on a file appearing
// mid-removal nor has the dir recreated behind it. A temp file still being
// streamed when Abort runs is unlinked with the dir; the commit then fails
// with ErrNoSuchUpload.
func (s *S3Store) newPartWriter(uploadID, bucket, key, dataPath string) (*AtomicWriter, error) {
	unlock, err := s.locks.RLock(uploadLockBucket, uploadID)
	if err != nil {
		return nil, err
	}
	defer unlock()
	if _, err := s.loadUpload(uploadID, bucket, key); err != nil {
		return nil, err
	}
	aw, err := newAtomicWriterInDir(dataPath)
	if err != nil && isNotExist(err) {
		return nil, ErrNoSuchUpload
	}
	return aw, err
}

// CopyPart stores part n with the bytes [start, end] (inclusive) of an
// existing object (UploadPartCopy). start < 0 copies the whole object.
func (s *S3Store) CopyPart(uploadID, bucket, key string, n int, srcBucket, srcKey string, start, end int64) (*Part, error) {
	f, obj, unlock, err := s.Open(srcBucket, srcKey)
	if err != nil {
		return nil, err
	}
	defer unlock()
	defer f.Close()
	if start < 0 {
		start, end = 0, obj.Size-1
	}
	if start > end || end >= obj.Size {
		if !(obj.Size == 0 && start == 0 && end == -1) {
			return nil, ErrInvalidRange
		}
	}
	return s.PutPart(uploadID, bucket, key, n, io.NewSectionReader(f, start, end-start+1), nil)
}

// readPart loads part n, returning nil if missing or inconsistent with its data file.
func (s *S3Store) readPart(uploadID string, n int) *Part {
	dataPath := filepath.Join(s.uploadDir(uploadID), partDataName(n))
	data, err := os.ReadFile(dataPath + ".json")
	if err != nil {
		return nil
	}
	var rec partRecord
	if json.Unmarshal(data, &rec) != nil || rec.Number != n {
		return nil
	}
	fi, err := os.Stat(dataPath)
	if err != nil || fi.Size() != rec.Size || fi.ModTime().UnixNano() != rec.MTime {
		return nil
	}
	p := rec.Part
	return &p
}

func (s *S3Store) listPartNumbers(uploadID string) ([]int, error) {
	des, err := os.ReadDir(s.uploadDir(uploadID))
	if err != nil {
		if isNotExist(err) {
			return nil, ErrNoSuchUpload
		}
		return nil, err
	}
	var nums []int
	for _, de := range des {
		var n int
		name := de.Name()
		if !strings.HasPrefix(name, "part-") || !strings.HasSuffix(name, ".json") {
			continue
		}
		if _, err := fmt.Sscanf(name, "part-%05d.json", &n); err == nil && n >= MinPartNumber && n <= MaxPartNumber {
			nums = append(nums, n)
		}
	}
	sort.Ints(nums)
	return nums, nil
}

// PartsSize returns the total size of the part data files stored for an
// upload, not counting part number except (0 counts every part). It stats
// the files without reading their JSON records, so it is cheap enough to call
// before every UploadPart.
func (s *S3Store) PartsSize(uploadID, bucket, key string, except int) (int64, error) {
	if _, err := s.bucketDir(bucket); err != nil {
		return 0, err
	}
	if _, err := s.loadUpload(uploadID, bucket, key); err != nil {
		return 0, err
	}
	des, err := os.ReadDir(s.uploadDir(uploadID))
	if err != nil {
		if isNotExist(err) {
			return 0, ErrNoSuchUpload
		}
		return 0, err
	}
	skip := ""
	if except > 0 {
		skip = partDataName(except)
	}
	var total int64
	for _, de := range des {
		name := de.Name()
		if !strings.HasPrefix(name, "part-") || strings.HasSuffix(name, ".json") || name == skip {
			continue
		}
		if fi, err := de.Info(); err == nil && fi.Mode().IsRegular() {
			total += fi.Size()
		}
	}
	return total, nil
}

// ListParts lists parts with number > marker, at most max (<= 0 or > 1000 => 1000).
func (s *S3Store) ListParts(uploadID, bucket, key string, marker, max int) ([]Part, bool, *Upload, error) {
	if _, err := s.bucketDir(bucket); err != nil {
		return nil, false, nil, err
	}
	u, err := s.loadUpload(uploadID, bucket, key)
	if err != nil {
		return nil, false, nil, err
	}
	if max <= 0 || max > DefaultMaxKeys {
		max = DefaultMaxKeys
	}
	nums, err := s.listPartNumbers(uploadID)
	if err != nil {
		return nil, false, nil, err
	}
	parts := []Part{}
	for _, n := range nums {
		if n <= marker {
			continue
		}
		p := s.readPart(uploadID, n)
		if p == nil {
			continue
		}
		if len(parts) == max {
			return parts, true, u, nil
		}
		parts = append(parts, *p)
	}
	return parts, false, u, nil
}

// ListUploads lists in-progress uploads of bucket whose key starts with
// prefix, ordered by (key, upload ID). Uploads after the marker pair are
// returned: key > keyMarker, or key == keyMarker and ID > uploadIDMarker
// (only when uploadIDMarker is set). max <= 0 or > 1000 => 1000.
func (s *S3Store) ListUploads(bucket, prefix, keyMarker, uploadIDMarker string, max int) ([]Upload, bool, error) {
	if max <= 0 || max > DefaultMaxKeys {
		max = DefaultMaxKeys
	}
	sel, err := s.ListAllUploads(bucket, prefix, keyMarker, uploadIDMarker)
	if err != nil {
		return nil, false, err
	}
	if len(sel) > max {
		return sel[:max], true, nil
	}
	return sel, false, nil
}

// ListAllUploads is ListUploads without the page limit: every matching
// upload after the markers, sorted. Each call reads every upload.json once,
// so callers that need more than one page (e.g. to roll keys up into common
// prefixes) should call it once per request rather than paging ListUploads.
func (s *S3Store) ListAllUploads(bucket, prefix, keyMarker, uploadIDMarker string) ([]Upload, error) {
	if _, err := s.bucketDir(bucket); err != nil {
		return nil, err
	}
	all, err := s.allUploads()
	if err != nil {
		return nil, err
	}
	sel := []Upload{}
	for _, u := range all {
		if u.Bucket != bucket || !strings.HasPrefix(u.Key, prefix) {
			continue
		}
		if keyMarker != "" || uploadIDMarker != "" {
			after := u.Key > keyMarker || (uploadIDMarker != "" && u.Key == keyMarker && u.ID > uploadIDMarker)
			if !after {
				continue
			}
		}
		sel = append(sel, u)
	}
	sort.Slice(sel, func(i, j int) bool {
		if sel[i].Key != sel[j].Key {
			return sel[i].Key < sel[j].Key
		}
		return sel[i].ID < sel[j].ID
	})
	return sel, nil
}

func (s *S3Store) allUploads() ([]Upload, error) {
	des, err := os.ReadDir(s.uploadsRoot)
	if err != nil {
		if isNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var out []Upload
	for _, de := range des {
		if !de.IsDir() || !validUploadID(de.Name()) {
			continue
		}
		if u, err := s.readUpload(de.Name()); err == nil {
			out = append(out, *u)
		}
	}
	return out, nil
}

func stripETag(e string) string {
	return strings.ToLower(strings.Trim(strings.TrimSpace(e), `"`))
}

// Complete assembles the listed parts into the final object.
func (s *S3Store) Complete(uploadID, bucket, key string, parts []CompletePart) (*S3Object, error) {
	bucketDir, path, err := s.resolve(bucket, key)
	if err != nil {
		return nil, err
	}
	if !validUploadID(uploadID) {
		return nil, ErrNoSuchUpload
	}
	uunlock, err := s.locks.Lock(uploadLockBucket, uploadID)
	if err != nil {
		return nil, err
	}
	defer uunlock()
	u, err := s.loadUpload(uploadID, bucket, key)
	if err != nil {
		return nil, err
	}
	if len(parts) == 0 {
		return nil, ErrInvalidPart
	}
	stored := make([]*Part, len(parts))
	for i, cp := range parts {
		if cp.Number < MinPartNumber || cp.Number > MaxPartNumber {
			return nil, ErrInvalidPart
		}
		if i > 0 && cp.Number <= parts[i-1].Number {
			return nil, ErrInvalidPartOrder
		}
		p := s.readPart(uploadID, cp.Number)
		if p == nil || stripETag(cp.ETag) != p.ETag {
			return nil, ErrInvalidPart
		}
		if u.ChecksumAlgorithm != "" && p.Checksums[u.ChecksumAlgorithm] == "" {
			return nil, ErrInvalidPart
		}
		stored[i] = p
	}
	for i, p := range stored {
		if i < len(stored)-1 && p.Size < s.MinPartSize {
			return nil, ErrEntityTooSmall
		}
	}

	// ETag: md5(concat(binary part md5s))-N; composite checksum likewise.
	etagHash := md5.New()
	var compHash interface {
		io.Writer
		Sum([]byte) []byte
	}
	var fullAlgos []string
	if u.ChecksumAlgorithm != "" {
		if u.Meta.ChecksumType == ChecksumTypeFullObject {
			fullAlgos = []string{u.ChecksumAlgorithm}
		} else {
			h, _ := NewChecksumHash(u.ChecksumAlgorithm)
			compHash = h
		}
	}
	for _, p := range stored {
		b, _ := hex.DecodeString(p.ETag)
		etagHash.Write(b)
		if compHash != nil {
			raw, err := base64.StdEncoding.DecodeString(p.Checksums[u.ChecksumAlgorithm])
			if err != nil {
				return nil, ErrInvalidPart
			}
			compHash.Write(raw)
		}
	}
	etag := fmt.Sprintf("%s-%d", hex.EncodeToString(etagHash.Sum(nil)), len(stored))

	aw, err := s.prepareWrite(bucketDir, path)
	if err != nil {
		return nil, err
	}
	hs, _ := newHashSet(fullAlgos)
	w := io.MultiWriter(aw, hs)
	for _, p := range stored {
		if err := copyFileInto(w, filepath.Join(s.uploadDir(uploadID), partDataName(p.Number)), p.Size); err != nil {
			aw.Abort()
			return nil, err
		}
	}
	meta := u.Meta
	meta.Checksums = nil
	if compHash != nil {
		meta.Checksums = map[string]string{
			u.ChecksumAlgorithm: fmt.Sprintf("%s-%d", base64.StdEncoding.EncodeToString(compHash.Sum(nil)), len(stored)),
		}
	} else if len(fullAlgos) > 0 {
		meta.Checksums = hs.checksums()
	}
	obj, err := s.commitWrite(bucket, key, path, aw, etag, meta)
	if err != nil {
		return nil, err
	}
	if err := os.RemoveAll(s.uploadDir(uploadID)); err != nil {
		slog.Warn("s3: failed to remove completed upload", "upload", uploadID, "error", err)
	}
	return obj, nil
}

func copyFileInto(w io.Writer, path string, size int64) error {
	f, err := os.Open(path)
	if err != nil {
		return ErrInvalidPart
	}
	defer f.Close()
	n, err := io.Copy(w, f)
	if err != nil {
		return err
	}
	if n != size {
		return ErrInvalidPart
	}
	return nil
}

// Abort removes an upload and its parts.
func (s *S3Store) Abort(uploadID, bucket, key string) error {
	if _, err := s.bucketDir(bucket); err != nil {
		return err
	}
	if !validUploadID(uploadID) {
		return ErrNoSuchUpload
	}
	unlock, err := s.locks.Lock(uploadLockBucket, uploadID)
	if err != nil {
		return err
	}
	defer unlock()
	if _, err := s.loadUpload(uploadID, bucket, key); err != nil {
		return err
	}
	return os.RemoveAll(s.uploadDir(uploadID))
}

// CleanupStaleUploads removes uploads with no activity for maxAge: neither
// upload.json nor any part was written within maxAge (an upload that is
// still receiving parts is kept however old it is). Upload directories
// without valid state are aged the same way. maxAge <= 0 uses
// DefaultStaleUploadAge.
func (s *S3Store) CleanupStaleUploads(maxAge time.Duration) error {
	if maxAge <= 0 {
		maxAge = DefaultStaleUploadAge
	}
	des, err := os.ReadDir(s.uploadsRoot)
	if err != nil {
		if isNotExist(err) {
			return nil
		}
		return err
	}
	cutoff := time.Now().Add(-maxAge)
	var errs []error
	for _, de := range des {
		id := de.Name()
		dir := filepath.Join(s.uploadsRoot, id)
		last, ok := lastActivity(dir)
		if !ok || !last.Before(cutoff) {
			continue
		}
		unlock, err := s.locks.Lock(uploadLockBucket, id)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		if err := os.RemoveAll(dir); err != nil {
			errs = append(errs, err)
		} else {
			slog.Info("s3: removed stale multipart upload", "upload", id)
		}
		unlock()
	}
	return errors.Join(errs...)
}

// lastActivity returns the newest mtime of path and, if it is a directory,
// of its entries (upload.json, parts and their records).
func lastActivity(path string) (time.Time, bool) {
	fi, err := os.Lstat(path)
	if err != nil {
		return time.Time{}, false
	}
	last := fi.ModTime()
	if !fi.IsDir() {
		return last, true
	}
	des, err := os.ReadDir(path)
	if err != nil {
		return last, true
	}
	for _, de := range des {
		if info, err := de.Info(); err == nil && info.ModTime().After(last) {
			last = info.ModTime()
		}
	}
	return last, true
}

// RunUploadCleanup calls CleanupStaleUploads(maxAge) immediately and then
// every interval until stop is closed. Run it in its own goroutine.
func (s *S3Store) RunUploadCleanup(stop <-chan struct{}, interval, maxAge time.Duration) {
	if interval <= 0 {
		interval = time.Hour
	}
	run := func() {
		if err := s.CleanupStaleUploads(maxAge); err != nil {
			slog.Warn("s3: stale multipart cleanup failed", "error", err)
		}
	}
	run()
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-t.C:
			run()
		}
	}
}

func (s *S3Store) abortBucketUploads(bucket string) {
	all, err := s.allUploads()
	if err != nil {
		return
	}
	for _, u := range all {
		if u.Bucket != bucket {
			continue
		}
		unlock, err := s.locks.Lock(uploadLockBucket, u.ID)
		if err != nil {
			slog.Warn("s3: failed to abort upload of deleted bucket", "upload", u.ID, "error", err)
			continue
		}
		os.RemoveAll(s.uploadDir(u.ID))
		unlock()
	}
}
