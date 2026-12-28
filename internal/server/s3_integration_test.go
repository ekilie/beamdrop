package server

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	awshttp "github.com/aws/aws-sdk-go-v2/aws/transport/http"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/feature/s3/manager"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"

	"github.com/ekilie/beamdrop/config"
	"github.com/ekilie/beamdrop/pkg/crypto"
	"github.com/ekilie/beamdrop/pkg/db"
)

var s3TestDBOnce sync.Once

// setupS3TestDB initialises a temporary database once for the package.
func setupS3TestDB(t *testing.T) {
	t.Helper()
	s3TestDBOnce.Do(func() {
		dir, err := os.MkdirTemp("", "beamdrop-s3-it-db-*")
		if err != nil {
			t.Fatalf("temp dir: %v", err)
		}
		config.SetDBPath(filepath.Join(dir, "beamdrop.db"))
		crypto.SetEncryptionKey(bytes.Repeat([]byte("k"), 32))
		db.Init()
		db.AutoMigrate()
	})
}

type s3Env struct {
	t      *testing.T
	srv    *Server
	http   *httptest.Server
	https  *httptest.Server
	ak, sk string
}

func newS3Env(t *testing.T, flags config.Flags) *s3Env {
	t.Helper()
	setupS3TestDB(t)
	shared := t.TempDir()
	srv := New(shared, flags)
	e := &s3Env{t: t, srv: srv, http: httptest.NewServer(srv), https: httptest.NewTLSServer(srv)}
	t.Cleanup(func() {
		e.http.Close()
		e.https.Close()
		srv.rateLimiter.Close()
	})
	key, secret, err := db.CreateAPIKey("s3-it-full", "read,write", "", nil)
	if err != nil {
		t.Fatalf("CreateAPIKey: %v", err)
	}
	e.ak, e.sk = key.AccessKeyID, secret
	return e
}

func (e *s3Env) client(ts *httptest.Server, ak, sk string) *s3.Client {
	return s3.New(s3.Options{
		Region:       "us-east-1",
		BaseEndpoint: aws.String(ts.URL),
		UsePathStyle: true,
		Credentials:  credentials.NewStaticCredentialsProvider(ak, sk, ""),
		HTTPClient:   ts.Client(),
		// Keep failing tests fast.
		RetryMaxAttempts: 1,
	})
}

func apiCode(err error) string {
	var ae smithy.APIError
	if errors.As(err, &ae) {
		return ae.ErrorCode()
	}
	return ""
}

func httpStatus(err error) int {
	var re *awshttp.ResponseError
	if errors.As(err, &re) {
		return re.HTTPStatusCode()
	}
	return 0
}

func md5hex(b []byte) string {
	s := md5.Sum(b)
	return hex.EncodeToString(s[:])
}

func TestS3Integration(t *testing.T) {
	e := newS3Env(t, config.Flags{APIAuth: true})
	ctx := context.Background()

	for _, tc := range []struct {
		name string
		ts   *httptest.Server
	}{{"http", e.http}, {"https", e.https}} {
		t.Run(tc.name, func(t *testing.T) {
			c := e.client(tc.ts, e.ak, e.sk)
			bucket := "it-" + tc.name
			testBucketCRUD(t, ctx, c, bucket)
			testObjectCRUD(t, ctx, c, bucket)
			testRangeAndConditionals(t, ctx, c, bucket)
			testCopyAndDeleteObjects(t, ctx, c, bucket)
			testMultipart(t, ctx, c, bucket)
			testPresigned(t, ctx, c, tc.ts, bucket)
		})
	}
	t.Run("listing", func(t *testing.T) { testListing(t, ctx, e.client(e.http, e.ak, e.sk)) })
	t.Run("auth", func(t *testing.T) { testAuthFailures(t, ctx, e) })
	t.Run("legacy-routes", func(t *testing.T) { testLegacyRoutes(t, e) })
}

