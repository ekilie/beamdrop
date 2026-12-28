package s3compat

import (
	"crypto/rand"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

func randomBytes(t testing.TB, n int) []byte {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return b
}

func eqStrings(t testing.TB, what string, got, want []string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("%s: got %d entries, want %d\n got: %s\nwant: %s", what, len(got), len(want), head(got), head(want))
	}
	for i := range got {
		if got[i] != want[i] {
			t.Fatalf("%s: entry %d = %q, want %q\n got: %s\nwant: %s", what, i, got[i], want[i], head(got), head(want))
		}
	}
}

func head(s []string) string {
	if len(s) > 12 {
		return fmt.Sprintf("%q ... (%d total)", s[:12], len(s))
	}
	return fmt.Sprintf("%q", s)
}

// listAllV2 drains a ListObjectsV2 paginator and returns keys in server order.
func listAllV2(t testing.TB, bucket string, in *s3.ListObjectsV2Input) []string {
	t.Helper()
	in.Bucket = aws.String(bucket)
	p := s3.NewListObjectsV2Paginator(client(t), in)
	var keys []string
	for p.HasMorePages() {
		page, err := p.NextPage(ctx(t))
		requireNoErr(t, err, "ListObjectsV2")
		for _, o := range page.Contents {
			k := str(o.Key)
			if in.EncodingType == types.EncodingTypeUrl {
				// The Go SDK returns url-encoded keys as sent; S3 form-encodes
				// them (space as '+'), which boto3 undoes with unquote_plus.
				dec, err := url.QueryUnescape(k)
				requireNoErr(t, err, "decode key "+k)
				k = dec
			}
			keys = append(keys, k)
		}
	}
	return keys
}

// putMany uploads keys concurrently with a small body equal to the key.
func putMany(t *testing.T, bucket string, keys []string) {
	t.Helper()
	var wg sync.WaitGroup
	ch := make(chan string)
	errs := make(chan error, len(keys))
	for w := 0; w < 16; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for k := range ch {
				_, err := client(t).PutObject(ctx(t), &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String(k), Body: strings.NewReader(k)})
				if err != nil {
					errs <- fmt.Errorf("PutObject(%q): %s", k, describeErr(err))
				}
			}
		}()
	}
	for _, k := range keys {
		ch <- k
	}
	close(ch)
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err) // report the first one
	}
}

