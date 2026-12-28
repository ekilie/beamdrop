package storage

import (
	"bytes"
	"crypto/md5"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"hash/crc32"
	"hash/crc64"
	"io"
	"mime"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"
)

// Checksum algorithm names used as keys of ObjectMeta.Checksums (lower case).
const (
	ChecksumCRC32     = "crc32"
	ChecksumCRC32C    = "crc32c"
	ChecksumSHA1      = "sha1"
	ChecksumSHA256    = "sha256"
	ChecksumCRC64NVME = "crc64nvme"
)

// Checksum types (x-amz-checksum-type).
const (
	ChecksumTypeFullObject = "FULL_OBJECT"
	ChecksumTypeComposite  = "COMPOSITE"
)

const (
	// DefaultS3ContentType is what S3 reports for objects uploaded without a Content-Type.
	DefaultS3ContentType = "binary/octet-stream"
	// DefaultFileContentType is used for files written outside S3 with an unknown extension.
	DefaultFileContentType = "application/octet-stream"
	// DefaultStorageClass is reported when none was stored.
	DefaultStorageClass = "STANDARD"
)

// emptyMD5 is the hex MD5 of zero bytes (ETag of empty objects / folder markers).
const emptyMD5 = "d41d8cd98f00b204e9800998ecf8427e"

var (
	// ErrBadDigest is returned when a supplied checksum does not match the data.
	ErrBadDigest = errors.New("checksum mismatch")
	// ErrInvalidChecksumAlgorithm is returned for unknown checksum algorithms.
	ErrInvalidChecksumAlgorithm = errors.New("invalid checksum algorithm")
)

var crc64NVMETable = crc64.MakeTable(0x9a6c9329ac4bc9b5)

// ObjectMeta is the S3 metadata stored with an object.
type ObjectMeta struct {
	ContentType        string            `json:"content_type,omitempty"`
	ContentEncoding    string            `json:"content_encoding,omitempty"`
	ContentDisposition string            `json:"content_disposition,omitempty"`
	ContentLanguage    string            `json:"content_language,omitempty"`
	CacheControl       string            `json:"cache_control,omitempty"`
	Expires            string            `json:"expires,omitempty"`
	UserMeta           map[string]string `json:"user_meta,omitempty"`     // x-amz-meta-* without prefix, lower-case names
	Checksums          map[string]string `json:"checksums,omitempty"`     // algo (lower case) -> base64
	ChecksumType       string            `json:"checksum_type,omitempty"` // FULL_OBJECT | COMPOSITE
	StorageClass       string            `json:"storage_class,omitempty"`
}

// S3Object describes a stored object.
type S3Object struct {
	Key          string
	Size         int64
	LastModified time.Time
	ETag         string // unquoted
	Meta         ObjectMeta
	DirMarker    bool
}

// ChecksumReporter may be implemented by the reader passed to Put/PutPart
// (e.g. the SigV4 body reader). Its Checksums (algo -> base64) are read after
// EOF and merged into the stored checksums.
type ChecksumReporter interface {
	Checksums() map[string]string
}

// sidecar is the JSON document stored at <meta>/<bucket>/<sha256(key)>.json.
type sidecar struct {
	Key       string     `json:"key"`
	Size      int64      `json:"size"`
	MTime     int64      `json:"mtime"`         // unix nanos of the data file when written
	Dev       uint64     `json:"dev,omitempty"` // device and inode of the data file (unix)
	Ino       uint64     `json:"ino,omitempty"`
	ETag      string     `json:"etag"`
	DirMarker bool       `json:"dir_marker,omitempty"`
	Meta      ObjectMeta `json:"meta"`
}

func (sc *sidecar) object() *S3Object {
	return &S3Object{
		Key:          sc.Key,
		Size:         sc.Size,
		LastModified: time.Unix(0, sc.MTime),
		ETag:         sc.ETag,
		Meta:         sc.Meta,
		DirMarker:    sc.DirMarker,
	}
}

// newFileSidecar starts a sidecar for the regular file described by fi.
func newFileSidecar(key string, fi os.FileInfo) *sidecar {
	sc := &sidecar{Key: key, Size: fi.Size(), MTime: fi.ModTime().UnixNano()}
	sc.Dev, sc.Ino, _ = fileID(fi)
	return sc
}

// validFor reports whether the sidecar still describes the data at fi:
// same size, mtime and (where available) device+inode, so a same-size
// overwrite through an atomic rename that keeps the mtime is detected too.
func (sc *sidecar) validFor(key string, fi os.FileInfo) bool {
	if sc == nil || sc.Key != key {
		return false
	}
	if sc.DirMarker {
		return fi.IsDir()
	}
	if !fi.Mode().IsRegular() || fi.Size() != sc.Size || fi.ModTime().UnixNano() != sc.MTime {
		return false
	}
	if dev, ino, ok := fileID(fi); ok && (dev != sc.Dev || ino != sc.Ino) {
		return false
	}
	return true
}

