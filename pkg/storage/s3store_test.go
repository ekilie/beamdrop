package storage

import (
	"bytes"
	"crypto/md5"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

const tb = "test-bucket"

func newTestStore(t *testing.T) (*S3Store, string) {
	t.Helper()
	dir := t.TempDir()
	om := NewObjectManager(dir)
	t.Cleanup(om.LockManager.Close)
	bm := NewBucketManager(dir)
	if err := bm.EnsureBucketsDir(); err != nil {
		t.Fatal(err)
	}
	if err := bm.CreateBucket(tb); err != nil {
		t.Fatal(err)
	}
	return NewS3Store(dir, om), dir
}

func md5hex(b []byte) string {
	s := md5.Sum(b)
	return hex.EncodeToString(s[:])
}

func mustPut(t *testing.T, s *S3Store, key, body string, meta ObjectMeta) *S3Object {
	t.Helper()
	obj, err := s.Put(tb, key, strings.NewReader(body), meta)
	if err != nil {
		t.Fatalf("Put(%q): %v", key, err)
	}
	return obj
}

func readObject(t *testing.T, s *S3Store, key string) (string, *S3Object) {
	t.Helper()
	f, obj, unlock, err := s.Open(tb, key)
	if err != nil {
		t.Fatalf("Open(%q): %v", key, err)
	}
	defer unlock()
	defer f.Close()
	b, err := io.ReadAll(f)
	if err != nil {
		t.Fatal(err)
	}
	return string(b), obj
}

func TestS3Store_PutStatOpen(t *testing.T) {
	s, _ := newTestStore(t)
	meta := ObjectMeta{
		ContentType:        "text/x-custom",
		ContentDisposition: "attachment",
		CacheControl:       "max-age=60",
		UserMeta:           map[string]string{"Foo": "bar", "x-Y": "z"},
	}
	obj := mustPut(t, s, "dir/hello world+%ü.txt", "hello", meta)
	if obj.ETag != md5hex([]byte("hello")) || obj.Size != 5 {
		t.Fatalf("bad put result %+v", obj)
	}
	st, err := s.Stat(tb, "dir/hello world+%ü.txt")
	if err != nil {
		t.Fatal(err)
	}
	if st.ETag != obj.ETag || st.Meta.ContentType != "text/x-custom" || st.Meta.CacheControl != "max-age=60" ||
		st.Meta.UserMeta["foo"] != "bar" || st.Meta.UserMeta["x-y"] != "z" || st.Meta.StorageClass != "STANDARD" {
		t.Fatalf("bad stat %+v", st)
	}
	if !st.LastModified.Equal(obj.LastModified) {
		t.Fatalf("lastmodified mismatch")
	}
	body, o2 := readObject(t, s, "dir/hello world+%ü.txt")
	if body != "hello" || o2.ETag != obj.ETag {
		t.Fatalf("open: %q %+v", body, o2)
	}

	// Default content type.
	o := mustPut(t, s, "noct", "x", ObjectMeta{})
	if o.Meta.ContentType != DefaultS3ContentType {
		t.Fatalf("default content type %q", o.Meta.ContentType)
	}
	// Zero byte object.
	o = mustPut(t, s, "empty", "", ObjectMeta{})
	if o.Size != 0 || o.ETag != emptyMD5 {
		t.Fatalf("empty object %+v", o)
	}
	// Overwrite replaces data and metadata.
	mustPut(t, s, "noct", "second", ObjectMeta{ContentType: "a/b"})
	body, o2 = readObject(t, s, "noct")
	if body != "second" || o2.Meta.ContentType != "a/b" || o2.ETag != md5hex([]byte("second")) {
		t.Fatalf("overwrite: %q %+v", body, o2)
	}
}

func TestS3Store_Errors(t *testing.T) {
	s, _ := newTestStore(t)
	if _, err := s.Stat(tb, "missing"); !errors.Is(err, ErrObjectNotFound) {
		t.Fatalf("stat missing: %v", err)
	}
	if _, _, _, err := s.Open(tb, "missing"); !errors.Is(err, ErrObjectNotFound) {
		t.Fatalf("open missing: %v", err)
	}
	if _, err := s.Put("no-such-bucket", "k", strings.NewReader(""), ObjectMeta{}); !errors.Is(err, ErrBucketNotFound) {
		t.Fatalf("put no bucket: %v", err)
	}
	if _, err := s.Put(tb, "a/../b", strings.NewReader(""), ObjectMeta{}); !errors.Is(err, ErrInvalidKey) {
		t.Fatalf("put bad key: %v", err)
	}
	if err := s.Delete("no-such-bucket", "k"); !errors.Is(err, ErrBucketNotFound) {
		t.Fatalf("delete no bucket: %v", err)
	}
	if _, err := s.List("no-such-bucket", ListParams{}); !errors.Is(err, ErrBucketNotFound) {
		t.Fatalf("list no bucket: %v", err)
	}
	// Directory implicitly created by a nested key is not an object.
	mustPut(t, s, "p/q", "x", ObjectMeta{})
	if _, err := s.Stat(tb, "p"); !errors.Is(err, ErrObjectNotFound) {
		t.Fatalf("stat dir: %v", err)
	}
	if _, err := s.Stat(tb, "p/"); !errors.Is(err, ErrObjectNotFound) {
		t.Fatalf("stat implicit marker: %v", err)
	}
	if _, err := s.Stat(tb, "p/q/r"); !errors.Is(err, ErrObjectNotFound) {
		t.Fatalf("stat under file: %v", err)
	}
}

func TestS3Store_FallbackMetadata(t *testing.T) {
	s, dir := newTestStore(t)
	bdir := filepath.Join(dir, "buckets", tb)
	p := filepath.Join(bdir, "web", "notes.txt")
	os.MkdirAll(filepath.Dir(p), 0755)
	os.WriteFile(p, []byte("from web ui"), 0644)

	obj, err := s.Stat(tb, "web/notes.txt")
	if err != nil {
		t.Fatal(err)
	}
	if obj.ETag != md5hex([]byte("from web ui")) || !strings.HasPrefix(obj.Meta.ContentType, "text/plain") {
		t.Fatalf("fallback %+v", obj)
	}
	if _, err := os.Stat(s.metaPath(tb, "web/notes.txt")); err != nil {
		t.Fatalf("fallback metadata not cached: %v", err)
	}
	// Unknown extension.
	os.WriteFile(filepath.Join(bdir, "blob"), []byte("x"), 0644)
	if o, _ := s.Stat(tb, "blob"); o.Meta.ContentType != DefaultFileContentType {
		t.Fatalf("unknown ext ct %q", o.Meta.ContentType)
	}

	// Put via S3, then modify via the filesystem: user metadata must be dropped.
	mustPut(t, s, "doc.json", "{}", ObjectMeta{ContentType: "x/y", UserMeta: map[string]string{"a": "b"}})
	os.WriteFile(filepath.Join(bdir, "doc.json"), []byte(`{"changed":true}`), 0644)
	obj, _ = s.Stat(tb, "doc.json")
	if obj.ETag != md5hex([]byte(`{"changed":true}`)) || obj.Meta.ContentType != "application/json" || obj.Meta.UserMeta != nil {
		t.Fatalf("stale sidecar used: %+v", obj)
	}

	// Same size, different mtime: still detected.
	mustPut(t, s, "same", "aaaa", ObjectMeta{ContentType: "x/y"})
	os.WriteFile(filepath.Join(bdir, "same"), []byte("bbbb"), 0644)
	future := time.Now().Add(time.Hour)
	os.Chtimes(filepath.Join(bdir, "same"), future, future)
	obj, _ = s.Stat(tb, "same")
	if obj.ETag != md5hex([]byte("bbbb")) || obj.Meta.ContentType == "x/y" {
		t.Fatalf("mtime change not detected: %+v", obj)
	}

	// Overwrite through the /api/v1 ObjectManager.
	om := NewObjectManager(dir)
	defer om.LockManager.Close()
	mustPut(t, s, "api", "one", ObjectMeta{ContentType: "x/y"})
	time.Sleep(10 * time.Millisecond)
	if _, err := om.PutObject(tb, "api", strings.NewReader("two!")); err != nil {
		t.Fatal(err)
	}
	body, obj := readObject(t, s, "api")
	if body != "two!" || obj.ETag != md5hex([]byte("two!")) {
		t.Fatalf("api overwrite: %q %+v", body, obj)
	}
}

func TestS3Store_LazyMD5Limit(t *testing.T) {
	s, dir := newTestStore(t)
	s.LazyMD5Limit = 4
	p := filepath.Join(dir, "buckets", tb, "big.bin")
	os.WriteFile(p, []byte("0123456789"), 0644)
	o1, err := s.Stat(tb, "big.bin")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(o1.ETag, "-1") || o1.ETag == md5hex([]byte("0123456789")) {
		t.Fatalf("expected synthetic etag, got %q", o1.ETag)
	}
	os.Remove(s.metaPath(tb, "big.bin"))
	o2, _ := s.Stat(tb, "big.bin")
	if o1.ETag != o2.ETag {
		t.Fatal("synthetic etag not stable")
	}
}

func TestS3Store_DirMarkers(t *testing.T) {
	s, _ := newTestStore(t)
	o := mustPut(t, s, "folder/", "", ObjectMeta{})
	if !o.DirMarker || o.Size != 0 || o.ETag != emptyMD5 {
		t.Fatalf("marker %+v", o)
	}
	body, obj := readObject(t, s, "folder/")
	if body != "" || !obj.DirMarker {
		t.Fatalf("open marker %q %+v", body, obj)
	}
	if _, err := s.Put(tb, "folder2/", strings.NewReader("data"), ObjectMeta{}); !errors.Is(err, ErrMarkerHasContent) {
		t.Fatalf("marker with content: %v", err)
	}
	mustPut(t, s, "folder/file", "x", ObjectMeta{})
	if _, err := s.Stat(tb, "folder"); !errors.Is(err, ErrObjectNotFound) {
		t.Fatalf("stat folder without slash: %v", err)
	}
	// Deleting the child keeps the marker directory.
	if err := s.Delete(tb, "folder/file"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Stat(tb, "folder/"); err != nil {
		t.Fatalf("marker gone after child delete: %v", err)
	}
	// Marker for an existing implicit directory.
	mustPut(t, s, "x/y/z", "1", ObjectMeta{})
	mustPut(t, s, "x/y/", "", ObjectMeta{})
	page, _ := s.List(tb, ListParams{Prefix: "x/"})
	if keys := objKeys(page); strings.Join(keys, ",") != "x/y/,x/y/z" {
		t.Fatalf("list %v", keys)
	}
	if err := s.Delete(tb, "x/y/"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Stat(tb, "x/y/z"); err != nil {
		t.Fatalf("deleting marker removed child: %v", err)
	}
	if _, err := s.Stat(tb, "x/y/"); !errors.Is(err, ErrObjectNotFound) {
		t.Fatalf("marker still there: %v", err)
	}
}

func TestS3Store_KeyConflicts(t *testing.T) {
	s, _ := newTestStore(t)
	mustPut(t, s, "a", "file", ObjectMeta{})
	for _, k := range []string{"a/b", "a/b/c", "a/"} {
		if _, err := s.Put(tb, k, strings.NewReader(""), ObjectMeta{}); !errors.Is(err, ErrKeyConflict) {
			t.Errorf("Put(%q) = %v, want ErrKeyConflict", k, err)
		}
	}
	mustPut(t, s, "c/d", "x", ObjectMeta{})
	if _, err := s.Put(tb, "c", strings.NewReader("y"), ObjectMeta{}); !errors.Is(err, ErrKeyConflict) {
		t.Errorf("Put(c) = %v", err)
	}
	if _, err := s.CreateUpload(tb, "c", ObjectMeta{}, ""); !errors.Is(err, ErrKeyConflict) {
		t.Errorf("CreateUpload(c) = %v", err)
	}
	if body, _ := readObject(t, s, "a"); body != "file" {
		t.Fatal("conflicting put damaged object")
	}
}

func TestS3Store_Delete(t *testing.T) {
	s, dir := newTestStore(t)
	bdir := filepath.Join(dir, "buckets", tb)
	if err := s.Delete(tb, "missing"); err != nil {
		t.Fatalf("delete missing: %v", err)
	}
	if err := s.Delete(tb, "missing/deep/key"); err != nil {
		t.Fatalf("delete missing deep: %v", err)
	}
	mustPut(t, s, "deep/a/b/c", "x", ObjectMeta{})
	mustPut(t, s, "deep/keep", "y", ObjectMeta{})
	if err := s.Delete(tb, "deep/a/b/c"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(bdir, "deep", "a")); !os.IsNotExist(err) {
		t.Fatal("empty parents not pruned")
	}
	if _, err := os.Stat(s.metaPath(tb, "deep/a/b/c")); !os.IsNotExist(err) {
		t.Fatal("sidecar not removed")
	}
	if err := s.Delete(tb, "deep/keep"); err != nil {
		t.Fatal(err)
	}
	if entries, _ := os.ReadDir(bdir); len(entries) != 0 {
		t.Fatalf("bucket not empty after deletes: %v", entries)
	}
	if err := s.Delete(tb, "deep/keep"); err != nil {
		t.Fatalf("second delete: %v", err)
	}
	// "a" is a directory of other objects: deleting key "a" is a no-op.
	mustPut(t, s, "dir/x", "1", ObjectMeta{})
	if err := s.Delete(tb, "dir"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Stat(tb, "dir/x"); err != nil {
		t.Fatal("delete of prefix removed child")
	}
}

func TestS3Store_Copy(t *testing.T) {
	s, _ := newTestStore(t)
	bm := s.Buckets()
	if err := bm.CreateBucket("other-bucket"); err != nil {
		t.Fatal(err)
	}
	src := mustPut(t, s, "src.txt", "copy me", ObjectMeta{ContentType: "text/a", UserMeta: map[string]string{"k": "v"},
		Checksums: map[string]string{"crc32": ""}})
	if src.Meta.Checksums["crc32"] == "" {
		t.Fatal("checksum not computed")
	}
	dst, err := s.Copy(tb, "src.txt", tb, "dst/copy.txt", nil)
	if err != nil {
		t.Fatal(err)
	}
	if dst.ETag != src.ETag || dst.Meta.ContentType != "text/a" || dst.Meta.UserMeta["k"] != "v" ||
		dst.Meta.Checksums["crc32"] != src.Meta.Checksums["crc32"] {
		t.Fatalf("copy meta %+v", dst)
	}
	if body, _ := readObject(t, s, "dst/copy.txt"); body != "copy me" {
		t.Fatal("copy body")
	}
	// Replace metadata across buckets.
	dst, err = s.Copy(tb, "src.txt", "other-bucket", "x", &ObjectMeta{ContentType: "text/b"})
	if err != nil {
		t.Fatal(err)
	}
	if dst.Meta.ContentType != "text/b" || dst.Meta.UserMeta != nil || dst.ETag != src.ETag {
		t.Fatalf("replace meta %+v", dst)
	}
	// Copy to self.
	if _, err := s.Copy(tb, "src.txt", tb, "src.txt", nil); !errors.Is(err, ErrCopyToSelf) {
		t.Fatalf("self copy: %v", err)
	}
	time.Sleep(5 * time.Millisecond)
	self, err := s.Copy(tb, "src.txt", tb, "src.txt", &ObjectMeta{ContentType: "text/c", UserMeta: map[string]string{"n": "1"}})
	if err != nil {
		t.Fatal(err)
	}
	if self.ETag != src.ETag || self.Meta.ContentType != "text/c" || self.Meta.UserMeta["n"] != "1" ||
		!self.LastModified.After(src.LastModified) || self.Meta.Checksums["crc32"] != src.Meta.Checksums["crc32"] {
		t.Fatalf("self replace %+v", self)
	}
	st, _ := s.Stat(tb, "src.txt")
	if st.Meta.ContentType != "text/c" {
		t.Fatal("self replace not persisted")
	}
	// Errors.
	if _, err := s.Copy(tb, "missing", tb, "y", nil); !errors.Is(err, ErrObjectNotFound) {
		t.Fatalf("copy missing: %v", err)
	}
	if _, err := s.Copy(tb, "src.txt", "nope-bucket", "y", nil); !errors.Is(err, ErrBucketNotFound) {
		t.Fatalf("copy to missing bucket: %v", err)
	}
	// Marker copy.
	mustPut(t, s, "m/", "", ObjectMeta{})
	if o, err := s.Copy(tb, "m/", tb, "m2/", nil); err != nil || !o.DirMarker {
		t.Fatalf("marker copy %v %+v", err, o)
	}
}

type reporterReader struct {
	io.Reader
	sums map[string]string
}

func (r *reporterReader) Checksums() map[string]string { return r.sums }

func TestS3Store_Checksums(t *testing.T) {
	s, _ := newTestStore(t)
	data := []byte("123456789")
	want := map[string]string{
		"crc32":     "y/Q5Jg==",     // cbf43926
		"crc32c":    "4waSgw==",     // e3069283
		"crc64nvme": "rosUhgp5mIg=", // ae8b14860a799888
	}
	for algo, b64 := range want {
		o, err := s.Put(tb, "c-"+algo, bytes.NewReader(data), ObjectMeta{Checksums: map[string]string{strings.ToUpper(algo): ""}})
		if err != nil {
			t.Fatal(err)
		}
		if o.Meta.Checksums[algo] != b64 || o.Meta.ChecksumType != ChecksumTypeFullObject {
			t.Errorf("%s = %q, want %q", algo, o.Meta.Checksums[algo], b64)
		}
	}
	// Mismatch aborts the write.
	_, err := s.Put(tb, "bad", bytes.NewReader(data), ObjectMeta{Checksums: map[string]string{"crc32": "AAAAAA=="}})
	if !errors.Is(err, ErrBadDigest) {
		t.Fatalf("bad digest: %v", err)
	}
	if _, err := s.Stat(tb, "bad"); !errors.Is(err, ErrObjectNotFound) {
		t.Fatal("object written despite bad digest")
	}
	// Reporter values are merged.
	r := &reporterReader{Reader: bytes.NewReader(data), sums: map[string]string{"SHA256": "abc"}}
	o, err := s.Put(tb, "rep", r, ObjectMeta{})
	if err != nil || o.Meta.Checksums["sha256"] != "abc" {
		t.Fatalf("reporter: %v %+v", err, o)
	}
	if _, err := s.Put(tb, "x", bytes.NewReader(data), ObjectMeta{Checksums: map[string]string{"md4": ""}}); !errors.Is(err, ErrInvalidChecksumAlgorithm) {
		t.Fatalf("bad algo: %v", err)
	}
}

func TestS3Store_ConcurrentPutSameKey(t *testing.T) {
	s, _ := newTestStore(t)
	const n = 20
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			body := strings.Repeat(fmt.Sprintf("writer-%02d|", i), 1000+i*37)
			if _, err := s.Put(tb, "hot/key", strings.NewReader(body), ObjectMeta{UserMeta: map[string]string{"writer": fmt.Sprint(i)}}); err != nil {
				t.Error(err)
			}
		}(i)
	}
	// Concurrent readers.
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			f, obj, unlock, err := s.Open(tb, "hot/key")
			if err != nil {
				return // may not exist yet
			}
			b, _ := io.ReadAll(f)
			f.Close()
			unlock()
			if md5hex(b) != obj.ETag {
				t.Errorf("reader saw inconsistent data/etag")
			}
		}()
	}
	wg.Wait()
	body, obj := readObject(t, s, "hot/key")
	if md5hex([]byte(body)) != obj.ETag || obj.Size != int64(len(body)) {
		t.Fatal("data and sidecar inconsistent")
	}
	w, _ := strconv.Atoi(obj.Meta.UserMeta["writer"])
	if !strings.HasPrefix(body, fmt.Sprintf("writer-%02d|", w)) {
		t.Fatalf("metadata from writer %d but body %q...", w, body[:12])
	}
}

