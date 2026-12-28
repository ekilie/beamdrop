package s3compat

import (
	"bytes"
	"crypto/md5"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"hash/crc32"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

func md5Hex(b []byte) string { s := md5.Sum(b); return hex.EncodeToString(s[:]) }

func quoted(s string) string { return `"` + s + `"` }

func crc32B64(b []byte) string {
	var buf [4]byte
	binary.BigEndian.PutUint32(buf[:], crc32.ChecksumIEEE(b))
	return base64.StdEncoding.EncodeToString(buf[:])
}

func TestObjectCRUD(t *testing.T) {
	c := client(t)
	bucket := newBucket(t)
	key := "docs/hello.txt"
	body := []byte("hello, beamdrop s3\n")

	t.Run("Put", func(t *testing.T) {
		out, err := c.PutObject(ctx(t), &s3.PutObjectInput{
			Bucket:             aws.String(bucket),
			Key:                aws.String(key),
			Body:               bytes.NewReader(body),
			ContentType:        aws.String("text/plain; charset=utf-8"),
			CacheControl:       aws.String("max-age=3600"),
			ContentDisposition: aws.String(`attachment; filename="hello.txt"`),
			ContentLanguage:    aws.String("en"),
			Metadata:           map[string]string{"color": "blue", "Mixed-Case": "Value 1"},
		})
		requireNoErr(t, err, "PutObject")
		eq(t, "ETag", str(out.ETag), quoted(md5Hex(body)))
	})

	checkHeaders := func(t *testing.T, etag, ctype, cache, disp, lang string, length *int64, meta map[string]string, lm *time.Time) {
		t.Helper()
		eq(t, "ETag", etag, quoted(md5Hex(body)))
		eq(t, "Content-Type", ctype, "text/plain; charset=utf-8")
		eq(t, "Cache-Control", cache, "max-age=3600")
		eq(t, "Content-Disposition", disp, `attachment; filename="hello.txt"`)
		eq(t, "Content-Language", lang, "en")
		eq(t, "Content-Length", i64(length), int64(len(body)))
		eq(t, "x-amz-meta-color", meta["color"], "blue")
		// S3 lower-cases user metadata names.
		eq(t, "x-amz-meta-mixed-case", meta["mixed-case"], "Value 1")
		if lm == nil || lm.IsZero() || time.Since(*lm) > time.Hour || time.Until(*lm) > 5*time.Minute {
			t.Errorf("Last-Modified = %v, want ~now", lm)
		}
	}

	t.Run("Get", func(t *testing.T) {
		out, err := c.GetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)})
		requireNoErr(t, err, "GetObject")
		defer out.Body.Close()
		got, _ := io.ReadAll(out.Body)
		eq(t, "body", string(got), string(body))
		checkHeaders(t, str(out.ETag), str(out.ContentType), str(out.CacheControl), str(out.ContentDisposition), str(out.ContentLanguage), out.ContentLength, out.Metadata, out.LastModified)
	})
	t.Run("Head", func(t *testing.T) {
		out, err := c.HeadObject(ctx(t), &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)})
		requireNoErr(t, err, "HeadObject")
		checkHeaders(t, str(out.ETag), str(out.ContentType), str(out.CacheControl), str(out.ContentDisposition), str(out.ContentLanguage), out.ContentLength, out.Metadata, out.LastModified)
		if ar := str(out.AcceptRanges); ar != "bytes" {
			t.Errorf("Accept-Ranges = %q, want bytes", ar)
		}
	})
	t.Run("Overwrite", func(t *testing.T) {
		putString(t, bucket, "over.txt", "first")
		out := putString(t, bucket, "over.txt", "second version")
		eq(t, "ETag", str(out.ETag), quoted(md5Hex([]byte("second version"))))
		eq(t, "body", getString(t, bucket, "over.txt"), "second version")
	})
	t.Run("Delete", func(t *testing.T) {
		_, err := c.DeleteObject(ctx(t), &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)})
		requireNoErr(t, err, "DeleteObject")
	})
	t.Run("GetDeleted", func(t *testing.T) {
		_, err := c.GetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)})
		requireErr(t, err, http.StatusNotFound, "NoSuchKey")
	})
	t.Run("HeadDeleted", func(t *testing.T) {
		_, err := c.HeadObject(ctx(t), &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)})
		requireErr(t, err, http.StatusNotFound)
	})
	t.Run("DeleteMissingIsSuccess", func(t *testing.T) {
		_, err := c.DeleteObject(ctx(t), &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: aws.String("never/existed.bin")})
		requireNoErr(t, err, "DeleteObject(missing)")
	})
}