func testBucketCRUD(t *testing.T, ctx context.Context, c *s3.Client, bucket string) {
	if _, err := c.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String(bucket)}); err != nil {
		t.Fatalf("CreateBucket: %v", err)
	}
	_, err := c.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String(bucket)})
	if code := apiCode(err); code != "BucketAlreadyOwnedByYou" {
		t.Fatalf("CreateBucket again: want BucketAlreadyOwnedByYou, got %v", err)
	}
	if _, err := c.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String("Bad_Name")}); apiCode(err) != "InvalidBucketName" {
		t.Fatalf("invalid bucket name: got %v", err)
	}
	if _, err := c.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: aws.String(bucket)}); err != nil {
		t.Fatalf("HeadBucket: %v", err)
	}
	if _, err := c.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: aws.String("missing-bucket")}); httpStatus(err) != 404 {
		t.Fatalf("HeadBucket missing: got %v", err)
	}
	lb, err := c.ListBuckets(ctx, &s3.ListBucketsInput{})
	if err != nil {
		t.Fatalf("ListBuckets: %v", err)
	}
	found := false
	for _, b := range lb.Buckets {
		if aws.ToString(b.Name) == bucket {
			found = true
		}
	}
	if !found || lb.Owner == nil || aws.ToString(lb.Owner.ID) == "" {
		t.Fatalf("ListBuckets missing %s or owner: %+v", bucket, lb)
	}
	loc, err := c.GetBucketLocation(ctx, &s3.GetBucketLocationInput{Bucket: aws.String(bucket)})
	if err != nil || loc.LocationConstraint != "" {
		t.Fatalf("GetBucketLocation: %v %v", loc, err)
	}
	if _, err := c.GetBucketVersioning(ctx, &s3.GetBucketVersioningInput{Bucket: aws.String(bucket)}); err != nil {
		t.Fatalf("GetBucketVersioning: %v", err)
	}
	if _, err := c.GetBucketCors(ctx, &s3.GetBucketCorsInput{Bucket: aws.String(bucket)}); apiCode(err) != "NoSuchCORSConfiguration" {
		t.Fatalf("GetBucketCors: %v", err)
	}
	acl, err := c.GetBucketAcl(ctx, &s3.GetBucketAclInput{Bucket: aws.String(bucket)})
	if err != nil || len(acl.Grants) != 1 || acl.Grants[0].Permission != types.PermissionFullControl {
		t.Fatalf("GetBucketAcl: %+v %v", acl, err)
	}

	// DeleteBucket: missing, non-empty, empty.
	tmp := bucket + "-tmp"
	if _, err := c.DeleteBucket(ctx, &s3.DeleteBucketInput{Bucket: aws.String(tmp)}); apiCode(err) != "NoSuchBucket" {
		t.Fatalf("DeleteBucket missing: %v", err)
	}
	mustCreate(t, ctx, c, tmp)
	put(t, ctx, c, tmp, "x", []byte("x"))
	if _, err := c.DeleteBucket(ctx, &s3.DeleteBucketInput{Bucket: aws.String(tmp)}); apiCode(err) != "BucketNotEmpty" {
		t.Fatalf("DeleteBucket non-empty: %v", err)
	}
	if _, err := c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(tmp), Key: aws.String("x")}); err != nil {
		t.Fatal(err)
	}
	if _, err := c.DeleteBucket(ctx, &s3.DeleteBucketInput{Bucket: aws.String(tmp)}); err != nil {
		t.Fatalf("DeleteBucket: %v", err)
	}
}

func mustCreate(t *testing.T, ctx context.Context, c *s3.Client, bucket string) {
	t.Helper()
	if _, err := c.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String(bucket)}); err != nil {
		t.Fatalf("CreateBucket %s: %v", bucket, err)
	}
}

func put(t *testing.T, ctx context.Context, c *s3.Client, bucket, key string, data []byte) *s3.PutObjectOutput {
	t.Helper()
	out, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String(key), Body: bytes.NewReader(data)})
	if err != nil {
		t.Fatalf("PutObject %s/%s: %v", bucket, key, err)
	}
	return out
}

