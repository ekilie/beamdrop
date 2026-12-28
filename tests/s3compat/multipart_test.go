package s3compat

import (
	"bytes"
	"crypto/md5"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/feature/s3/manager"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

const mib = 1 << 20

// multipartETag computes the S3 multipart ETag (unquoted) for the given part sizes.
func multipartETag(data []byte, partSize int) string {
	var sums []byte
	n := 0
	for off := 0; off < len(data); off += partSize {
		end := min(off+partSize, len(data))
		s := md5.Sum(data[off:end])
		sums = append(sums, s[:]...)
		n++
	}
	s := md5.Sum(sums)
	return fmt.Sprintf("%s-%d", hex.EncodeToString(s[:]), n)
}

func TestMultipartUploader(t *testing.T) {
	c := client(t)
	bucket := newBucket(t)
	data := randomBytes(t, 20*mib)

	for _, tc := range []struct {
		name     string
		seekable bool
	}{{"Seekable", true}, {"Stream", false}} {
		t.Run(tc.name, func(t *testing.T) {
			key := "big/" + strings.ToLower(tc.name) + ".bin"
			up := manager.NewUploader(c, func(u *manager.Uploader) {
				u.PartSize = 5 * mib
				u.Concurrency = 3
			})
			var body io.Reader = bytes.NewReader(data)
			if !tc.seekable {
				body = io.MultiReader(body) // hides Seek: uploader buffers parts
			}
			out, err := up.Upload(ctx(t), &s3.PutObjectInput{
				Bucket: aws.String(bucket), Key: aws.String(key), Body: body,
				ContentType: aws.String("application/x-test-binary"),
				Metadata:    map[string]string{"kind": "multipart"},
			})
			requireNoErr(t, err, "manager.Uploader.Upload")
			want := quoted(multipartETag(data, 5*mib))
			eq(t, "ETag", str(out.ETag), want)
			if !strings.HasSuffix(str(out.ETag), `-4"`) {
				t.Fatalf("ETag %s lacks -4 part-count suffix", str(out.ETag))
			}
			h, err := c.HeadObject(ctx(t), &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)})
			requireNoErr(t, err, "HeadObject")
			eq(t, "Content-Length", i64(h.ContentLength), int64(len(data)))
			eq(t, "HEAD ETag", str(h.ETag), want)
			eq(t, "Content-Type", str(h.ContentType), "application/x-test-binary")
			eq(t, "x-amz-meta-kind", h.Metadata["kind"], "multipart")
			if got := getBytes(t, bucket, key); !bytes.Equal(got, data) {
				t.Fatalf("content mismatch after multipart: got %d bytes", len(got))
			}
			// Range across a part boundary.
			r, err := c.GetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String(key), Range: aws.String(fmt.Sprintf("bytes=%d-%d", 5*mib-10, 5*mib+9))})
			requireNoErr(t, err, "GetObject range")
			rb, _ := io.ReadAll(r.Body)
			r.Body.Close()
			if !bytes.Equal(rb, data[5*mib-10:5*mib+10]) {
				t.Fatal("range across part boundary mismatch")
			}
		})
	}
}

