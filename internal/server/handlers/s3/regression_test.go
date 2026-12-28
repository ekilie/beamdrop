package s3

import (
	"encoding/xml"
	"fmt"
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