func get(t *testing.T, ctx context.Context, c *s3.Client, bucket, key string) []byte {
	t.Helper()
	out, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)})
	if err != nil {
		t.Fatalf("GetObject %s/%s: %v", bucket, key, err)
	}
	defer out.Body.Close()
	b, err := io.ReadAll(out.Body)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func testObjectCRUD(t *testing.T, ctx context.Context, c *s3.Client, bucket string) {
	data := []byte("hello, s3 world")
	key := "dir/ünïcode key with spaces+plus.txt"
	out, err := c.PutObject(ctx, &s3.PutObjectInput{
		Bucket:             aws.String(bucket),
		Key:                aws.String(key),
		Body:               bytes.NewReader(data),
		ContentType:        aws.String("text/plain; charset=utf-8"),
		CacheControl:       aws.String("max-age=60"),
		ContentDisposition: aws.String(`attachment; filename="a.txt"`),
		Metadata:           map[string]string{"color": "blue", "Mixed-Case": "v"},
		// The SDK does not add default checksums for custom endpoints; ask
		// explicitly. Over http it sends x-amz-checksum-crc32 as a header,
		// over https an aws-chunked body with an unsigned trailer.
		ChecksumAlgorithm: types.ChecksumAlgorithmCrc32,
	})
	if err != nil {
		t.Fatalf("PutObject: %v", err)
	}
	if aws.ToString(out.ETag) != `"`+md5hex(data)+`"` {
		t.Fatalf("ETag = %s, want md5", aws.ToString(out.ETag))
	}
	if aws.ToString(out.ChecksumCRC32) == "" {
		t.Fatalf("PutObject: expected CRC32 checksum echoed (SDK default)")
	}

	got, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String(key), ChecksumMode: types.ChecksumModeEnabled})
	if err != nil {
		t.Fatalf("GetObject: %v", err)
	}
	body, _ := io.ReadAll(got.Body)
	got.Body.Close()
	if !bytes.Equal(body, data) {
		t.Fatalf("body = %q", body)
	}
	if aws.ToString(got.ContentType) != "text/plain; charset=utf-8" || aws.ToString(got.CacheControl) != "max-age=60" ||
		aws.ToString(got.ContentDisposition) != `attachment; filename="a.txt"` {
		t.Fatalf("standard headers not round-tripped: %+v", got)
	}
	if got.Metadata["color"] != "blue" || got.Metadata["mixed-case"] != "v" {
		t.Fatalf("metadata = %v", got.Metadata)
	}
	if aws.ToString(got.ChecksumCRC32) != aws.ToString(out.ChecksumCRC32) {
		t.Fatalf("GetObject CRC32 %q != %q", aws.ToString(got.ChecksumCRC32), aws.ToString(out.ChecksumCRC32))
	}
	if aws.ToInt64(got.ContentLength) != int64(len(data)) || got.LastModified == nil {
		t.Fatalf("length/last-modified: %+v", got)
	}

	head, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)})
	if err != nil || aws.ToString(head.ETag) != aws.ToString(out.ETag) || head.Metadata["color"] != "blue" {
		t.Fatalf("HeadObject: %+v %v", head, err)
	}
	if _, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String("nope")}); httpStatus(err) != 404 {
		t.Fatalf("HeadObject missing: %v", err)
	}
	if _, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("nope")}); apiCode(err) != "NoSuchKey" {
		t.Fatalf("GetObject missing: %v", err)
	}

	// Empty object.
	put(t, ctx, c, bucket, "empty", nil)
	if b := get(t, ctx, c, bucket, "empty"); len(b) != 0 {
		t.Fatalf("empty object returned %d bytes", len(b))
	}

	// Conditional write.
	_, err = c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String(key), Body: bytes.NewReader(data), IfNoneMatch: aws.String("*")})
	if apiCode(err) != "PreconditionFailed" {
		t.Fatalf("If-None-Match:* on existing: %v", err)
	}

	// Delete (twice: 204 even when missing).
	for i := 0; i < 2; i++ {
		if _, err := c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)}); err != nil {
			t.Fatalf("DeleteObject #%d: %v", i, err)
		}
	}
	if _, err := c.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String("no-such-bucket-x"), Key: aws.String("k")}); apiCode(err) != "NoSuchBucket" {
		t.Fatalf("DeleteObject in missing bucket: %v", err)
	}
}