func TestS3Store_ConcurrentPutDeletePrune(t *testing.T) {
	s, _ := newTestStore(t)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			for j := 0; j < 30; j++ {
				k := fmt.Sprintf("shared/sub/k%d-%d", i, j)
				if _, err := s.Put(tb, k, strings.NewReader("x"), ObjectMeta{}); err != nil {
					t.Errorf("put %s: %v", k, err)
					return
				}
				if err := s.Delete(tb, k); err != nil {
					t.Errorf("delete %s: %v", k, err)
					return
				}
			}
		}(i)
	}
	wg.Wait()
	page, _ := s.List(tb, ListParams{})
	if len(page.Objects) != 0 {
		t.Fatalf("leftover objects %v", objKeys(page))
	}
}

func TestS3Store_SymlinkEscape(t *testing.T) {
	s, dir := newTestStore(t)
	outside := t.TempDir()
	os.WriteFile(filepath.Join(outside, "secret"), []byte("s"), 0644)
	if err := os.Symlink(outside, filepath.Join(dir, "buckets", tb, "link")); err != nil {
		t.Skip("symlinks unsupported")
	}
	if _, err := s.Put(tb, "link/x", strings.NewReader("x"), ObjectMeta{}); !errors.Is(err, ErrPathEscape) {
		t.Fatalf("put through symlink: %v", err)
	}
	if _, err := s.Stat(tb, "link/secret"); !errors.Is(err, ErrPathEscape) {
		t.Fatalf("stat through symlink: %v", err)
	}
	if _, err := os.Stat(filepath.Join(outside, "x")); err == nil {
		t.Fatal("file written outside bucket")
	}
	page, _ := s.List(tb, ListParams{})
	if len(page.Objects) != 0 {
		t.Fatalf("symlink listed: %v", objKeys(page))
	}
}