func TestMultipartManual(t *testing.T) {
	c := client(t)
	bucket := newBucket(t)
	part1 := randomBytes(t, 5*mib)
	part2 := randomBytes(t, 1*mib+7)

	create := func(t *testing.T, key string) string {
		t.Helper()
		out, err := c.CreateMultipartUpload(ctx(t), &s3.CreateMultipartUploadInput{
			Bucket: aws.String(bucket), Key: aws.String(key),
			ContentType: aws.String("application/x-manual"), Metadata: map[string]string{"m": "1"},
		})
		requireNoErr(t, err, "CreateMultipartUpload")
		eq(t, "Bucket", str(out.Bucket), bucket)
		eq(t, "Key", str(out.Key), key)
		if str(out.UploadId) == "" {
			t.Fatal("empty UploadId")
		}
		return str(out.UploadId)
	}
	uploadPart := func(t *testing.T, key, id string, n int32, b []byte) string {
		t.Helper()
		out, err := c.UploadPart(ctx(t), &s3.UploadPartInput{
			Bucket: aws.String(bucket), Key: aws.String(key), UploadId: aws.String(id), PartNumber: aws.Int32(n), Body: bytes.NewReader(b),
		})
		requireNoErr(t, err, fmt.Sprintf("UploadPart(%d)", n))
		eq(t, "part ETag", str(out.ETag), quoted(md5Hex(b)))
		return str(out.ETag)
	}
	complete := func(key, id string, parts ...types.CompletedPart) (*s3.CompleteMultipartUploadOutput, error) {
		return c.CompleteMultipartUpload(ctx(t), &s3.CompleteMultipartUploadInput{
			Bucket: aws.String(bucket), Key: aws.String(key), UploadId: aws.String(id),
			MultipartUpload: &types.CompletedMultipartUpload{Parts: parts},
		})
	}
	listUploads := func(t *testing.T) map[string]string {
		t.Helper()
		out, err := c.ListMultipartUploads(ctx(t), &s3.ListMultipartUploadsInput{Bucket: aws.String(bucket)})
		requireNoErr(t, err, "ListMultipartUploads")
		m := map[string]string{}
		for _, u := range out.Uploads {
			m[str(u.UploadId)] = str(u.Key)
		}
		return m
	}

	t.Run("CreateUploadListComplete", func(t *testing.T) {
		key := "manual/obj with space.bin"
		id := create(t, key)
		if got := listUploads(t)[id]; got != key {
			t.Fatalf("ListMultipartUploads: upload %s key = %q, want %q", id, got, key)
		}
		e1 := uploadPart(t, key, id, 1, part1)
		e2 := uploadPart(t, key, id, 2, part2)

		lp, err := c.ListParts(ctx(t), &s3.ListPartsInput{Bucket: aws.String(bucket), Key: aws.String(key), UploadId: aws.String(id)})
		requireNoErr(t, err, "ListParts")
		if len(lp.Parts) != 2 {
			t.Fatalf("ListParts: %d parts, want 2", len(lp.Parts))
		}
		eq(t, "part1 number", aws.ToInt32(lp.Parts[0].PartNumber), int32(1))
		eq(t, "part1 size", aws.ToInt64(lp.Parts[0].Size), int64(len(part1)))
		eq(t, "part1 etag", str(lp.Parts[0].ETag), e1)
		eq(t, "part2 number", aws.ToInt32(lp.Parts[1].PartNumber), int32(2))
		eq(t, "part2 size", aws.ToInt64(lp.Parts[1].Size), int64(len(part2)))
		eq(t, "part2 etag", str(lp.Parts[1].ETag), e2)

		out, err := complete(key, id,
			types.CompletedPart{PartNumber: aws.Int32(1), ETag: aws.String(e1)},
			types.CompletedPart{PartNumber: aws.Int32(2), ETag: aws.String(e2)})
		requireNoErr(t, err, "CompleteMultipartUpload")
		full := append(append([]byte(nil), part1...), part2...)
		eq(t, "ETag", str(out.ETag), quoted(multipartETag(full, 5*mib)))
		eq(t, "Key", str(out.Key), key)

		h, err := c.HeadObject(ctx(t), &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)})
		requireNoErr(t, err, "HeadObject")
		eq(t, "Content-Type", str(h.ContentType), "application/x-manual")
		eq(t, "x-amz-meta-m", h.Metadata["m"], "1")
		if !bytes.Equal(getBytes(t, bucket, key), full) {
			t.Fatal("content mismatch")
		}
		if _, ok := listUploads(t)[id]; ok {
			t.Fatal("completed upload still listed")
		}
	})
	t.Run("ReuploadPartReplaces", func(t *testing.T) {
		key := "manual/reupload"
		id := create(t, key)
		uploadPart(t, key, id, 1, randomBytes(t, 5*mib))
		e1 := uploadPart(t, key, id, 1, part1) // replaces part 1
		e2 := uploadPart(t, key, id, 2, part2)
		_, err := complete(key, id, types.CompletedPart{PartNumber: aws.Int32(1), ETag: aws.String(e1)}, types.CompletedPart{PartNumber: aws.Int32(2), ETag: aws.String(e2)})
		requireNoErr(t, err, "CompleteMultipartUpload")
		if !bytes.Equal(getBytes(t, bucket, key), append(append([]byte(nil), part1...), part2...)) {
			t.Fatal("content mismatch")
		}
	})
	t.Run("Abort", func(t *testing.T) {
		key := "manual/aborted"
		id := create(t, key)
		uploadPart(t, key, id, 1, part2)
		_, err := c.AbortMultipartUpload(ctx(t), &s3.AbortMultipartUploadInput{Bucket: aws.String(bucket), Key: aws.String(key), UploadId: aws.String(id)})
		requireNoErr(t, err, "AbortMultipartUpload")
		_, err = c.ListParts(ctx(t), &s3.ListPartsInput{Bucket: aws.String(bucket), Key: aws.String(key), UploadId: aws.String(id)})
		requireErr(t, err, http.StatusNotFound, "NoSuchUpload")
		if _, ok := listUploads(t)[id]; ok {
			t.Fatal("aborted upload still listed")
		}
		_, err = c.HeadObject(ctx(t), &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)})
		requireErr(t, err, http.StatusNotFound)
	})
	t.Run("UnknownUpload", func(t *testing.T) {
		_, err := c.UploadPart(ctx(t), &s3.UploadPartInput{Bucket: aws.String(bucket), Key: aws.String("x"), UploadId: aws.String("does-not-exist"), PartNumber: aws.Int32(1), Body: strings.NewReader("x")})
		requireErr(t, err, http.StatusNotFound, "NoSuchUpload")
	})
	t.Run("EntityTooSmall", func(t *testing.T) {
		key := "manual/small"
		id := create(t, key)
		small := randomBytes(t, 1*mib)
		e1 := uploadPart(t, key, id, 1, small)
		e2 := uploadPart(t, key, id, 2, small)
		_, err := complete(key, id, types.CompletedPart{PartNumber: aws.Int32(1), ETag: aws.String(e1)}, types.CompletedPart{PartNumber: aws.Int32(2), ETag: aws.String(e2)})
		requireErr(t, err, http.StatusBadRequest, "EntityTooSmall")
	})
	t.Run("InvalidPart", func(t *testing.T) {
		key := "manual/invalidpart"
		id := create(t, key)
		uploadPart(t, key, id, 1, part2)
		_, err := complete(key, id, types.CompletedPart{PartNumber: aws.Int32(1), ETag: aws.String(`"00000000000000000000000000000000"`)})
		requireErr(t, err, http.StatusBadRequest, "InvalidPart")
		_, err = complete(key, id, types.CompletedPart{PartNumber: aws.Int32(7), ETag: aws.String(quoted(md5Hex(part2)))})
		requireErr(t, err, http.StatusBadRequest, "InvalidPart")
	})
	t.Run("InvalidPartOrder", func(t *testing.T) {
		key := "manual/order"
		id := create(t, key)
		e1 := uploadPart(t, key, id, 1, part1)
		e2 := uploadPart(t, key, id, 2, part2)
		_, err := complete(key, id, types.CompletedPart{PartNumber: aws.Int32(2), ETag: aws.String(e2)}, types.CompletedPart{PartNumber: aws.Int32(1), ETag: aws.String(e1)})
		requireErr(t, err, http.StatusBadRequest, "InvalidPartOrder")
	})
}