func testRangeAndConditionals(t *testing.T, ctx context.Context, c *s3.Client, bucket string) {
	data := []byte("0123456789")
	po := put(t, ctx, c, bucket, "range.txt", data)
	etag := aws.ToString(po.ETag)

	out, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("range.txt"), Range: aws.String("bytes=2-5")})
	if err != nil {
		t.Fatalf("ranged GET: %v", err)
	}
	b, _ := io.ReadAll(out.Body)
	out.Body.Close()
	if string(b) != "2345" || aws.ToString(out.ContentRange) != "bytes 2-5/10" {
		t.Fatalf("range: %q %q", b, aws.ToString(out.ContentRange))
	}
	out, err = c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("range.txt"), Range: aws.String("bytes=-3")})
	if err != nil {
		t.Fatal(err)
	}
	b, _ = io.ReadAll(out.Body)
	out.Body.Close()
	if string(b) != "789" {
		t.Fatalf("suffix range: %q", b)
	}
	if _, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("range.txt"), Range: aws.String("bytes=20-30")}); apiCode(err) != "InvalidRange" {
		t.Fatalf("unsatisfiable range: %v", err)
	}
	if _, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("range.txt"), IfNoneMatch: aws.String(etag)}); httpStatus(err) != 304 {
		t.Fatalf("If-None-Match: %v", err)
	}
	if _, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("range.txt"), IfMatch: aws.String(`"nope"`)}); httpStatus(err) != 412 {
		t.Fatalf("If-Match: %v", err)
	}
	future := time.Now().Add(time.Hour)
	if _, err := c.GetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("range.txt"), IfModifiedSince: &future}); httpStatus(err) != 304 {
		t.Fatalf("If-Modified-Since: %v", err)
	}
	past := time.Now().Add(-time.Hour)
	if _, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String("range.txt"), IfUnmodifiedSince: &past}); httpStatus(err) != 412 {
		t.Fatalf("If-Unmodified-Since: %v", err)
	}
	// If-Match true wins over If-Unmodified-Since false.
	if _, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String("range.txt"), IfMatch: aws.String(etag), IfUnmodifiedSince: &past}); err != nil {
		t.Fatalf("If-Match precedence: %v", err)
	}
}

func testCopyAndDeleteObjects(t *testing.T, ctx context.Context, c *s3.Client, bucket string) {
	src := "copy/src key.txt"
	_, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String(src), Body: strings.NewReader("copy me"),
		ContentType: aws.String("text/x-src"), Metadata: map[string]string{"a": "1"}})
	if err != nil {
		t.Fatal(err)
	}
	cp, err := c.CopyObject(ctx, &s3.CopyObjectInput{Bucket: aws.String(bucket), Key: aws.String("copy/dst.txt"), CopySource: aws.String(bucket + "/copy/src%20key.txt")})
	if err != nil {
		t.Fatalf("CopyObject: %v", err)
	}
	if aws.ToString(cp.CopyObjectResult.ETag) != `"`+md5hex([]byte("copy me"))+`"` {
		t.Fatalf("copy etag %s", aws.ToString(cp.CopyObjectResult.ETag))
	}
	h, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String("copy/dst.txt")})
	if err != nil || aws.ToString(h.ContentType) != "text/x-src" || h.Metadata["a"] != "1" {
		t.Fatalf("copied metadata: %+v %v", h, err)
	}
	_, err = c.CopyObject(ctx, &s3.CopyObjectInput{Bucket: aws.String(bucket), Key: aws.String("copy/dst.txt"), CopySource: aws.String(bucket + "/copy/src%20key.txt"),
		MetadataDirective: types.MetadataDirectiveReplace, ContentType: aws.String("text/x-new"), Metadata: map[string]string{"b": "2"}})
	if err != nil {
		t.Fatalf("CopyObject REPLACE: %v", err)
	}
	h, _ = c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String("copy/dst.txt")})
	if aws.ToString(h.ContentType) != "text/x-new" || h.Metadata["b"] != "2" || h.Metadata["a"] != "" {
		t.Fatalf("replaced metadata: %+v", h)
	}
	_, err = c.CopyObject(ctx, &s3.CopyObjectInput{Bucket: aws.String(bucket), Key: aws.String(src), CopySource: aws.String(bucket + "/copy/src%20key.txt")})
	if apiCode(err) != "InvalidRequest" {
		t.Fatalf("copy to self: %v", err)
	}
	_, err = c.CopyObject(ctx, &s3.CopyObjectInput{Bucket: aws.String(bucket), Key: aws.String("copy/x"), CopySource: aws.String(bucket + "/copy/src%20key.txt"), CopySourceIfMatch: aws.String(`"bad"`)})
	if apiCode(err) != "PreconditionFailed" {
		t.Fatalf("copy-source-if-match: %v", err)
	}

	del, err := c.DeleteObjects(ctx, &s3.DeleteObjectsInput{Bucket: aws.String(bucket), Delete: &types.Delete{Objects: []types.ObjectIdentifier{
		{Key: aws.String(src)}, {Key: aws.String("copy/dst.txt")}, {Key: aws.String("never-existed")},
	}}})
	if err != nil {
		t.Fatalf("DeleteObjects: %v", err)
	}
	if len(del.Deleted) != 3 || len(del.Errors) != 0 {
		t.Fatalf("DeleteObjects result: %+v", del)
	}
	del, err = c.DeleteObjects(ctx, &s3.DeleteObjectsInput{Bucket: aws.String(bucket), Delete: &types.Delete{Quiet: aws.Bool(true), Objects: []types.ObjectIdentifier{{Key: aws.String("x")}}}})
	if err != nil || len(del.Deleted) != 0 {
		t.Fatalf("quiet DeleteObjects: %+v %v", del, err)
	}
}

