package storage

import (
	"errors"
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
)

func objKeys(p *ListPage) []string {
	out := []string{}
	for _, o := range p.Objects {
		out = append(out, o.Key)
	}
	return out
}

// refList is the brute-force reference: sort all keys, apply S3 rules.
func refList(all []string, p ListParams) *ListPage {
	keys := append([]string(nil), all...)
	sort.Strings(keys)
	max := p.MaxKeys
	if max <= 0 || max > DefaultMaxKeys {
		max = DefaultMaxKeys
	}
	page := &ListPage{Objects: []S3Object{}, CommonPrefixes: []string{}}
	count, lastCP := 0, ""
	for _, k := range keys {
		if !strings.HasPrefix(k, p.Prefix) || k <= p.StartAfter {
			continue
		}
		cp := ""
		if p.Delimiter != "" {
			if i := strings.Index(k[len(p.Prefix):], p.Delimiter); i >= 0 {
				cp = k[:len(p.Prefix)+i+len(p.Delimiter)]
			}
		}
		if cp != "" && (cp == lastCP || cp == p.StartAfter) {
			continue
		}
		if count == max {
			page.IsTruncated = true
			break
		}
		count++
		if cp != "" {
			page.CommonPrefixes = append(page.CommonPrefixes, cp)
			page.NextStartAfter = cp
			lastCP = cp
		} else {
			page.Objects = append(page.Objects, S3Object{Key: k})
			page.NextStartAfter = k
		}
	}
	return page
}

func comparePages(t *testing.T, ctx string, got, want *ListPage) {
	t.Helper()
	gk, wk := objKeys(got), objKeys(want)
	if !reflect.DeepEqual(gk, wk) || !reflect.DeepEqual(got.CommonPrefixes, want.CommonPrefixes) ||
		got.IsTruncated != want.IsTruncated || got.NextStartAfter != want.NextStartAfter {
		t.Fatalf("%s\n got: keys=%q cps=%q trunc=%v next=%q\nwant: keys=%q cps=%q trunc=%v next=%q",
			ctx, gk, got.CommonPrefixes, got.IsTruncated, got.NextStartAfter,
			wk, want.CommonPrefixes, want.IsTruncated, want.NextStartAfter)
	}
}

func TestS3List_ByteOrder(t *testing.T) {
	s, _ := newTestStore(t)
	for _, k := range []string{"a0", "a/b", "a.b", "a-b", "a b", "a+b", "a%b", "aü", "a/a/", "A"} {
		mustPut(t, s, k, "", ObjectMeta{})
	}
	page, err := s.List(tb, ListParams{})
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"A", "a b", "a%b", "a+b", "a-b", "a.b", "a/a/", "a/b", "a0", "aü"}
	if got := objKeys(page); !reflect.DeepEqual(got, want) {
		t.Fatalf("order\n got %q\nwant %q", got, want)
	}
	page, _ = s.List(tb, ListParams{Delimiter: "/"})
	if got := objKeys(page); !reflect.DeepEqual(got, []string{"A", "a b", "a%b", "a+b", "a-b", "a.b", "a0", "aü"}) ||
		!reflect.DeepEqual(page.CommonPrefixes, []string{"a/"}) {
		t.Fatalf("delimiter: %q %q", got, page.CommonPrefixes)
	}
	page, _ = s.List(tb, ListParams{MaxKeys: 0})
	if len(page.Objects) != 10 || page.IsTruncated {
		t.Fatal("max-keys 0 must mean default")
	}
	page, _ = s.List(tb, ListParams{MaxKeys: 3})
	if len(page.Objects) != 3 || !page.IsTruncated || page.NextStartAfter != "a%b" {
		t.Fatalf("max-keys 3: %+v", page)
	}
}

func TestS3List_IgnoresInternalFiles(t *testing.T) {
	s, dir := newTestStore(t)
	mustPut(t, s, "d/real", "x", ObjectMeta{})
	bdir := filepath.Join(dir, "buckets", tb)
	os.WriteFile(filepath.Join(bdir, "d", TempFilePrefix+"123"), []byte("partial"), 0644)
	os.MkdirAll(filepath.Join(bdir, ".beamdrop", "x"), 0755)
	os.WriteFile(filepath.Join(bdir, ".beamdrop", "x", "f"), []byte("x"), 0644)
	os.MkdirAll(filepath.Join(bdir, "emptydir", "nested"), 0755)
	page, _ := s.List(tb, ListParams{})
	if got := objKeys(page); !reflect.DeepEqual(got, []string{"d/real"}) {
		t.Fatalf("got %q", got)
	}
	page, _ = s.List(tb, ListParams{Delimiter: "/"})
	if !reflect.DeepEqual(page.CommonPrefixes, []string{"d/"}) {
		t.Fatalf("empty dir produced common prefix: %q", page.CommonPrefixes)
	}
}

