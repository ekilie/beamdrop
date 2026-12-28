package s3

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/ekilie/beamdrop/pkg/storage"
)

// doWithin runs do() but fails the test if the request does not finish in d.
func doWithin(t *testing.T, d time.Duration, g *Gateway, method, target string) *httptest.ResponseRecorder {
	t.Helper()
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		r := httptest.NewRequest(method, target, nil)
		r.Header.Set("Authorization", fakeAuth)
		w := httptest.NewRecorder()
		g.ServeHTTP(w, r)
		done <- w
	}()
	select {
	case w := <-done:
		return w
	case <-time.After(d):
		t.Fatalf("%s %s did not finish within %v", method, target, d)
		return nil
	}
}

type uploadsPage struct {
	IsTruncated        bool
	NextKeyMarker      string
	NextUploadIdMarker string
	Uploads            []struct{ Key, UploadId string } `xml:"Upload"`
	CommonPrefixes     []struct{ Prefix string }
}

// TestListMultipartUploadsTerminates: a key-marker equal to a common prefix
// holding more than one page of uploads used to loop forever.
func TestListMultipartUploadsTerminates(t *testing.T) {
	g := newTestGateway(t, Config{})
	mustStatus(t, do(t, g, "PUT", "/lpb", nil, nil), 200)
	for i := 0; i < storage.DefaultMaxKeys+1; i++ {
		if _, err := g.store.CreateUpload("lpb", fmt.Sprintf("a/k%04d", i), storage.ObjectMeta{}, ""); err != nil {
			t.Fatal(err)
		}
	}
	for _, k := range []string{"b", "c/1", "c/2"} {
		if _, err := g.store.CreateUpload("lpb", k, storage.ObjectMeta{}, ""); err != nil {
			t.Fatal(err)
		}
	}

	w := doWithin(t, 10*time.Second, g, "GET", "/lpb?uploads&delimiter=/&key-marker=a/")
	mustStatus(t, w, 200)
	var p uploadsPage
	if err := xml.Unmarshal(w.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	if p.IsTruncated || len(p.Uploads) != 1 || p.Uploads[0].Key != "b" ||
		len(p.CommonPrefixes) != 1 || p.CommonPrefixes[0].Prefix != "c/" {
		t.Fatalf("after a/: %+v", p)
	}

	// Paging one entry at a time visits a/, b, c/ and stops.
	var got []string
	marker, idMarker := "", ""
	for i := 0; ; i++ {
		if i > 5 {
			t.Fatalf("pagination did not end: %v", got)
		}
		w := doWithin(t, 10*time.Second, g, "GET", "/lpb?uploads&delimiter=/&max-uploads=1&key-marker="+marker+"&upload-id-marker="+idMarker)
		mustStatus(t, w, 200)
		var p uploadsPage
		if err := xml.Unmarshal(w.Body.Bytes(), &p); err != nil {
			t.Fatal(err)
		}
		for _, u := range p.Uploads {
			got = append(got, u.Key)
		}
		for _, cp := range p.CommonPrefixes {
			got = append(got, cp.Prefix)
		}
		if !p.IsTruncated {
			break
		}
		marker, idMarker = p.NextKeyMarker, p.NextUploadIdMarker
	}
	if fmt.Sprint(got) != "[a/ b c/]" {
		t.Fatalf("pages: %v", got)
	}
}

func createUpload(t *testing.T, g *Gateway, path string) string {
	t.Helper()
	w := do(t, g, "POST", path+"?uploads", nil, nil)
	mustStatus(t, w, 200)
	var r struct{ UploadId string }
	if err := xml.Unmarshal(w.Body.Bytes(), &r); err != nil || r.UploadId == "" {
		t.Fatalf("CreateMultipartUpload: %v %s", err, w.Body.String())
	}
	return r.UploadId
}

// TestUploadPartCountsTowardsQuota: multipart part data (kept under
// .beamdrop/s3/uploads) counts towards -max-storage, and a part that would
// take usage past the limit is rejected.
func TestUploadPartCountsTowardsQuota(t *testing.T) {
	const mib = 1 << 20
	g := newTestGateway(t, Config{MaxStorage: 3 * mib / 2})
	mustStatus(t, do(t, g, "PUT", "/qb1", nil, nil), 200)
	id := createUpload(t, g, "/qb1/big")
	part := func(n int) *httptest.ResponseRecorder {
		return do(t, g, "PUT", fmt.Sprintf("/qb1/big?partNumber=%d&uploadId=%s", n, id), bytes.NewReader(make([]byte, mib)), nil)
	}
	mustStatus(t, part(1), 200)
	for n := 2; n <= 3; n++ {
		w := part(n)
		if w.Code != http.StatusInsufficientStorage || errorCode(t, w) != "StorageFull" {
			t.Fatalf("part %d over quota: %d %s", n, w.Code, w.Body.String())
		}
	}
	u, err := storage.GetDirStorageUsage(g.sharedDir)
	if err != nil {
		t.Fatal(err)
	}
	if u.UsedBytes < mib {
		t.Fatalf("multipart parts not counted: used=%d", u.UsedBytes)
	}
}

// TestUploadPartMaxUploadSize: UploadPart is rejected as soon as the stored
// parts plus this part exceed MaxUploadSize (not only at Complete);
// re-uploading a part number replaces its size.
func TestUploadPartMaxUploadSize(t *testing.T) {
	g := newTestGateway(t, Config{MaxUploadSize: 10})
	g.store.MinPartSize = 1
	mustStatus(t, do(t, g, "PUT", "/mxb", nil, nil), 200)
	id := createUpload(t, g, "/mxb/obj")
	part := func(n int, size int) *httptest.ResponseRecorder {
		return do(t, g, "PUT", fmt.Sprintf("/mxb/obj?partNumber=%d&uploadId=%s", n, id), bytes.NewReader(make([]byte, size)), nil)
	}
	mustStatus(t, part(1, 6), 200)
	if w := part(2, 5); w.Code != 400 || errorCode(t, w) != "EntityTooLarge" {
		t.Fatalf("part 2 past limit: %d %s", w.Code, w.Body.String())
	}
	mustStatus(t, part(2, 4), 200)
	mustStatus(t, part(1, 6), 200) // replacing part 1 keeps the total at 10
	if w := part(1, 7); w.Code != 400 || errorCode(t, w) != "EntityTooLarge" {
		t.Fatalf("replacement past limit: %d %s", w.Code, w.Body.String())
	}
	if w := part(3, 0); w.Code != 200 {
		t.Fatalf("empty part at the limit: %d %s", w.Code, w.Body.String())
	}
	// UploadPartCopy is limited the same way.
	mustStatus(t, do(t, g, "PUT", "/mxb/src", bytes.NewReader(make([]byte, 3)), nil), 200)
	w := do(t, g, "PUT", fmt.Sprintf("/mxb/obj?partNumber=4&uploadId=%s", id), nil, map[string]string{"X-Amz-Copy-Source": "/mxb/src"})
	if w.Code != 400 || errorCode(t, w) != "EntityTooLarge" {
		t.Fatalf("copy part past limit: %d %s", w.Code, w.Body.String())
	}
}