func testMultipart(t *testing.T, ctx context.Context, c *s3.Client, bucket string) {
	data := make([]byte, 20<<20)
	for i := range data {
		data[i] = byte(i * 7)
	}
	up := manager.NewUploader(c, func(u *manager.Uploader) { u.PartSize = 5 << 20 })
	res, err := up.Upload(ctx, &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String("big/file.bin"), Body: bytes.NewReader(data),
		ChecksumAlgorithm: types.ChecksumAlgorithmCrc32})
	if err != nil {
		t.Fatalf("Upload: %v", err)
	}
	if !strings.HasSuffix(strings.Trim(aws.ToString(res.ETag), `"`), "-4") {
		t.Fatalf("multipart ETag = %s", aws.ToString(res.ETag))
	}
	if !bytes.Equal(get(t, ctx, c, bucket, "big/file.bin"), data) {
		t.Fatal("multipart content mismatch")
	}

	// Manual lifecycle: create, list, part copy, abort.
	cr, err := c.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{Bucket: aws.String(bucket), Key: aws.String("mp/manual")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.UploadPartCopy(ctx, &s3.UploadPartCopyInput{Bucket: aws.String(bucket), Key: aws.String("mp/manual"), UploadId: cr.UploadId,
		PartNumber: aws.Int32(1), CopySource: aws.String(bucket + "/big/file.bin"), CopySourceRange: aws.String("bytes=0-1023")}); err != nil {
		t.Fatalf("UploadPartCopy: %v", err)
	}
	lp, err := c.ListParts(ctx, &s3.ListPartsInput{Bucket: aws.String(bucket), Key: aws.String("mp/manual"), UploadId: cr.UploadId})
	if err != nil || len(lp.Parts) != 1 || aws.ToInt64(lp.Parts[0].Size) != 1024 {
		t.Fatalf("ListParts: %+v %v", lp, err)
	}
	lu, err := c.ListMultipartUploads(ctx, &s3.ListMultipartUploadsInput{Bucket: aws.String(bucket)})
	if err != nil || len(lu.Uploads) != 1 || aws.ToString(lu.Uploads[0].Key) != "mp/manual" {
		t.Fatalf("ListMultipartUploads: %+v %v", lu, err)
	}
	_, err = c.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{Bucket: aws.String(bucket), Key: aws.String("mp/manual"), UploadId: cr.UploadId,
		MultipartUpload: &types.CompletedMultipartUpload{Parts: []types.CompletedPart{{PartNumber: aws.Int32(1), ETag: aws.String(`"wrong"`)}}}})
	if apiCode(err) != "InvalidPart" {
		t.Fatalf("Complete with wrong ETag: %v", err)
	}
	if _, err := c.AbortMultipartUpload(ctx, &s3.AbortMultipartUploadInput{Bucket: aws.String(bucket), Key: aws.String("mp/manual"), UploadId: cr.UploadId}); err != nil {
		t.Fatalf("Abort: %v", err)
	}
	if _, err := c.ListParts(ctx, &s3.ListPartsInput{Bucket: aws.String(bucket), Key: aws.String("mp/manual"), UploadId: cr.UploadId}); apiCode(err) != "NoSuchUpload" {
		t.Fatalf("ListParts after abort: %v", err)
	}
}