var segAlphabet = []string{"a", "b", "a-b", "a.b", "a b", "a+b", "%", "%20", "ü", "日本", "z", "ab", "a0", "-", ".x", "~", "A"}

func randKey(r *rand.Rand) string {
	depth := 1 + r.Intn(4)
	segs := make([]string, depth)
	for i := range segs {
		segs[i] = segAlphabet[r.Intn(len(segAlphabet))]
	}
	k := strings.Join(segs, "/")
	if r.Intn(8) == 0 {
		k += "/"
	}
	return k
}

func randCut(r *rand.Rand, keys []string) string {
	if len(keys) == 0 || r.Intn(5) == 0 {
		return ""
	}
	k := keys[r.Intn(len(keys))]
	switch r.Intn(4) {
	case 0:
		return k
	case 1:
		return k + "\x01"
	default:
		return k[:r.Intn(len(k)+1)]
	}
}

func buildRandomBucket(t *testing.T, s *S3Store, r *rand.Rand, n int) []string {
	t.Helper()
	set := map[string]bool{}
	for i := 0; i < n; i++ {
		k := randKey(r)
		if set[k] {
			continue
		}
		body := k
		if strings.HasSuffix(k, "/") {
			body = ""
		}
		_, err := s.Put(tb, k, strings.NewReader(body), ObjectMeta{})
		if errors.Is(err, ErrKeyConflict) {
			continue
		}
		if err != nil {
			t.Fatalf("put %q: %v", k, err)
		}
		set[k] = true
	}
	keys := make([]string, 0, len(set))
	for k := range set {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func TestS3List_PropertyAgainstReference(t *testing.T) {
	delims := []string{"", "/", "-", "a", "b/", ".", "/a", "ü", " ", "%", "+"}
	for seed := int64(1); seed <= 12; seed++ {
		seed := seed
		t.Run(fmt.Sprint("seed", seed), func(t *testing.T) {
			r := rand.New(rand.NewSource(seed))
			s, _ := newTestStore(t)
			keys := buildRandomBucket(t, s, r, 40+r.Intn(160))
			for q := 0; q < 150; q++ {
				p := ListParams{
					Prefix:     randCut(r, keys),
					Delimiter:  delims[r.Intn(len(delims))],
					StartAfter: randCut(r, keys),
					MaxKeys:    []int{1, 2, 3, 5, 10, 1000, -1, 0}[r.Intn(8)],
				}
				got, err := s.List(tb, p)
				if err != nil {
					t.Fatal(err)
				}
				comparePages(t, fmt.Sprintf("params %+q", p), got, refList(keys, p))

				// Paginating with NextStartAfter yields the full listing.
				full := refList(keys, ListParams{Prefix: p.Prefix, Delimiter: p.Delimiter, StartAfter: p.StartAfter})
				var allObjs, allCPs []string
				pp := p
				if pp.MaxKeys <= 0 || pp.MaxKeys > 10 {
					pp.MaxKeys = 3
				}
				for i := 0; ; i++ {
					pg, err := s.List(tb, pp)
					if err != nil {
						t.Fatal(err)
					}
					allObjs = append(allObjs, objKeys(pg)...)
					allCPs = append(allCPs, pg.CommonPrefixes...)
					if !pg.IsTruncated {
						break
					}
					if i > len(keys)+1 {
						t.Fatal("pagination does not terminate")
					}
					pp.StartAfter = pg.NextStartAfter
				}
				if allCPs == nil {
					allCPs = []string{}
				}
				if allObjs == nil {
					allObjs = []string{}
				}
				if !reflect.DeepEqual(allObjs, objKeys(full)) || !reflect.DeepEqual(allCPs, full.CommonPrefixes) {
					t.Fatalf("pagination %+q\n got %q %q\nwant %q %q", p, allObjs, allCPs, objKeys(full), full.CommonPrefixes)
				}
			}
		})
	}
}

func TestS3List_ManyKeysPagination(t *testing.T) {
	s, _ := newTestStore(t)
	var keys []string
	for i := 0; i < 2500; i++ {
		var k string
		switch i % 3 {
		case 0:
			k = fmt.Sprintf("flat-%04d", i)
		case 1:
			k = fmt.Sprintf("deep/%02d/%02d/%d/obj-%d", i%7, i%11, i%5, i)
		default:
			k = fmt.Sprintf("deep/%02d/x-%d", i%13, i)
		}
		mustPut(t, s, k, "", ObjectMeta{})
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, delim := range []string{"", "/"} {
		var got []string
		pages := 0
		p := ListParams{Delimiter: delim, MaxKeys: 5000}
		for {
			pg, err := s.List(tb, p)
			if err != nil {
				t.Fatal(err)
			}
			if len(pg.Objects)+len(pg.CommonPrefixes) > DefaultMaxKeys {
				t.Fatal("max-keys not capped")
			}
			pages++
			got = append(got, objKeys(pg)...)
			got = append(got, pg.CommonPrefixes...)
			if !pg.IsTruncated {
				break
			}
			p.StartAfter = pg.NextStartAfter
		}
		want := refList(keys, ListParams{Delimiter: delim})
		if delim == "" {
			if pages != 3 || !reflect.DeepEqual(got, keys) {
				t.Fatalf("pages=%d len=%d", pages, len(got))
			}
		} else if len(got) != len(want.Objects)+len(want.CommonPrefixes) || pages != 1 {
			t.Fatalf("delimiter listing: %d entries, %d pages", len(got), pages)
		}
	}
	// Deep prefix with delimiter.
	pg, _ := s.List(tb, ListParams{Prefix: "deep/03/", Delimiter: "/"})
	want := refList(keys, ListParams{Prefix: "deep/03/", Delimiter: "/"})
	comparePages(t, "deep prefix", pg, want)
}

func TestS3List_PrunesDirectories(t *testing.T) {
	s, dir := newTestStore(t)
	for i := 0; i < 20; i++ {
		mustPut(t, s, fmt.Sprintf("big/%d/f", i), "", ObjectMeta{})
		mustPut(t, s, fmt.Sprintf("want/%d/f", i), "", ObjectMeta{})
	}
	var reads []string
	orig := listReadDir
	listReadDir = func(d string) ([]listEntry, error) {
		reads = append(reads, d)
		return orig(d)
	}
	defer func() { listReadDir = orig }()

	bdir := filepath.Join(dir, "buckets", tb)
	check := func(name string, p ListParams, maxReads int) {
		t.Helper()
		reads = nil
		if _, err := s.List(tb, p); err != nil {
			t.Fatal(err)
		}
		for _, r := range reads {
			if strings.HasPrefix(r, filepath.Join(bdir, "big")) {
				t.Fatalf("%s: descended into %s", name, r)
			}
		}
		if len(reads) > maxReads {
			t.Fatalf("%s: %d directory reads, want <= %d", name, len(reads), maxReads)
		}
	}
	check("prefix", ListParams{Prefix: "want/1"}, 1+1+11)
	check("start-after", ListParams{StartAfter: "big0"}, 1+1+20)
	// With "/" each top-level dir is only probed until its first object.
	reads = nil
	s.List(tb, ListParams{Delimiter: "/"})
	if len(reads) > 1+2*2 {
		t.Fatalf("delimiter listing read %d dirs", len(reads))
	}
}

// TestS3List_NeverHashesFiles: files without a valid sidecar are listed with
// the synthetic ETag without being read (or a sidecar written); GET/HEAD
// compute and cache the real MD5, which listings then show.
func TestS3List_NeverHashesFiles(t *testing.T) {
	s, dir := newTestStore(t)
	p := filepath.Join(dir, "buckets", tb, "foreign.txt")
	if err := os.WriteFile(p, []byte("from the web ui"), 0644); err != nil {
		t.Fatal(err)
	}
	fi, _ := os.Stat(p)
	synthetic := syntheticETag("foreign.txt", fi.Size(), fi.ModTime().UnixNano())

	// Unreadable: hashing would fail, a listing must not care.
	if os.Getuid() != 0 {
		os.Chmod(p, 0)
	}
	page, err := s.List(tb, ListParams{})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Objects) != 1 || page.Objects[0].ETag != synthetic || page.Objects[0].Size != fi.Size() {
		t.Fatalf("listing: %+v (want ETag %s)", page.Objects, synthetic)
	}
	if _, err := os.Stat(s.metaPath(tb, "foreign.txt")); !os.IsNotExist(err) {
		t.Fatalf("listing wrote a sidecar: %v", err)
	}
	os.Chmod(p, 0644)

	obj, err := s.Stat(tb, "foreign.txt")
	if err != nil || obj.ETag != md5hex([]byte("from the web ui")) {
		t.Fatalf("Stat: %+v %v", obj, err)
	}
	page, _ = s.List(tb, ListParams{})
	if len(page.Objects) != 1 || page.Objects[0].ETag != obj.ETag {
		t.Fatalf("listing after HEAD: %+v", page.Objects)
	}
}