func keyHash(key string) string {
	sum := sha256.Sum256([]byte(key))
	return hex.EncodeToString(sum[:])
}

func readSidecar(path string) (*sidecar, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var sc sidecar
	if err := json.Unmarshal(data, &sc); err != nil {
		return nil, err
	}
	return &sc, nil
}

func writeJSONAtomic(path string, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	_, err = AtomicWriteFile(path, bytes.NewReader(data))
	return err
}

// contentTypeForKey guesses a content type from the key's extension.
func contentTypeForKey(key string) string {
	if ext := filepath.Ext(key); ext != "" {
		if ct := mime.TypeByExtension(ext); ct != "" {
			return ct
		}
	}
	return DefaultFileContentType
}

// normalizeMeta returns a copy of m with lower-cased user-meta names and
// checksum algorithms, deep-copied maps.
func normalizeMeta(m ObjectMeta) ObjectMeta {
	out := m
	out.UserMeta = nil
	out.Checksums = nil
	if len(m.UserMeta) > 0 {
		out.UserMeta = make(map[string]string, len(m.UserMeta))
		for k, v := range m.UserMeta {
			out.UserMeta[strings.ToLower(k)] = v
		}
	}
	if len(m.Checksums) > 0 {
		out.Checksums = make(map[string]string, len(m.Checksums))
		for k, v := range m.Checksums {
			out.Checksums[strings.ToLower(k)] = v
		}
	}
	return out
}

func isNotDir(err error) bool {
	return errors.Is(err, syscall.ENOTDIR)
}

func isNotExist(err error) bool {
	return errors.Is(err, os.ErrNotExist) || isNotDir(err)
}

// ---- checksums ----

// NewChecksumHash returns a hash for an S3 checksum algorithm name
// (case-insensitive: crc32, crc32c, sha1, sha256, crc64nvme). Sum() yields the
// raw big-endian value; S3 transmits base64(Sum()).
func NewChecksumHash(algo string) (hash.Hash, error) {
	switch strings.ToLower(algo) {
	case ChecksumCRC32:
		return crc32.NewIEEE(), nil
	case ChecksumCRC32C:
		return crc32.New(crc32.MakeTable(crc32.Castagnoli)), nil
	case ChecksumSHA1:
		return sha1.New(), nil
	case ChecksumSHA256:
		return sha256.New(), nil
	case ChecksumCRC64NVME:
		return crc64.New(crc64NVMETable), nil
	}
	return nil, fmt.Errorf("%w: %q", ErrInvalidChecksumAlgorithm, algo)
}

// hashSet computes MD5 plus any number of S3 checksums in one pass.
type hashSet struct {
	md5    hash.Hash
	algos  []string
	hashes []hash.Hash
	w      io.Writer
}

func newHashSet(algos []string) (*hashSet, error) {
	hs := &hashSet{md5: md5.New()}
	writers := []io.Writer{hs.md5}
	seen := map[string]bool{}
	for _, a := range algos {
		a = strings.ToLower(a)
		if a == "" || seen[a] {
			continue
		}
		seen[a] = true
		h, err := NewChecksumHash(a)
		if err != nil {
			return nil, err
		}
		hs.algos = append(hs.algos, a)
		hs.hashes = append(hs.hashes, h)
		writers = append(writers, h)
	}
	hs.w = io.MultiWriter(writers...)
	return hs, nil
}

func (hs *hashSet) Write(p []byte) (int, error) { return hs.w.Write(p) }

func (hs *hashSet) md5Hex() string { return hex.EncodeToString(hs.md5.Sum(nil)) }

func (hs *hashSet) checksums() map[string]string {
	if len(hs.algos) == 0 {
		return nil
	}
	out := make(map[string]string, len(hs.algos))
	for i, a := range hs.algos {
		out[a] = base64.StdEncoding.EncodeToString(hs.hashes[i].Sum(nil))
	}
	return out
}

// checksumAlgos returns the sorted algorithm names present in m.
func checksumAlgos(m map[string]string) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, strings.ToLower(k))
	}
	sort.Strings(out)
	return out
}

// finalizeChecksums verifies supplied values against computed ones and merges
// values reported by the reader. Returns the stored checksum map.
func finalizeChecksums(supplied, computed map[string]string, r io.Reader) (map[string]string, error) {
	out := map[string]string{}
	for k, v := range computed {
		out[k] = v
	}
	for k, v := range supplied {
		k = strings.ToLower(k)
		if v == "" {
			continue
		}
		if c, ok := computed[k]; ok && c != v {
			return nil, fmt.Errorf("%w: %s", ErrBadDigest, k)
		}
		out[k] = v
	}
	if rep, ok := r.(ChecksumReporter); ok {
		for k, v := range rep.Checksums() {
			k = strings.ToLower(k)
			if v == "" {
				continue
			}
			if c, ok := computed[k]; ok && c != v {
				return nil, fmt.Errorf("%w: %s", ErrBadDigest, k)
			}
			out[k] = v
		}
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}