func testPresigned(t *testing.T, ctx context.Context, c *s3.Client, ts *httptest.Server, bucket string) {
	ps := s3.NewPresignClient(c)
	preq, err := ps.PresignPutObject(ctx, &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String("presigned.txt")}, s3.WithPresignExpires(5*time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest(http.MethodPut, preq.URL, strings.NewReader("via presigned put"))
	for k, v := range preq.SignedHeader {
		if !strings.EqualFold(k, "host") {
			req.Header[k] = v
		}
	}
	resp, err := ts.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("presigned PUT status %d", resp.StatusCode)
	}
	greq, err := ps.PresignGetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("presigned.txt")})
	if err != nil {
		t.Fatal(err)
	}
	resp, err = ts.Client().Get(greq.URL)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || string(b) != "via presigned put" {
		t.Fatalf("presigned GET: %d %q", resp.StatusCode, b)
	}
	// Tampered URL.
	resp, err = ts.Client().Get(strings.Replace(greq.URL, "presigned.txt", "presigned.txx", 1))
	if err != nil {
		t.Fatal(err)
	}
	b, _ = io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 403 || !strings.Contains(string(b), "<Code>SignatureDoesNotMatch</Code>") {
		t.Fatalf("tampered presigned GET: %d %s", resp.StatusCode, b)
	}
}