func TestMultipartSurvivesRestart(t *testing.T) {
	if env.server == nil {
		t.Skip("needs a locally started server")
	}
	c := client(t)
	bucket := newBucket(t)
	key := "restart.bin"
	part1 := randomBytes(t, 5*mib)
	part2 := randomBytes(t, 100)

	cr, err := c.CreateMultipartUpload(ctx(t), &s3.CreateMultipartUploadInput{Bucket: aws.String(bucket), Key: aws.String(key)})
	requireNoErr(t, err, "CreateMultipartUpload")
	p1, err := c.UploadPart(ctx(t), &s3.UploadPartInput{Bucket: aws.String(bucket), Key: aws.String(key), UploadId: cr.UploadId, PartNumber: aws.Int32(1), Body: bytes.NewReader(part1)})
	requireNoErr(t, err, "UploadPart 1")

	if err := env.server.restart(); err != nil {
		env.server.dumpLog()
		t.Fatalf("restart: %v", err)
	}

	p2, err := c.UploadPart(ctx(t), &s3.UploadPartInput{Bucket: aws.String(bucket), Key: aws.String(key), UploadId: cr.UploadId, PartNumber: aws.Int32(2), Body: bytes.NewReader(part2)})
	requireNoErr(t, err, "UploadPart 2 after restart")
	_, err = c.CompleteMultipartUpload(ctx(t), &s3.CompleteMultipartUploadInput{
		Bucket: aws.String(bucket), Key: aws.String(key), UploadId: cr.UploadId,
		MultipartUpload: &types.CompletedMultipartUpload{Parts: []types.CompletedPart{
			{PartNumber: aws.Int32(1), ETag: p1.ETag}, {PartNumber: aws.Int32(2), ETag: p2.ETag},
		}},
	})
	requireNoErr(t, err, "CompleteMultipartUpload after restart")
	if !bytes.Equal(getBytes(t, bucket, key), append(append([]byte(nil), part1...), part2...)) {
		t.Fatal("content mismatch")
	}
}