func TestListing(t *testing.T) {
	c := client(t)
	bucket := newBucket(t)

	// "a-b" < "a.b" < "a/b" < "a0" in byte order ('-'=0x2d '.'=0x2e '/'=0x2f '0'=0x30),
	// which differs from a naive directory walk ("a/" visited as a directory first or last).
	tricky := []string{"a-b", "a.b", "a/b", "a/c/d", "a0", "b"}
	var all []string
	for i := 0; i < 1100; i++ {
		all = append(all, fmt.Sprintf("bulk/%04d", i))
	}
	all = append(all, tricky...)
	putMany(t, bucket, all)
	sorted := append([]string(nil), all...)
	sort.Strings(sorted)

	t.Run("V2/AllKeysDefaultPageSize", func(t *testing.T) {
		in := &s3.ListObjectsV2Input{Bucket: aws.String(bucket)}
		first, err := c.ListObjectsV2(ctx(t), in)
		requireNoErr(t, err, "ListObjectsV2")
		eq(t, "first page size", len(first.Contents), 1000)
		eq(t, "KeyCount", aws.ToInt32(first.KeyCount), int32(1000))
		eq(t, "IsTruncated", aws.ToBool(first.IsTruncated), true)
		if str(first.NextContinuationToken) == "" {
			t.Fatal("NextContinuationToken missing on truncated page")
		}
		eqStrings(t, "keys", listAllV2(t, bucket, &s3.ListObjectsV2Input{}), sorted)
	})
	t.Run("V2/SmallPages", func(t *testing.T) {
		in := &s3.ListObjectsV2Input{Bucket: aws.String(bucket), MaxKeys: aws.Int32(137)}
		p := s3.NewListObjectsV2Paginator(c, in)
		var keys []string
		pages := 0
		for p.HasMorePages() {
			page, err := p.NextPage(ctx(t))
			requireNoErr(t, err, "ListObjectsV2")
			pages++
			if len(page.Contents) > 137 {
				t.Fatalf("page %d has %d keys > MaxKeys", pages, len(page.Contents))
			}
			for _, o := range page.Contents {
				keys = append(keys, str(o.Key))
				if aws.ToInt64(o.Size) != int64(len(str(o.Key))) {
					t.Fatalf("Size(%s) = %d", str(o.Key), aws.ToInt64(o.Size))
				}
				if str(o.ETag) != quoted(md5Hex([]byte(str(o.Key)))) {
					t.Fatalf("ETag(%s) = %s", str(o.Key), str(o.ETag))
				}
			}
		}
		eq(t, "pages", pages, (len(sorted)+136)/137)
		eqStrings(t, "keys", keys, sorted)
	})
	t.Run("V2/Prefix", func(t *testing.T) {
		got := listAllV2(t, bucket, &s3.ListObjectsV2Input{Prefix: aws.String("bulk/00")})
		var want []string
		for i := 0; i < 100; i++ {
			want = append(want, fmt.Sprintf("bulk/%04d", i))
		}
		eqStrings(t, "keys", got, want)
	})
	t.Run("V2/PrefixNoMatch", func(t *testing.T) {
		out, err := c.ListObjectsV2(ctx(t), &s3.ListObjectsV2Input{Bucket: aws.String(bucket), Prefix: aws.String("nope/")})
		requireNoErr(t, err, "ListObjectsV2")
		eq(t, "KeyCount", aws.ToInt32(out.KeyCount), int32(0))
		eq(t, "IsTruncated", aws.ToBool(out.IsTruncated), false)
	})
	t.Run("V2/DelimiterRoot", func(t *testing.T) {
		out, err := c.ListObjectsV2(ctx(t), &s3.ListObjectsV2Input{Bucket: aws.String(bucket), Delimiter: aws.String("/")})
		requireNoErr(t, err, "ListObjectsV2")
		var keys, cps []string
		for _, o := range out.Contents {
			keys = append(keys, str(o.Key))
		}
		for _, p := range out.CommonPrefixes {
			cps = append(cps, str(p.Prefix))
		}
		eqStrings(t, "contents", keys, []string{"a-b", "a.b", "a0", "b"})
		eqStrings(t, "common prefixes", cps, []string{"a/", "bulk/"})
		eq(t, "KeyCount", aws.ToInt32(out.KeyCount), int32(6))
	})
	t.Run("V2/DelimiterNested", func(t *testing.T) {
		out, err := c.ListObjectsV2(ctx(t), &s3.ListObjectsV2Input{Bucket: aws.String(bucket), Prefix: aws.String("a/"), Delimiter: aws.String("/")})
		requireNoErr(t, err, "ListObjectsV2")
		var keys, cps []string
		for _, o := range out.Contents {
			keys = append(keys, str(o.Key))
		}
		for _, p := range out.CommonPrefixes {
			cps = append(cps, str(p.Prefix))
		}
		eqStrings(t, "contents", keys, []string{"a/b"})
		eqStrings(t, "common prefixes", cps, []string{"a/c/"})
	})
	t.Run("V2/NonSlashDelimiter", func(t *testing.T) {
		out, err := c.ListObjectsV2(ctx(t), &s3.ListObjectsV2Input{Bucket: aws.String(bucket), Prefix: aws.String("a"), Delimiter: aws.String("-")})
		requireNoErr(t, err, "ListObjectsV2")
		var keys, cps []string
		for _, o := range out.Contents {
			keys = append(keys, str(o.Key))
		}
		for _, p := range out.CommonPrefixes {
			cps = append(cps, str(p.Prefix))
		}
		eqStrings(t, "contents", keys, []string{"a.b", "a/b", "a/c/d", "a0"})
		eqStrings(t, "common prefixes", cps, []string{"a-"})
	})
	t.Run("V2/DelimiterPagination", func(t *testing.T) {
		// One entry per page: keys and common prefixes both count toward MaxKeys
		// and must interleave in byte order across continuation tokens.
		p := s3.NewListObjectsV2Paginator(c, &s3.ListObjectsV2Input{Bucket: aws.String(bucket), Delimiter: aws.String("/"), MaxKeys: aws.Int32(1)})
		var seq []string
		for p.HasMorePages() {
			page, err := p.NextPage(ctx(t))
			requireNoErr(t, err, "ListObjectsV2")
			n := len(page.Contents) + len(page.CommonPrefixes)
			if n > 1 {
				t.Fatalf("page has %d entries with MaxKeys=1", n)
			}
			for _, o := range page.Contents {
				seq = append(seq, str(o.Key))
			}
			for _, cp := range page.CommonPrefixes {
				seq = append(seq, str(cp.Prefix))
			}
			if len(seq) > 20 {
				t.Fatal("pagination does not terminate")
			}
		}
		eqStrings(t, "sequence", seq, []string{"a-b", "a.b", "a/", "a0", "b", "bulk/"})
	})
	t.Run("V2/StartAfter", func(t *testing.T) {
		got := listAllV2(t, bucket, &s3.ListObjectsV2Input{StartAfter: aws.String("bulk/1089")})
		eqStrings(t, "keys", got, []string{"bulk/1090", "bulk/1091", "bulk/1092", "bulk/1093", "bulk/1094", "bulk/1095", "bulk/1096", "bulk/1097", "bulk/1098", "bulk/1099"})
	})
	t.Run("V1/AllKeysMarker", func(t *testing.T) {
		var keys []string
		marker := ""
		for i := 0; ; i++ {
			out, err := c.ListObjects(ctx(t), &s3.ListObjectsInput{Bucket: aws.String(bucket), Marker: aws.String(marker), MaxKeys: aws.Int32(400)})
			requireNoErr(t, err, "ListObjects")
			for _, o := range out.Contents {
				keys = append(keys, str(o.Key))
			}
			if !aws.ToBool(out.IsTruncated) {
				break
			}
			if len(out.Contents) == 0 || i > 10 {
				t.Fatal("truncated V1 page without contents / no progress")
			}
			// Without a delimiter S3 omits NextMarker; clients use the last key.
			marker = str(out.Contents[len(out.Contents)-1].Key)
			if nm := str(out.NextMarker); nm != "" {
				marker = nm
			}
		}
		eqStrings(t, "keys", keys, sorted)
	})
	t.Run("V1/DelimiterNextMarker", func(t *testing.T) {
		out, err := c.ListObjects(ctx(t), &s3.ListObjectsInput{Bucket: aws.String(bucket), Delimiter: aws.String("/"), MaxKeys: aws.Int32(3)})
		requireNoErr(t, err, "ListObjects")
		eq(t, "IsTruncated", aws.ToBool(out.IsTruncated), true)
		eq(t, "NextMarker", str(out.NextMarker), "a/")
		out, err = c.ListObjects(ctx(t), &s3.ListObjectsInput{Bucket: aws.String(bucket), Delimiter: aws.String("/"), Marker: out.NextMarker})
		requireNoErr(t, err, "ListObjects page 2")
		var keys, cps []string
		for _, o := range out.Contents {
			keys = append(keys, str(o.Key))
		}
		for _, p := range out.CommonPrefixes {
			cps = append(cps, str(p.Prefix))
		}
		eqStrings(t, "contents", keys, []string{"a0", "b"})
		eqStrings(t, "common prefixes", cps, []string{"bulk/"})
	})
	t.Run("V1/MissingBucket", func(t *testing.T) {
		_, err := c.ListObjects(ctx(t), &s3.ListObjectsInput{Bucket: aws.String(bucket + "-missing")})
		requireErr(t, err, http.StatusNotFound, "NoSuchBucket")
	})
}