func testListing(t *testing.T, ctx context.Context, c *s3.Client) {
	bucket := "it-listing"
	mustCreate(t, ctx, c, bucket)
	var want []string
	for i := 0; i < 1050; i++ {
		want = append(want, fmt.Sprintf("many/k%04d", i))
	}
	for i := 0; i < 5; i++ {
		want = append(want, fmt.Sprintf("many/sub%d/x", i))
	}
	want = append(want, "many-dash", "many.dot")
	sem := make(chan struct{}, 16)
	var wg sync.WaitGroup
	errCh := make(chan error, len(want))
	for _, k := range want {
		wg.Add(1)
		sem <- struct{}{}
		go func(k string) {
			defer wg.Done()
			defer func() { <-sem }()
			if _, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String(k), Body: strings.NewReader(k)}); err != nil {
				errCh <- err
			}
		}(k)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("PutObject: %v", err)
	}
	sort.Strings(want)

	// V2, no delimiter: all keys in byte order across pages.
	var got []string
	pages := 0
	p := s3.NewListObjectsV2Paginator(c, &s3.ListObjectsV2Input{Bucket: aws.String(bucket)})
	for p.HasMorePages() {
		page, err := p.NextPage(ctx)
		if err != nil {
			t.Fatalf("ListObjectsV2: %v", err)
		}
		pages++
		if aws.ToInt32(page.KeyCount) != int32(len(page.Contents)) {
			t.Fatalf("KeyCount %d != %d", aws.ToInt32(page.KeyCount), len(page.Contents))
		}
		for _, o := range page.Contents {
			got = append(got, aws.ToString(o.Key))
			if o.StorageClass != types.ObjectStorageClassStandard || !strings.HasPrefix(aws.ToString(o.ETag), `"`) {
				t.Fatalf("bad entry %+v", o)
			}
		}
	}
	if pages != 2 || strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("V2 listing: %d pages, %d keys (want %d)", pages, len(got), len(want))
	}

	// V2 with delimiter and small pages.
	var objs, prefixes []string
	p = s3.NewListObjectsV2Paginator(c, &s3.ListObjectsV2Input{Bucket: aws.String(bucket), Prefix: aws.String("many/"), Delimiter: aws.String("/"), MaxKeys: aws.Int32(400)})
	for p.HasMorePages() {
		page, err := p.NextPage(ctx)
		if err != nil {
			t.Fatal(err)
		}
		for _, o := range page.Contents {
			objs = append(objs, aws.ToString(o.Key))
		}
		for _, cp := range page.CommonPrefixes {
			prefixes = append(prefixes, aws.ToString(cp.Prefix))
		}
	}
	if len(objs) != 1050 || len(prefixes) != 5 || prefixes[0] != "many/sub0/" {
		t.Fatalf("delimiter listing: %d objects, prefixes %v", len(objs), prefixes)
	}

	// Top level with delimiter: "many-dash" < "many.dot" < "many/" in byte order.
	top, err := c.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String(bucket), Delimiter: aws.String("/")})
	if err != nil || len(top.Contents) != 2 || len(top.CommonPrefixes) != 1 || aws.ToString(top.CommonPrefixes[0].Prefix) != "many/" {
		t.Fatalf("top-level listing: %+v %v", top, err)
	}

	// max-keys=0
	zero, err := c.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String(bucket), MaxKeys: aws.Int32(0)})
	if err != nil || len(zero.Contents) != 0 || aws.ToBool(zero.IsTruncated) {
		t.Fatalf("max-keys=0: %+v %v", zero, err)
	}

	// StartAfter
	sa, err := c.ListObjectsV2(ctx, &s3.ListObjectsV2Input{Bucket: aws.String(bucket), StartAfter: aws.String("many/sub3/x")})
	if err != nil || len(sa.Contents) != 1 || aws.ToString(sa.Contents[0].Key) != "many/sub4/x" {
		t.Fatalf("start-after: %+v %v", sa, err)
	}

	// V1 with marker pagination.
	got = got[:0]
	marker := ""
	for {
		page, err := c.ListObjects(ctx, &s3.ListObjectsInput{Bucket: aws.String(bucket), Marker: aws.String(marker), MaxKeys: aws.Int32(500)})
		if err != nil {
			t.Fatalf("ListObjects: %v", err)
		}
		for _, o := range page.Contents {
			got = append(got, aws.ToString(o.Key))
			if o.Owner == nil {
				t.Fatal("V1 entries must include Owner")
			}
		}
		if !aws.ToBool(page.IsTruncated) {
			break
		}
		marker = got[len(got)-1]
	}
	if len(got) != len(want) {
		t.Fatalf("V1 listing returned %d keys, want %d", len(got), len(want))
	}
	// V1 with delimiter uses NextMarker.
	v1, err := c.ListObjects(ctx, &s3.ListObjectsInput{Bucket: aws.String(bucket), Prefix: aws.String("many/"), Delimiter: aws.String("/"), MaxKeys: aws.Int32(10)})
	if err != nil || !aws.ToBool(v1.IsTruncated) || aws.ToString(v1.NextMarker) != "many/k0009" {
		t.Fatalf("V1 NextMarker: %+v %v", v1, err)
	}
}

func testAuthFailures(t *testing.T, ctx context.Context, e *s3Env) {
	bad := e.client(e.http, e.ak, "wrong-secret")
	if _, err := bad.ListBuckets(ctx, &s3.ListBucketsInput{}); apiCode(err) != "SignatureDoesNotMatch" {
		t.Fatalf("wrong secret: %v", err)
	}
	unknown := e.client(e.http, "BDK_0000000000000000", "x")
	if _, err := unknown.ListBuckets(ctx, &s3.ListBucketsInput{}); apiCode(err) != "InvalidAccessKeyId" {
		t.Fatalf("unknown key: %v", err)
	}

	full := e.client(e.http, e.ak, e.sk)
	mustCreate(t, ctx, full, "auth-a")
	mustCreate(t, ctx, full, "auth-b")
	put(t, ctx, full, "auth-a", "k", []byte("v"))

	roKey, roSecret, err := db.CreateAPIKey("s3-it-ro", "read", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	ro := e.client(e.http, roKey.AccessKeyID, roSecret)
	if b := get(t, ctx, ro, "auth-a", "k"); string(b) != "v" {
		t.Fatalf("read-only GET: %q", b)
	}
	if _, err := ro.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("auth-a"), Key: aws.String("k2"), Body: strings.NewReader("x")}); apiCode(err) != "AccessDenied" {
		t.Fatalf("read-only PUT: %v", err)
	}

	scKey, scSecret, err := db.CreateAPIKey("s3-it-scoped", "read,write", "auth-a", nil)
	if err != nil {
		t.Fatal(err)
	}
	sc := e.client(e.http, scKey.AccessKeyID, scSecret)
	lb, err := sc.ListBuckets(ctx, &s3.ListBucketsInput{})
	if err != nil || len(lb.Buckets) != 1 || aws.ToString(lb.Buckets[0].Name) != "auth-a" {
		t.Fatalf("scoped ListBuckets: %+v %v", lb, err)
	}
	put(t, ctx, sc, "auth-a", "scoped", []byte("ok"))
	if _, err := sc.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("auth-b"), Key: aws.String("x"), Body: strings.NewReader("x")}); apiCode(err) != "AccessDenied" {
		t.Fatalf("scoped PUT other bucket: %v", err)
	}
	if _, err := sc.CopyObject(ctx, &s3.CopyObjectInput{Bucket: aws.String("auth-a"), Key: aws.String("c"), CopySource: aws.String("auth-b/whatever")}); apiCode(err) != "AccessDenied" {
		t.Fatalf("scoped copy from other bucket: %v", err)
	}
}