func TestS3Store_DeleteBucket(t *testing.T) {
	s, dir := newTestStore(t)
	bm := s.Buckets()
	mustPut(t, s, "a/b", "x", ObjectMeta{})
	if err := s.DeleteBucket(tb); !errors.Is(err, ErrBucketNotEmpty) {
		t.Fatalf("non-empty: %v", err)
	}
	mustPut(t, s, "m/", "", ObjectMeta{})
	s.Delete(tb, "a/b")
	if err := s.DeleteBucket(tb); !errors.Is(err, ErrBucketNotEmpty) {
		t.Fatalf("marker-only bucket must be non-empty: %v", err)
	}
	s.Delete(tb, "m/")
	// Leftover empty dirs (e.g. from the web UI) do not count as objects.
	os.MkdirAll(filepath.Join(dir, "buckets", tb, "empty", "dirs"), 0755)
	up, _ := s.CreateUpload(tb, "pending", ObjectMeta{}, "")
	if err := s.DeleteBucket(tb); err != nil {
		t.Fatalf("delete empty: %v", err)
	}
	if bm.BucketExists(tb) {
		t.Fatal("bucket still exists")
	}
	if _, err := os.Stat(filepath.Join(dir, ".beamdrop", "s3", "meta", tb)); !os.IsNotExist(err) {
		t.Fatal("meta dir not removed")
	}
	if _, err := os.Stat(s.uploadDir(up.ID)); !os.IsNotExist(err) {
		t.Fatal("upload not removed")
	}
	if err := s.DeleteBucket(tb); !errors.Is(err, ErrBucketNotFound) {
		t.Fatalf("missing: %v", err)
	}

	// BucketManager.DeleteBucket (used by /api/v1) also drops the meta dir.
	bm.CreateBucket(tb)
	mustPut(t, s, "k", "v", ObjectMeta{})
	if err := bm.DeleteBucket(tb); !errors.Is(err, ErrBucketNotEmpty) {
		t.Fatalf("bm non-empty: %v", err)
	}
	s.Delete(tb, "k")
	mustPut(t, s, "k2", "v", ObjectMeta{})
	os.Remove(filepath.Join(dir, "buckets", tb, "k2")) // data gone, sidecar left
	if err := bm.DeleteBucket(tb); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, ".beamdrop", "s3", "meta", tb)); !os.IsNotExist(err) {
		t.Fatal("bm: meta dir not removed")
	}
}

func TestNewChecksumHashVectors(t *testing.T) {
	h, _ := NewChecksumHash("CRC32")
	h.Write([]byte("123456789"))
	if got := base64.StdEncoding.EncodeToString(h.Sum(nil)); got != "y/Q5Jg==" {
		t.Fatal(got)
	}
	if _, err := NewChecksumHash("nope"); err == nil {
		t.Fatal("expected error")
	}
}
