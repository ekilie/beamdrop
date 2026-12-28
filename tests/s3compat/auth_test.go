package s3compat

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	v4 "github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// rawSigned sends a header-signed SigV4 request built by hand, bypassing the SDK
// client (no retries, no clock-skew correction).
func rawSigned(t testing.TB, method, pathAndQuery string, body []byte, at time.Time, accessKey, secretKey string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(method, env.Endpoint+pathAndQuery, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(body)
	hash := hex.EncodeToString(sum[:])
	req.Header.Set("X-Amz-Content-Sha256", hash)
	err = v4.NewSigner().SignHTTP(ctx(t), aws.Credentials{AccessKeyID: accessKey, SecretAccessKey: secretKey}, req, hash, "s3", region, at)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, pathAndQuery, err)
	}
	return resp
}

func TestAuthNegative(t *testing.T) {
	bucket := newBucket(t)
	putString(t, bucket, "obj.txt", "x")

	t.Run("WrongSecret", func(t *testing.T) {
		c := newClientWith(t, env.AccessKey, env.SecretKey+"x")
		_, err := c.ListBuckets(ctx(t), &s3.ListBucketsInput{})
		requireErr(t, err, http.StatusForbidden, "SignatureDoesNotMatch")
		_, err = c.GetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("obj.txt")})
		requireErr(t, err, http.StatusForbidden, "SignatureDoesNotMatch")
	})
	t.Run("UnknownAccessKey", func(t *testing.T) {
		c := newClientWith(t, "AKIDOESNOTEXIST00000", "secretsecretsecretsecretsecretsecret0000")
		_, err := c.ListBuckets(ctx(t), &s3.ListBucketsInput{})
		requireErr(t, err, http.StatusForbidden, "InvalidAccessKeyId")
	})
	t.Run("ClockSkew", func(t *testing.T) {
		resp := rawSigned(t, http.MethodGet, "/", nil, time.Now().Add(-30*time.Minute), env.AccessKey, env.SecretKey)
		requireXMLError(t, resp, http.StatusForbidden, "RequestTimeTooSkewed")
	})
	t.Run("RawSignedOK", func(t *testing.T) {
		resp := rawSigned(t, http.MethodGet, "/"+bucket+"/obj.txt", nil, time.Now(), env.AccessKey, env.SecretKey)
		defer resp.Body.Close()
		eq(t, "status", resp.StatusCode, http.StatusOK)
	})
	t.Run("PayloadHashMismatch", func(t *testing.T) {
		req, _ := http.NewRequest(http.MethodPut, env.Endpoint+"/"+bucket+"/hash.txt", strings.NewReader("actual body"))
		sum := sha256.Sum256([]byte("different body"))
		hash := hex.EncodeToString(sum[:])
		req.Header.Set("X-Amz-Content-Sha256", hash)
		if err := v4.NewSigner().SignHTTP(ctx(t), aws.Credentials{AccessKeyID: env.AccessKey, SecretAccessKey: env.SecretKey}, req, hash, "s3", region, time.Now()); err != nil {
			t.Fatal(err)
		}
		resp, err := httpClient.Do(req)
		requireNoErr(t, err, "PUT")
		requireXMLError(t, resp, http.StatusBadRequest, "XAmzContentSHA256Mismatch")
	})
}

func TestErrorXML(t *testing.T) {
	bucket := newBucket(t)
	for _, tc := range []struct {
		name, method, path string
		status             int
		code               string
	}{
		{"NoSuchBucket", http.MethodGet, "/bd-no-such-bucket-" + randHex(4) + "?list-type=2", http.StatusNotFound, "NoSuchBucket"},
		{"NoSuchKey", http.MethodGet, "/" + bucket + "/missing-key", http.StatusNotFound, "NoSuchKey"},
		{"NoSuchUpload", http.MethodGet, "/" + bucket + "/k?uploadId=nope", http.StatusNotFound, "NoSuchUpload"},
		{"InvalidBucketName", http.MethodPut, "/Bad_Bucket", http.StatusBadRequest, "InvalidBucketName"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			resp := rawSigned(t, tc.method, tc.path, nil, time.Now(), env.AccessKey, env.SecretKey)
			if resp.Header.Get("x-amz-request-id") == "" {
				t.Errorf("x-amz-request-id header missing")
			}
			e := requireXMLError(t, resp, tc.status, tc.code)
			if e.Message == "" {
				t.Errorf("error Message empty")
			}
		})
	}
}