// testLegacyRoutes checks that non-SigV4 requests still reach the existing handlers.
func testLegacyRoutes(t *testing.T, e *s3Env) {
	resp, err := http.Get(e.http.URL + "/api/v1/buckets")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized || !strings.Contains(resp.Header.Get("Content-Type"), "json") {
		t.Fatalf("/api/v1/buckets unsigned: %d %s %s", resp.StatusCode, resp.Header.Get("Content-Type"), b)
	}
	resp, err = http.Get(e.http.URL + "/")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(resp.Header.Get("Content-Type"), "text/html") || resp.Header.Get("X-Amz-Request-Id") != "" {
		t.Fatalf("web UI: %d %s", resp.StatusCode, resp.Header.Get("Content-Type"))
	}
	// An unsigned GET of an S3-looking path is served by the web UI, not S3.
	resp, err = http.Get(e.http.URL + "/auth-a/k")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.Header.Get("X-Amz-Request-Id") != "" {
		t.Fatal("unsigned request was routed to the S3 gateway")
	}
	resp, err = http.Get(e.http.URL + "/health/live")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("/health/live: %d", resp.StatusCode)
	}
}

// TestS3AuthDisabled: with -api-auth=false, SigV4-shaped requests are served
// without verification (any secret works) and aws-chunked bodies are decoded.
func TestS3AuthDisabled(t *testing.T) {
	e := newS3Env(t, config.Flags{APIAuth: false})
	ctx := context.Background()
	c := e.client(e.https, "anything", "whatever")
	mustCreate(t, ctx, c, "noauth")
	put(t, ctx, c, "noauth", "k", []byte("chunked over tls"))
	if b := get(t, ctx, c, "noauth", "k"); string(b) != "chunked over tls" {
		t.Fatalf("got %q", b)
	}
	// Unsigned requests still go to the web UI.
	resp, err := e.https.Client().Get(e.https.URL + "/noauth/k")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.Header.Get("X-Amz-Request-Id") != "" {
		t.Fatal("unsigned request routed to S3")
	}
}

// TestS3MaxUploadSize: bodies over -max-upload-size get EntityTooLarge.
func TestS3MaxUploadSize(t *testing.T) {
	e := newS3Env(t, config.Flags{APIAuth: true, MaxUploadSize: 1024})
	ctx := context.Background()
	for _, ts := range []*httptest.Server{e.http, e.https} {
		c := e.client(ts, e.ak, e.sk)
		bucket := "limits"
		if ts == e.https {
			bucket = "limits-tls"
		}
		mustCreate(t, ctx, c, bucket)
		put(t, ctx, c, bucket, "small", make([]byte, 1024))
		_, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String("big"), Body: bytes.NewReader(make([]byte, 1025)),
			ChecksumAlgorithm: types.ChecksumAlgorithmCrc32})
		if apiCode(err) != "EntityTooLarge" {
			t.Fatalf("oversized PUT: %v", err)
		}
		if _, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String("big")}); httpStatus(err) != 404 {
			t.Fatalf("oversized object must not be stored: %v", err)
		}
	}
}