func TestZeroByteObject(t *testing.T) {
	c := client(t)
	bucket := newBucket(t)
	out, err := c.PutObject(ctx(t), &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String("empty"), Body: bytes.NewReader(nil)})
	requireNoErr(t, err, "PutObject(empty)")
	eq(t, "ETag", str(out.ETag), `"d41d8cd98f00b204e9800998ecf8427e"`)
	head, err := c.HeadObject(ctx(t), &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String("empty")})
	requireNoErr(t, err, "HeadObject")
	eq(t, "Content-Length", i64(head.ContentLength), 0)
	eq(t, "body", getString(t, bucket, "empty"), "")
}

func TestLargeSinglePut(t *testing.T) {
	// > 8 MiB in a single PutObject (no multipart).
	c := client(t)
	bucket := newBucket(t)
	data := randomBytes(t, 9<<20+123)
	out, err := c.PutObject(ctx(t), &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String("big.bin"), Body: bytes.NewReader(data)})
	requireNoErr(t, err, "PutObject(9MiB)")
	eq(t, "ETag", str(out.ETag), quoted(md5Hex(data)))
	got := getBytes(t, bucket, "big.bin")
	if !bytes.Equal(got, data) {
		t.Fatalf("content mismatch: got %d bytes, want %d", len(got), len(data))
	}
}

func TestChecksums(t *testing.T) {
	c := client(t)
	bucket := newBucket(t)
	data := []byte("checksummed payload")

	t.Run("DefaultCRC32RoundTrip", func(t *testing.T) {
		// The SDK sends a CRC32 checksum by default; the server must accept it and
		// (with ChecksumMode=ENABLED) return it so the SDK can validate the response.
		out, err := c.PutObject(ctx(t), &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String("crc"), Body: bytes.NewReader(data)})
		requireNoErr(t, err, "PutObject")
		if got := str(out.ChecksumCRC32); got != "" && got != crc32B64(data) {
			t.Errorf("PutObject x-amz-checksum-crc32 = %q, want %q", got, crc32B64(data))
		}
		g, err := c.GetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("crc"), ChecksumMode: types.ChecksumModeEnabled})
		requireNoErr(t, err, "GetObject(ChecksumMode=ENABLED)")
		b, err := io.ReadAll(g.Body)
		g.Body.Close()
		requireNoErr(t, err, "read body (SDK validates checksum)")
		eq(t, "body", string(b), string(data))
		eq(t, "x-amz-checksum-crc32", str(g.ChecksumCRC32), crc32B64(data))
	})
	t.Run("SHA256", func(t *testing.T) {
		_, err := c.PutObject(ctx(t), &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String("sha"), Body: bytes.NewReader(data), ChecksumAlgorithm: types.ChecksumAlgorithmSha256})
		requireNoErr(t, err, "PutObject(SHA256)")
		eq(t, "body", getString(t, bucket, "sha"), string(data))
	})
	t.Run("WrongChecksumRejected", func(t *testing.T) {
		_, err := c.PutObject(ctx(t), &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String("badcrc"), Body: bytes.NewReader(data), ChecksumCRC32: aws.String(crc32B64([]byte("other")))})
		requireErr(t, err, http.StatusBadRequest, "BadDigest", "InvalidRequest")
		_, err = c.HeadObject(ctx(t), &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String("badcrc")})
		requireErr(t, err, http.StatusNotFound)
	})
	t.Run("WrongContentMD5Rejected", func(t *testing.T) {
		sum := md5.Sum([]byte("other"))
		_, err := c.PutObject(ctx(t), &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String("badmd5"), Body: bytes.NewReader(data), ContentMD5: aws.String(base64.StdEncoding.EncodeToString(sum[:]))})
		requireErr(t, err, http.StatusBadRequest, "BadDigest")
	})
}

