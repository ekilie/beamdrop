package storage

import (
	"bytes"
	"crypto/md5"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"hash/crc64"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func multipartETag(parts ...[]byte) string {
	h := md5.New()
	for _, p := range parts {
		s := md5.Sum(p)
		h.Write(s[:])
	}
	return fmt.Sprintf("%s-%d", hex.EncodeToString(h.Sum(nil)), len(parts))
}

func putPart(t *testing.T, s *S3Store, u *Upload, n int, data []byte) *Part {
	t.Helper()
	p, err := s.PutPart(u.ID, u.Bucket, u.Key, n, bytes.NewReader(data), nil)
	if err != nil {
		t.Fatalf("PutPart(%d): %v", n, err)
	}
	return p
}

func TestMultipart_Basic(t *testing.T) {
	s, _ := newTestStore(t)
	s.MinPartSize = 4
	u, err := s.CreateUpload(tb, "big/file.bin", ObjectMeta{ContentType: "app/x", UserMeta: map[string]string{"A": "1"}}, "")
	if err != nil {
		t.Fatal(err)
	}
	if !validUploadID(u.ID) {
		t.Fatalf("bad id %q", u.ID)
	}
	d1, d2, d3 := []byte("part-one"), []byte("part-two"), []byte("3")
	p1 := putPart(t, s, u, 1, d1)
	p2 := putPart(t, s, u, 2, d2)
	putPart(t, s, u, 3, d3)
	if p1.ETag != md5hex(d1) || p2.Size != int64(len(d2)) {
		t.Fatalf("part %+v", p1)
	}
	obj, err := s.Complete(u.ID, tb, "big/file.bin", []CompletePart{{1, `"` + p1.ETag + `"`}, {2, p2.ETag}, {3, md5hex(d3)}})
	if err != nil {
		t.Fatal(err)
	}
	if obj.ETag != multipartETag(d1, d2, d3) || obj.Size != 17 || obj.Meta.ContentType != "app/x" || obj.Meta.UserMeta["a"] != "1" {
		t.Fatalf("complete %+v", obj)
	}
	body, st := readObject(t, s, "big/file.bin")
	if body != "part-onepart-two3" || st.ETag != obj.ETag {
		t.Fatalf("assembled %q %+v", body, st)
	}
	if _, err := os.Stat(s.uploadDir(u.ID)); !os.IsNotExist(err) {
		t.Fatal("upload dir not removed")
	}
	if _, err := s.Complete(u.ID, tb, "big/file.bin", []CompletePart{{1, p1.ETag}}); !errors.Is(err, ErrNoSuchUpload) {
		t.Fatalf("second complete: %v", err)
	}
}

func TestMultipart_MinPartSize5MiB(t *testing.T) {
	s, _ := newTestStore(t)
	u, _ := s.CreateUpload(tb, "k", ObjectMeta{}, "")
	small := bytes.Repeat([]byte("s"), 1024)
	big := bytes.Repeat([]byte("b"), 5<<20)
	putPart(t, s, u, 1, small)
	putPart(t, s, u, 2, small)
	if _, err := s.Complete(u.ID, tb, "k", []CompletePart{{1, md5hex(small)}, {2, md5hex(small)}}); !errors.Is(err, ErrEntityTooSmall) {
		t.Fatalf("too small: %v", err)
	}
	putPart(t, s, u, 1, big)
	obj, err := s.Complete(u.ID, tb, "k", []CompletePart{{1, md5hex(big)}, {2, md5hex(small)}})
	if err != nil {
		t.Fatal(err)
	}
	if obj.Size != int64(len(big)+len(small)) || obj.ETag != multipartETag(big, small) {
		t.Fatalf("obj %+v", obj)
	}
	// A single small part is fine.
	u2, _ := s.CreateUpload(tb, "k2", ObjectMeta{}, "")
	putPart(t, s, u2, 1, small)
	if _, err := s.Complete(u2.ID, tb, "k2", []CompletePart{{1, md5hex(small)}}); err != nil {
		t.Fatal(err)
	}
}

func TestMultipart_Validation(t *testing.T) {
	s, _ := newTestStore(t)
	s.MinPartSize = 1
	u, _ := s.CreateUpload(tb, "v", ObjectMeta{}, "")
	for _, n := range []int{0, -1, 10001} {
		if _, err := s.PutPart(u.ID, tb, "v", n, strings.NewReader("x"), nil); !errors.Is(err, ErrInvalidPartNumber) {
			t.Errorf("part %d: %v", n, err)
		}
	}
	a, b := []byte("aaa"), []byte("bbb")
	putPart(t, s, u, 1, a)
	putPart(t, s, u, 3, b)
	putPart(t, s, u, 10000, b)
	cases := []struct {
		parts []CompletePart
		err   error
	}{
		{nil, ErrInvalidPart},
		{[]CompletePart{{3, md5hex(b)}, {1, md5hex(a)}}, ErrInvalidPartOrder},
		{[]CompletePart{{1, md5hex(a)}, {1, md5hex(a)}}, ErrInvalidPartOrder},
		{[]CompletePart{{1, md5hex(a)}, {2, md5hex(b)}}, ErrInvalidPart},
		{[]CompletePart{{1, md5hex(b)}}, ErrInvalidPart},
	}
	for i, c := range cases {
		if _, err := s.Complete(u.ID, tb, "v", c.parts); !errors.Is(err, c.err) {
			t.Errorf("case %d: %v, want %v", i, err, c.err)
		}
	}
	// Wrong key/bucket/id.
	if _, err := s.PutPart(u.ID, tb, "other", 1, strings.NewReader("x"), nil); !errors.Is(err, ErrNoSuchUpload) {
		t.Errorf("wrong key: %v", err)
	}
	if _, err := s.PutPart("../../etc", tb, "v", 1, strings.NewReader("x"), nil); !errors.Is(err, ErrNoSuchUpload) {
		t.Errorf("bad id: %v", err)
	}
	if _, _, _, err := s.ListParts(strings.Repeat("0", 64), tb, "v", 0, 0); !errors.Is(err, ErrNoSuchUpload) {
		t.Errorf("unknown id: %v", err)
	}
	// Gaps in part numbers are allowed.
	obj, err := s.Complete(u.ID, tb, "v", []CompletePart{{1, md5hex(a)}, {3, md5hex(b)}, {10000, md5hex(b)}})
	if err != nil || obj.ETag != multipartETag(a, b, b) {
		t.Fatalf("gaps: %v %+v", err, obj)
	}
	if _, err := s.CreateUpload(tb, "dir/", ObjectMeta{}, ""); !errors.Is(err, ErrMarkerHasContent) {
		t.Errorf("marker upload: %v", err)
	}
	if _, err := s.CreateUpload(tb, "x", ObjectMeta{}, "md5"); !errors.Is(err, ErrInvalidChecksumAlgorithm) {
		t.Errorf("bad algo: %v", err)
	}
}

func TestMultipart_ReuploadReplacesPart(t *testing.T) {
	s, _ := newTestStore(t)
	s.MinPartSize = 1
	u, _ := s.CreateUpload(tb, "r", ObjectMeta{}, "")
	old := putPart(t, s, u, 1, []byte("old"))
	putPart(t, s, u, 1, []byte("new-data"))
	parts, trunc, _, err := s.ListParts(u.ID, tb, "r", 0, 0)
	if err != nil || trunc || len(parts) != 1 || parts[0].Size != 8 {
		t.Fatalf("parts %v %v %+v", err, trunc, parts)
	}
	if _, err := s.Complete(u.ID, tb, "r", []CompletePart{{1, old.ETag}}); !errors.Is(err, ErrInvalidPart) {
		t.Fatalf("old etag accepted: %v", err)
	}
	obj, err := s.Complete(u.ID, tb, "r", []CompletePart{{1, md5hex([]byte("new-data"))}})
	if err != nil || obj.Size != 8 {
		t.Fatal(err)
	}
}

func TestMultipart_ListPartsAndUploads(t *testing.T) {
	s, _ := newTestStore(t)
	u, _ := s.CreateUpload(tb, "lp", ObjectMeta{}, "")
	for n := 1; n <= 5; n++ {
		putPart(t, s, u, n, []byte(fmt.Sprint(n)))
	}
	parts, trunc, up, err := s.ListParts(u.ID, tb, "lp", 0, 2)
	if err != nil || !trunc || len(parts) != 2 || parts[0].Number != 1 || up.Key != "lp" {
		t.Fatalf("page1 %v %v %+v", err, trunc, parts)
	}
	parts, trunc, _, _ = s.ListParts(u.ID, tb, "lp", 2, 2)
	if !trunc || parts[0].Number != 3 || parts[1].Number != 4 {
		t.Fatalf("page2 %+v", parts)
	}
	parts, trunc, _, _ = s.ListParts(u.ID, tb, "lp", 4, 2)
	if trunc || len(parts) != 1 || parts[0].Number != 5 {
		t.Fatalf("page3 %+v", parts)
	}

	var ids = map[string][]string{}
	for _, k := range []string{"b/1", "a/1", "a/2", "a/1"} {
		up, err := s.CreateUpload(tb, k, ObjectMeta{}, "")
		if err != nil {
			t.Fatal(err)
		}
		ids[k] = append(ids[k], up.ID)
	}
	all, trunc, err := s.ListUploads(tb, "", "", "", 0)
	if err != nil || trunc || len(all) != 5 {
		t.Fatalf("all uploads %v %d", err, len(all))
	}
	for i := 1; i < len(all); i++ {
		if all[i-1].Key > all[i].Key || (all[i-1].Key == all[i].Key && all[i-1].ID > all[i].ID) {
			t.Fatal("uploads not sorted")
		}
	}
	pref, _, _ := s.ListUploads(tb, "a/", "", "", 0)
	if len(pref) != 3 {
		t.Fatalf("prefix: %d", len(pref))
	}
	// Paginate with markers.
	var got []string
	km, im := "", ""
	for {
		page, trunc, err := s.ListUploads(tb, "", km, im, 2)
		if err != nil {
			t.Fatal(err)
		}
		for _, p := range page {
			got = append(got, p.Key+"|"+p.ID)
		}
		if !trunc {
			break
		}
		km, im = page[len(page)-1].Key, page[len(page)-1].ID
	}
	if len(got) != 5 {
		t.Fatalf("paginated uploads: %v", got)
	}
	km1, _, _ := s.ListUploads(tb, "", "a/1", "", 0)
	if len(km1) != 3 { // a/2, b/1, lp
		t.Fatalf("key marker only: %d", len(km1))
	}
	if other, _, _ := s.ListUploads(tb, "zzz", "", "", 0); len(other) != 0 {
		t.Fatal("prefix filter")
	}

	// Abort.
	if err := s.Abort(u.ID, tb, "lp"); err != nil {
		t.Fatal(err)
	}
	if err := s.Abort(u.ID, tb, "lp"); !errors.Is(err, ErrNoSuchUpload) {
		t.Fatalf("double abort: %v", err)
	}
	if _, err := s.PutPart(u.ID, tb, "lp", 1, strings.NewReader("x"), nil); !errors.Is(err, ErrNoSuchUpload) {
		t.Fatalf("put after abort: %v", err)
	}
	if _, _, _, err := s.ListParts(u.ID, tb, "lp", 0, 0); !errors.Is(err, ErrNoSuchUpload) {
		t.Fatalf("list after abort: %v", err)
	}
}

func TestMultipart_SurvivesRestart(t *testing.T) {
	s, dir := newTestStore(t)
	s.MinPartSize = 1
	u, _ := s.CreateUpload(tb, "persist", ObjectMeta{ContentType: "x/y"}, "crc32")
	putPart(t, s, u, 1, []byte("hello "))
	putPart(t, s, u, 2, []byte("world"))

	s2 := NewS3Store(dir, nil)
	s2.MinPartSize = 1
	defer s2.locks.Close()
	parts, _, up, err := s2.ListParts(u.ID, tb, "persist", 0, 0)
	if err != nil || len(parts) != 2 || up.Meta.ContentType != "x/y" || up.ChecksumAlgorithm != "crc32" {
		t.Fatalf("after restart: %v %+v %+v", err, parts, up)
	}
	ups, _, _ := s2.ListUploads(tb, "", "", "", 0)
	if len(ups) != 1 {
		t.Fatal("upload not listed after restart")
	}
	obj, err := s2.Complete(u.ID, tb, "persist", []CompletePart{{1, parts[0].ETag}, {2, parts[1].ETag}})
	if err != nil {
		t.Fatal(err)
	}
	if body, _ := readObject(t, s2, "persist"); body != "hello world" || obj.Meta.ContentType != "x/y" {
		t.Fatalf("body %q", body)
	}

	// A part whose json no longer matches its data (crash mid re-upload) is treated as missing.
	u2, _ := s2.CreateUpload(tb, "torn", ObjectMeta{}, "")
	p := putPart(t, s2, u2, 1, []byte("abc"))
	os.WriteFile(filepath.Join(s2.uploadDir(u2.ID), partDataName(1)), []byte("abcd"), 0644)
	if _, err := s2.Complete(u2.ID, tb, "torn", []CompletePart{{1, p.ETag}}); !errors.Is(err, ErrInvalidPart) {
		t.Fatalf("torn part: %v", err)
	}
}

func TestMultipart_CompositeChecksum(t *testing.T) {
	s, _ := newTestStore(t)
	s.MinPartSize = 1
	d1, d2 := []byte("first part"), []byte("second")
	u, err := s.CreateUpload(tb, "ck", ObjectMeta{}, "CRC32")
	if err != nil || u.Meta.ChecksumType != ChecksumTypeComposite {
		t.Fatalf("%v %+v", err, u)
	}
	p1 := putPart(t, s, u, 1, d1)
	want1 := make([]byte, 4)
	c := crc32.ChecksumIEEE(d1)
	want1[0], want1[1], want1[2], want1[3] = byte(c>>24), byte(c>>16), byte(c>>8), byte(c)
	if p1.Checksums["crc32"] != base64.StdEncoding.EncodeToString(want1) {
		t.Fatalf("part checksum %+v", p1.Checksums)
	}
	// Supplied (wrong) part checksum is rejected.
	if _, err := s.PutPart(u.ID, tb, "ck", 2, bytes.NewReader(d2), map[string]string{"crc32": "AAAAAA=="}); !errors.Is(err, ErrBadDigest) {
		t.Fatalf("bad part checksum: %v", err)
	}
	p2 := putPart(t, s, u, 2, d2)
	obj, err := s.Complete(u.ID, tb, "ck", []CompletePart{{1, p1.ETag}, {2, p2.ETag}})
	if err != nil {
		t.Fatal(err)
	}
	r1, _ := base64.StdEncoding.DecodeString(p1.Checksums["crc32"])
	r2, _ := base64.StdEncoding.DecodeString(p2.Checksums["crc32"])
	cc := crc32.ChecksumIEEE(append(r1, r2...))
	comp := base64.StdEncoding.EncodeToString([]byte{byte(cc >> 24), byte(cc >> 16), byte(cc >> 8), byte(cc)}) + "-2"
	if obj.Meta.Checksums["crc32"] != comp || obj.Meta.ChecksumType != ChecksumTypeComposite {
		t.Fatalf("composite %+v, want %s", obj.Meta, comp)
	}

	// FULL_OBJECT crc64nvme.
	u2, _ := s.CreateUpload(tb, "full", ObjectMeta{}, "crc64nvme")
	if u2.Meta.ChecksumType != ChecksumTypeFullObject {
		t.Fatal("crc64nvme must default to FULL_OBJECT")
	}
	q1, q2 := putPart(t, s, u2, 1, d1), putPart(t, s, u2, 2, d2)
	obj, err = s.Complete(u2.ID, tb, "full", []CompletePart{{1, q1.ETag}, {2, q2.ETag}})
	if err != nil {
		t.Fatal(err)
	}
	h := crc64.New(crc64.MakeTable(0x9a6c9329ac4bc9b5))
	h.Write(append(append([]byte{}, d1...), d2...))
	if obj.Meta.Checksums["crc64nvme"] != base64.StdEncoding.EncodeToString(h.Sum(nil)) {
		t.Fatalf("full object checksum %+v", obj.Meta.Checksums)
	}
	if _, err := s.CreateUpload(tb, "x", ObjectMeta{ChecksumType: ChecksumTypeComposite}, "crc64nvme"); err == nil {
		t.Fatal("composite crc64nvme accepted")
	}
}

func TestMultipart_CleanupStale(t *testing.T) {
	s, _ := newTestStore(t)
	fresh, _ := s.CreateUpload(tb, "fresh", ObjectMeta{}, "")
	stale, _ := s.CreateUpload(tb, "stale", ObjectMeta{}, "")
	putPart(t, s, stale, 1, []byte("x"))
	old := time.Now().Add(-8 * 24 * time.Hour)
	ageUpload := func(u *Upload) {
		u.Initiated = old
		data, _ := json.Marshal(u)
		os.WriteFile(filepath.Join(s.uploadDir(u.ID), "upload.json"), data, 0644)
		filepath.WalkDir(s.uploadDir(u.ID), func(p string, _ os.DirEntry, _ error) error {
			return os.Chtimes(p, old, old)
		})
	}
	// Age the stale upload: no activity for 8 days.
	ageUpload(stale)
	// Initiated 8 days ago but a part arrived just now: still active.
	active, _ := s.CreateUpload(tb, "active", ObjectMeta{}, "")
	ageUpload(active)
	putPart(t, s, active, 2, []byte("y"))
	// Orphan dir without upload.json (crash during CreateUpload).
	orphan := filepath.Join(s.uploadsRoot, strings.Repeat("ab", 32))
	os.MkdirAll(orphan, 0755)
	os.Chtimes(orphan, old, old)

	if err := s.CleanupStaleUploads(0); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(s.uploadDir(stale.ID)); !os.IsNotExist(err) {
		t.Fatal("stale upload kept")
	}
	if _, err := os.Stat(orphan); !os.IsNotExist(err) {
		t.Fatal("orphan kept")
	}
	if _, _, _, err := s.ListParts(fresh.ID, tb, "fresh", 0, 0); err != nil {
		t.Fatalf("fresh upload removed: %v", err)
	}
	if _, _, _, err := s.ListParts(active.ID, tb, "active", 0, 0); err != nil {
		t.Fatalf("upload with recent parts removed: %v", err)
	}
}

func TestMultipart_ConcurrentParts(t *testing.T) {
	s, _ := newTestStore(t)
	s.MinPartSize = 1
	u, _ := s.CreateUpload(tb, "conc", ObjectMeta{}, "sha256")
	var wg sync.WaitGroup
	datas := make([][]byte, 20)
	for i := range datas {
		datas[i] = bytes.Repeat([]byte{byte('a' + i)}, 1000+i)
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			// Same part uploaded twice concurrently: one wins, consistent.
			for j := 0; j < 2; j++ {
				if _, err := s.PutPart(u.ID, tb, "conc", i+1, bytes.NewReader(datas[i]), nil); err != nil {
					t.Error(err)
				}
			}
		}(i)
	}
	wg.Wait()
	parts, _, _, err := s.ListParts(u.ID, tb, "conc", 0, 0)
	if err != nil || len(parts) != 20 {
		t.Fatalf("%v %d", err, len(parts))
	}
	var cps []CompletePart
	for _, p := range parts {
		cps = append(cps, CompletePart{p.Number, p.ETag})
	}
	obj, err := s.Complete(u.ID, tb, "conc", cps)
	if err != nil {
		t.Fatal(err)
	}
	if obj.ETag != multipartETag(datas...) {
		t.Fatal("etag mismatch")
	}
	f, _, unlock, _ := s.Open(tb, "conc")
	got, _ := io.ReadAll(f)
	f.Close()
	unlock()
	if !bytes.Equal(got, bytes.Join(datas, nil)) {
		t.Fatal("assembled content mismatch")
	}
}

func TestMultipart_CopyPart(t *testing.T) {
	s, _ := newTestStore(t)
	s.MinPartSize = 1
	mustPut(t, s, "src", "0123456789", ObjectMeta{})
	u, _ := s.CreateUpload(tb, "dst", ObjectMeta{}, "")
	p1, err := s.CopyPart(u.ID, tb, "dst", 1, tb, "src", 2, 5)
	if err != nil || p1.Size != 4 {
		t.Fatalf("%v %+v", err, p1)
	}
	p2, err := s.CopyPart(u.ID, tb, "dst", 2, tb, "src", -1, 0)
	if err != nil || p2.Size != 10 {
		t.Fatalf("%v %+v", err, p2)
	}
	if _, err := s.CopyPart(u.ID, tb, "dst", 3, tb, "src", 5, 10); !errors.Is(err, ErrInvalidRange) {
		t.Fatalf("range: %v", err)
	}
	s.Complete(u.ID, tb, "dst", []CompletePart{{1, p1.ETag}, {2, p2.ETag}})
	if body, _ := readObject(t, s, "dst"); body != "23450123456789" {
		t.Fatalf("body %q", body)
	}
}