func TestPermissions(t *testing.T) {
	bucket := newBucket(t)
	other := newBucket(t)
	putString(t, bucket, "readable.txt", "r")
	putString(t, other, "other.txt", "o")

	t.Run("ReadOnlyKey", func(t *testing.T) {
		k := mustCreateKey(t, keyRequest{Permissions: "read"})
		c := newClientWith(t, k.AccessKeyID, k.SecretKey)
		_, err := c.ListBuckets(ctx(t), &s3.ListBucketsInput{})
		requireNoErr(t, err, "ListBuckets (read)")
		out, err := c.GetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("readable.txt")})
		requireNoErr(t, err, "GetObject (read)")
		out.Body.Close()
		_, err = c.PutObject(ctx(t), &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String("nope.txt"), Body: strings.NewReader("w")})
		requireErr(t, err, http.StatusForbidden, "AccessDenied")
		_, err = c.DeleteObject(ctx(t), &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: aws.String("readable.txt")})
		requireErr(t, err, http.StatusForbidden, "AccessDenied")
		_, err = c.CreateBucket(ctx(t), &s3.CreateBucketInput{Bucket: aws.String(bucketName(t))})
		requireErr(t, err, http.StatusForbidden, "AccessDenied")
		_, err = c.CreateMultipartUpload(ctx(t), &s3.CreateMultipartUploadInput{Bucket: aws.String(bucket), Key: aws.String("mp")})
		requireErr(t, err, http.StatusForbidden, "AccessDenied")
		eq(t, "object still present", getString(t, bucket, "readable.txt"), "r")
	})
	t.Run("BucketScopedKey", func(t *testing.T) {
		k := mustCreateKey(t, keyRequest{Permissions: "read,write", BucketScope: bucket})
		c := newClientWith(t, k.AccessKeyID, k.SecretKey)

		_, err := c.PutObject(ctx(t), &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String("scoped.txt"), Body: strings.NewReader("s")})
		requireNoErr(t, err, "PutObject in scoped bucket")
		out, err := c.GetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("scoped.txt")})
		requireNoErr(t, err, "GetObject in scoped bucket")
		out.Body.Close()
		_, err = c.ListObjectsV2(ctx(t), &s3.ListObjectsV2Input{Bucket: aws.String(bucket)})
		requireNoErr(t, err, "ListObjectsV2 in scoped bucket")

		_, err = c.GetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(other), Key: aws.String("other.txt")})
		requireErr(t, err, http.StatusForbidden, "AccessDenied")
		_, err = c.PutObject(ctx(t), &s3.PutObjectInput{Bucket: aws.String(other), Key: aws.String("x"), Body: strings.NewReader("x")})
		requireErr(t, err, http.StatusForbidden, "AccessDenied")
		_, err = c.ListObjectsV2(ctx(t), &s3.ListObjectsV2Input{Bucket: aws.String(other)})
		requireErr(t, err, http.StatusForbidden, "AccessDenied")
		_, err = c.CopyObject(ctx(t), &s3.CopyObjectInput{Bucket: aws.String(bucket), Key: aws.String("stolen"), CopySource: aws.String(copySource(other, "other.txt"))})
		requireErr(t, err, http.StatusForbidden, "AccessDenied")

		lb, err := c.ListBuckets(ctx(t), &s3.ListBucketsInput{})
		requireNoErr(t, err, "ListBuckets (scoped)")
		var names []string
		for _, b := range lb.Buckets {
			names = append(names, str(b.Name))
		}
		eqStrings(t, "scoped ListBuckets", names, []string{bucket})
	})
}