func TestRangeGet(t *testing.T) {
	c := client(t)
	bucket := newBucket(t)
	const content = "0123456789abcdef"
	putString(t, bucket, "r.txt", content)

	for _, tc := range []struct {
		rng, want, contentRange string
	}{
		{"bytes=0-4", "01234", "bytes 0-4/16"},
		{"bytes=10-", "abcdef", "bytes 10-15/16"},
		{"bytes=-3", "def", "bytes 13-15/16"},
		{"bytes=5-5", "5", "bytes 5-5/16"},
		{"bytes=12-100", "cdef", "bytes 12-15/16"}, // end clamped to size
	} {
		t.Run(tc.rng, func(t *testing.T) {
			out, err := c.GetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("r.txt"), Range: aws.String(tc.rng)})
			requireNoErr(t, err, "GetObject range")
			defer out.Body.Close()
			b, _ := io.ReadAll(out.Body)
			eq(t, "body", string(b), tc.want)
			eq(t, "Content-Range", str(out.ContentRange), tc.contentRange)
			eq(t, "Content-Length", i64(out.ContentLength), int64(len(tc.want)))
		})
	}
	t.Run("OutOfRange", func(t *testing.T) {
		_, err := c.GetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("r.txt"), Range: aws.String("bytes=100-200")})
		requireErr(t, err, http.StatusRequestedRangeNotSatisfiable, "InvalidRange")
	})
}

func TestConditionalGet(t *testing.T) {
	c := client(t)
	bucket := newBucket(t)
	put := putString(t, bucket, "c.txt", "conditional")
	etag := str(put.ETag)
	head, err := c.HeadObject(ctx(t), &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String("c.txt")})
	requireNoErr(t, err, "HeadObject")
	lm := *head.LastModified

	get := func(in *s3.GetObjectInput) error {
		in.Bucket, in.Key = aws.String(bucket), aws.String("c.txt")
		out, err := c.GetObject(ctx(t), in)
		if err == nil {
			io.Copy(io.Discard, out.Body)
			out.Body.Close()
		}
		return err
	}

	t.Run("IfNoneMatchHit", func(t *testing.T) {
		requireErr(t, get(&s3.GetObjectInput{IfNoneMatch: aws.String(etag)}), http.StatusNotModified)
	})
	t.Run("IfNoneMatchMiss", func(t *testing.T) {
		requireNoErr(t, get(&s3.GetObjectInput{IfNoneMatch: aws.String(`"0000"`)}), "If-None-Match miss")
	})
	t.Run("IfMatchHit", func(t *testing.T) {
		requireNoErr(t, get(&s3.GetObjectInput{IfMatch: aws.String(etag)}), "If-Match hit")
	})
	t.Run("IfMatchMismatch", func(t *testing.T) {
		requireErr(t, get(&s3.GetObjectInput{IfMatch: aws.String(`"0000"`)}), http.StatusPreconditionFailed, "PreconditionFailed")
	})
	t.Run("IfModifiedSinceFuture", func(t *testing.T) {
		requireErr(t, get(&s3.GetObjectInput{IfModifiedSince: aws.Time(lm.Add(time.Hour))}), http.StatusNotModified)
	})
	t.Run("IfModifiedSincePast", func(t *testing.T) {
		requireNoErr(t, get(&s3.GetObjectInput{IfModifiedSince: aws.Time(lm.Add(-time.Hour))}), "If-Modified-Since past")
	})
	t.Run("IfUnmodifiedSincePast", func(t *testing.T) {
		requireErr(t, get(&s3.GetObjectInput{IfUnmodifiedSince: aws.Time(lm.Add(-time.Hour))}), http.StatusPreconditionFailed, "PreconditionFailed")
	})
	t.Run("HeadIfNoneMatch", func(t *testing.T) {
		_, err := c.HeadObject(ctx(t), &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String("c.txt"), IfNoneMatch: aws.String(etag)})
		requireErr(t, err, http.StatusNotModified)
	})
}

