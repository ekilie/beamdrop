package s3compat

import (
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

// copySource builds an x-amz-copy-source value: "bucket/key", URL-encoded
// (spaces as %20, '+' as %2B, '/' kept).
func copySource(bucket, key string) string {
	enc := strings.ReplaceAll(url.QueryEscape(key), "+", "%20")
	enc = strings.ReplaceAll(enc, "%2F", "/")
	return bucket + "/" + enc
}

func TestCopyObject(t *testing.T) {
	c := client(t)
	src := newBucket(t)
	dst := newBucket(t)
	const body = "copy me please"

	_, err := c.PutObject(ctx(t), &s3.PutObjectInput{
		Bucket: aws.String(src), Key: aws.String("orig.txt"), Body: strings.NewReader(body),
		ContentType: aws.String("text/x-original"), Metadata: map[string]string{"origin": "src"},
		CacheControl: aws.String("no-cache"),
	})
	requireNoErr(t, err, "PutObject")

	t.Run("CopyDirective", func(t *testing.T) {
		out, err := c.CopyObject(ctx(t), &s3.CopyObjectInput{
			Bucket: aws.String(src), Key: aws.String("copy.txt"), CopySource: aws.String(copySource(src, "orig.txt")),
		})
		requireNoErr(t, err, "CopyObject")
		if out.CopyObjectResult == nil || str(out.CopyObjectResult.ETag) != quoted(md5Hex([]byte(body))) {
			t.Fatalf("CopyObjectResult.ETag = %+v, want %s", out.CopyObjectResult, quoted(md5Hex([]byte(body))))
		}
		if out.CopyObjectResult.LastModified == nil {
			t.Error("CopyObjectResult.LastModified missing")
		}
		h, err := c.HeadObject(ctx(t), &s3.HeadObjectInput{Bucket: aws.String(src), Key: aws.String("copy.txt")})
		requireNoErr(t, err, "HeadObject")
		eq(t, "Content-Type", str(h.ContentType), "text/x-original")
		eq(t, "Cache-Control", str(h.CacheControl), "no-cache")
		eq(t, "x-amz-meta-origin", h.Metadata["origin"], "src")
		eq(t, "body", getString(t, src, "copy.txt"), body)
	})
	t.Run("ReplaceDirective", func(t *testing.T) {
		_, err := c.CopyObject(ctx(t), &s3.CopyObjectInput{
			Bucket: aws.String(src), Key: aws.String("replaced.txt"), CopySource: aws.String(copySource(src, "orig.txt")),
			MetadataDirective: types.MetadataDirectiveReplace,
			ContentType:       aws.String("application/x-replaced"),
			Metadata:          map[string]string{"origin": "replaced", "extra": "1"},
		})
		requireNoErr(t, err, "CopyObject REPLACE")
		h, err := c.HeadObject(ctx(t), &s3.HeadObjectInput{Bucket: aws.String(src), Key: aws.String("replaced.txt")})
		requireNoErr(t, err, "HeadObject")
		eq(t, "Content-Type", str(h.ContentType), "application/x-replaced")
		eq(t, "x-amz-meta-origin", h.Metadata["origin"], "replaced")
		eq(t, "x-amz-meta-extra", h.Metadata["extra"], "1")
		eq(t, "Cache-Control (not carried over)", str(h.CacheControl), "")
		eq(t, "body", getString(t, src, "replaced.txt"), body)
	})
	t.Run("InPlaceReplaceMetadata", func(t *testing.T) {
		putString(t, src, "self.txt", "self")
		_, err := c.CopyObject(ctx(t), &s3.CopyObjectInput{
			Bucket: aws.String(src), Key: aws.String("self.txt"), CopySource: aws.String(copySource(src, "self.txt")),
			MetadataDirective: types.MetadataDirectiveReplace, Metadata: map[string]string{"v": "2"},
		})
		requireNoErr(t, err, "CopyObject onto itself with REPLACE")
		h, err := c.HeadObject(ctx(t), &s3.HeadObjectInput{Bucket: aws.String(src), Key: aws.String("self.txt")})
		requireNoErr(t, err, "HeadObject")
		eq(t, "x-amz-meta-v", h.Metadata["v"], "2")
		eq(t, "body", getString(t, src, "self.txt"), "self")
	})
	t.Run("CrossBucket", func(t *testing.T) {
		_, err := c.CopyObject(ctx(t), &s3.CopyObjectInput{
			Bucket: aws.String(dst), Key: aws.String("nested/dir/x.txt"), CopySource: aws.String(copySource(src, "orig.txt")),
		})
		requireNoErr(t, err, "CopyObject cross-bucket")
		eq(t, "body", getString(t, dst, "nested/dir/x.txt"), body)
	})
	t.Run("SpecialCharacterSource", func(t *testing.T) {
		k := "dir with space/a+b ñ%.txt"
		putString(t, src, k, "special")
		_, err := c.CopyObject(ctx(t), &s3.CopyObjectInput{
			Bucket: aws.String(dst), Key: aws.String("special copy+.txt"), CopySource: aws.String(copySource(src, k)),
		})
		requireNoErr(t, err, "CopyObject special key")
		eq(t, "body", getString(t, dst, "special copy+.txt"), "special")
	})
	t.Run("MissingSource", func(t *testing.T) {
		_, err := c.CopyObject(ctx(t), &s3.CopyObjectInput{
			Bucket: aws.String(dst), Key: aws.String("y"), CopySource: aws.String(copySource(src, "does-not-exist")),
		})
		requireErr(t, err, http.StatusNotFound, "NoSuchKey")
	})
}

func TestDeleteObjects(t *testing.T) {
	c := client(t)
	bucket := newBucket(t)

	t.Run("Verbose", func(t *testing.T) {
		keys := []string{"d/1", "d/2", "d/3 with space", "d/ü+"}
		for _, k := range keys {
			putString(t, bucket, k, k)
		}
		ids := []types.ObjectIdentifier{{Key: aws.String("d/missing")}}
		for _, k := range keys {
			ids = append(ids, types.ObjectIdentifier{Key: aws.String(k)})
		}
		out, err := c.DeleteObjects(ctx(t), &s3.DeleteObjectsInput{Bucket: aws.String(bucket), Delete: &types.Delete{Objects: ids}})
		requireNoErr(t, err, "DeleteObjects")
		if len(out.Errors) != 0 {
			t.Fatalf("DeleteObjects errors: %+v", out.Errors)
		}
		deleted := map[string]bool{}
		for _, d := range out.Deleted {
			deleted[str(d.Key)] = true
		}
		for _, id := range ids { // a missing key is reported as deleted too
			if !deleted[str(id.Key)] {
				t.Errorf("key %q not reported in Deleted (%v)", str(id.Key), deleted)
			}
		}
		if left := listAllV2(t, bucket, &s3.ListObjectsV2Input{Prefix: aws.String("d/")}); len(left) != 0 {
			t.Fatalf("objects left after DeleteObjects: %q", left)
		}
	})
	t.Run("Quiet", func(t *testing.T) {
		var ids []types.ObjectIdentifier
		for _, k := range []string{"q/1", "q/2", "q/3"} {
			putString(t, bucket, k, k)
			ids = append(ids, types.ObjectIdentifier{Key: aws.String(k)})
		}
		out, err := c.DeleteObjects(ctx(t), &s3.DeleteObjectsInput{Bucket: aws.String(bucket), Delete: &types.Delete{Objects: ids, Quiet: aws.Bool(true)}})
		requireNoErr(t, err, "DeleteObjects quiet")
		if len(out.Deleted) != 0 || len(out.Errors) != 0 {
			t.Fatalf("quiet mode: Deleted=%d Errors=%+v, want none", len(out.Deleted), out.Errors)
		}
		if left := listAllV2(t, bucket, &s3.ListObjectsV2Input{Prefix: aws.String("q/")}); len(left) != 0 {
			t.Fatalf("objects left after quiet DeleteObjects: %q", left)
		}
	})
	t.Run("MissingBucket", func(t *testing.T) {
		_, err := c.DeleteObjects(ctx(t), &s3.DeleteObjectsInput{Bucket: aws.String(bucket + "-missing"), Delete: &types.Delete{Objects: []types.ObjectIdentifier{{Key: aws.String("x")}}}})
		requireErr(t, err, http.StatusNotFound, "NoSuchBucket")
	})
}
