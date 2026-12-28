package storage

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// TestS3Store_WriteAfterBucketRemovedDoesNotRecreate: a write whose bucket
// check passed before a concurrent DeleteBucket must not recreate the bucket
// directory when it creates its parent directories.
func TestS3Store_WriteAfterBucketRemovedDoesNotRecreate(t *testing.T) {
	s, dir := newTestStore(t)
	bucketDir, path, err := s.resolve(tb, "deep/nested/key")
	if err != nil {
		t.Fatal(err)
	}
	_, markerPath, err := s.resolve(tb, "folder/marker/")
	if err != nil {
		t.Fatal(err)
	}
	// The bucket goes away between resolve and the write (DeleteBucket race).
	if err := os.Remove(filepath.Join(dir, "buckets", tb)); err != nil {
		t.Fatal(err)
	}
	if aw, err := s.prepareWrite(bucketDir, path); !errors.Is(err, ErrBucketNotFound) {
		if aw != nil {
			aw.Abort()
		}
		t.Fatalf("prepareWrite: %v", err)
	}
	if _, err := s.putMarker(tb, "folder/marker/", bucketDir, markerPath, nil, ObjectMeta{}); !errors.Is(err, ErrBucketNotFound) {
		t.Fatalf("putMarker: %v", err)
	}
	if _, err := os.Stat(bucketDir); !os.IsNotExist(err) {
		t.Fatalf("bucket dir recreated: %v", err)
	}
}

// TestS3Store_PutRacingDeleteBucket: concurrent Puts and DeleteBucket never
// leave a deleted bucket's directory behind.
func TestS3Store_PutRacingDeleteBucket(t *testing.T) {
	s, _ := newTestStore(t)
	bm := s.Buckets()
	for i := 0; i < 50; i++ {
		var wg sync.WaitGroup
		for j := 0; j < 4; j++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if _, err := s.Put(tb, "a/b/c", strings.NewReader("x"), ObjectMeta{}); err == nil {
					s.Delete(tb, "a/b/c")
				}
			}()
		}
		var delErr error
		for k := 0; k < 20; k++ {
			if delErr = s.DeleteBucket(tb); delErr == nil {
				break
			}
		}
		wg.Wait()
		if delErr == nil && bm.BucketExists(tb) {
			t.Fatalf("iteration %d: bucket dir recreated after DeleteBucket", i)
		}
		if !bm.BucketExists(tb) {
			if err := bm.CreateBucket(tb); err != nil {
				t.Fatal(err)
			}
		} else {
			s.Delete(tb, "a/b/c")
		}
	}
}

// TestS3Store_DeleteBucketNotEmptyChangesNothing: emptiness is decided
// before any empty directory is removed.
func TestS3Store_DeleteBucketNotEmptyChangesNothing(t *testing.T) {
	s, dir := newTestStore(t)
	bdir := filepath.Join(dir, "buckets", tb)
	empty := filepath.Join(bdir, "empty", "sub")
	os.MkdirAll(empty, 0755)
	// A file that is not an object (e.g. an in-flight write's temp file).
	os.MkdirAll(filepath.Join(bdir, "x", "y"), 0755)
	os.WriteFile(filepath.Join(bdir, "x", "y", TempFilePrefix+"123"), []byte("partial"), 0644)

	if err := s.DeleteBucket(tb); !errors.Is(err, ErrBucketNotEmpty) {
		t.Fatalf("DeleteBucket: %v", err)
	}
	if _, err := os.Stat(empty); err != nil {
		t.Fatalf("empty directory removed although the bucket is not empty: %v", err)
	}
}

// TestS3Store_SidecarDetectsSameSizeRename: replacing a file by an atomic
// rename with the same size and mtime invalidates its sidecar (inode check).
func TestS3Store_SidecarDetectsSameSizeRename(t *testing.T) {
	if fi, err := os.Stat("."); err != nil {
		t.Fatal(err)
	} else if _, _, ok := fileID(fi); !ok {
		t.Skip("no inode information on this platform")
	}
	s, dir := newTestStore(t)
	mustPut(t, s, "doc.txt", "aaaa", ObjectMeta{ContentType: "x/y", UserMeta: map[string]string{"k": "v"}})
	p := filepath.Join(dir, "buckets", tb, "doc.txt")
	fi, err := os.Stat(p)
	if err != nil {
		t.Fatal(err)
	}
	tmp := filepath.Join(dir, "buckets", tb, "new.tmp")
	if err := os.WriteFile(tmp, []byte("bbbb"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(tmp, fi.ModTime(), fi.ModTime()); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tmp, p); err != nil {
		t.Fatal(err)
	}
	if fi2, _ := os.Stat(p); fi2.Size() != fi.Size() || !fi2.ModTime().Equal(fi.ModTime()) {
		t.Fatalf("test setup: size/mtime differ")
	}
	obj, err := s.Stat(tb, "doc.txt")
	if err != nil {
		t.Fatal(err)
	}
	if obj.ETag != md5hex([]byte("bbbb")) || obj.Meta.UserMeta != nil {
		t.Fatalf("stale sidecar used after rename: %+v", obj)
	}
}

// blockingReader returns one byte, then blocks until release is closed.
type blockingReader struct {
	started chan struct{}
	release chan struct{}
	sent    bool
}

func (r *blockingReader) Read(p []byte) (int, error) {
	if !r.sent {
		r.sent = true
		close(r.started)
		p[0] = 'x'
		return 1, nil
	}
	<-r.release
	return 0, io.EOF
}

// TestMultipart_AbortRacingPutPart: Abort during an in-flight UploadPart
// succeeds, the part then fails with ErrNoSuchUpload, and nothing is left in
// the uploads directory.
func TestMultipart_AbortRacingPutPart(t *testing.T) {
	s, _ := newTestStore(t)
	// Deterministic: abort while the part body is streaming.
	u, _ := s.CreateUpload(tb, "k", ObjectMeta{}, "")
	br := &blockingReader{started: make(chan struct{}), release: make(chan struct{})}
	errc := make(chan error, 1)
	go func() {
		_, err := s.PutPart(u.ID, tb, "k", 1, br, nil)
		errc <- err
	}()
	<-br.started
	if err := s.Abort(u.ID, tb, "k"); err != nil {
		t.Fatalf("Abort during UploadPart: %v", err)
	}
	close(br.release)
	if err := <-errc; !errors.Is(err, ErrNoSuchUpload) {
		t.Fatalf("PutPart after Abort: %v", err)
	}

	// Stress: parts starting around the Abort.
	for i := 0; i < 100; i++ {
		u, _ := s.CreateUpload(tb, "k", ObjectMeta{}, "")
		var wg sync.WaitGroup
		for n := 1; n <= 4; n++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_, err := s.PutPart(u.ID, tb, "k", n, bytes.NewReader([]byte("data")), nil)
				if err != nil && !errors.Is(err, ErrNoSuchUpload) {
					t.Errorf("PutPart: %v", err)
				}
			}()
		}
		if err := s.Abort(u.ID, tb, "k"); err != nil {
			t.Errorf("Abort: %v", err)
		}
		wg.Wait()
	}
	des, _ := os.ReadDir(s.uploadsRoot)
	if len(des) != 0 {
		names := []string{}
		for _, de := range des {
			names = append(names, de.Name())
		}
		t.Fatalf("orphans left in uploads dir: %v", names)
	}
}