// specialKeys are keys that stress URL encoding and filesystem mapping.
var specialKeys = []string{
	"with space.txt",
	"plus+sign.txt",
	"a+b c+d/e f.txt",
	"unicode-ñandú-日本語-😀.txt",
	"percent%20literal.txt",
	"percent%2Fslash.txt",
	"x..y.txt",
	"dots/..hidden-ish",
	"trailing.dot.",
	"amp&eq=semi;colon,comma.txt",
	"question?mark#hash.txt",
	"tilde~star*paren(1)[2]{3}.txt",
	"single'quote\"double.txt",
	"deep/a/b/c/d/e/f/g/h/i/j/leaf.txt",
}

func TestSpecialKeys(t *testing.T) {
	c := client(t)
	bucket := newBucket(t)
	for i, k := range specialKeys {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			body := "content of " + k
			putString(t, bucket, k, body)
			eq(t, "body", getString(t, bucket, k), body)
			_, err := c.HeadObject(ctx(t), &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String(k)})
			requireNoErr(t, err, "HeadObject "+k)
		})
	}
	t.Run("ListedExactly", func(t *testing.T) {
		got := listAllV2(t, bucket, &s3.ListObjectsV2Input{})
		want := append([]string(nil), specialKeys...)
		sort.Strings(want)
		eqStrings(t, "keys", got, want)
	})
	t.Run("ListedWithURLEncoding", func(t *testing.T) {
		// aws cli and boto3 request encoding-type=url; the SDK decodes it back.
		got := listAllV2(t, bucket, &s3.ListObjectsV2Input{EncodingType: types.EncodingTypeUrl})
		want := append([]string(nil), specialKeys...)
		sort.Strings(want)
		eqStrings(t, "keys", got, want)
	})
}

func TestUnsafeKeysRejected(t *testing.T) {
	c := client(t)
	bucket := newBucket(t)
	for _, k := range []string{"../escape.txt", "a/../../escape.txt", "a/./b", "/leading-slash"} {
		t.Run(k, func(t *testing.T) {
			_, err := c.PutObject(ctx(t), &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String(k), Body: strings.NewReader("evil")})
			if err == nil {
				t.Fatalf("PutObject(%q) succeeded; unsafe keys must be rejected", k)
			}
			if s := errStatus(err); s < 400 || s >= 500 {
				t.Fatalf("PutObject(%q): want 4xx, got %s", k, describeErr(err))
			}
		})
	}
	if env.server != nil {
		for _, p := range []string{
			filepath.Join(env.server.sharedDir, "escape.txt"),
			filepath.Join(env.server.sharedDir, "buckets", "escape.txt"),
		} {
			if _, err := os.Stat(p); err == nil {
				t.Errorf("path traversal wrote %s", p)
			}
		}
	}
}

func TestConcurrentWritesSameKey(t *testing.T) {
	c := client(t)
	bucket := newBucket(t)
	const n = 8
	bodies := make([][]byte, n)
	for i := range bodies {
		bodies[i] = bytes.Repeat([]byte{byte('a' + i)}, 256<<10+i)
	}
	var wg sync.WaitGroup
	errs := make([]error, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, errs[i] = c.PutObject(ctx(t), &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String("race"), Body: bytes.NewReader(bodies[i])})
		}(i)
	}
	wg.Wait()
	for i, err := range errs {
		requireNoErr(t, err, fmt.Sprintf("PutObject #%d", i))
	}
	out, err := c.GetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("race")})
	requireNoErr(t, err, "GetObject")
	got, _ := io.ReadAll(out.Body)
	out.Body.Close()
	for _, b := range bodies {
		if bytes.Equal(got, b) {
			eq(t, "ETag matches winning body", str(out.ETag), quoted(md5Hex(b)))
			return
		}
	}
	t.Fatalf("final object (%d bytes) is not any of the written bodies (torn write)", len(got))
}

func getBytes(t testing.TB, bucket, key string) []byte {
	t.Helper()
	out, err := client(t).GetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)})
	requireNoErr(t, err, fmt.Sprintf("GetObject(%s/%s)", bucket, key))
	defer out.Body.Close()
	b, err := io.ReadAll(out.Body)
	requireNoErr(t, err, "read body")
	return b
}
