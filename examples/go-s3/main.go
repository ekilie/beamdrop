// Basic S3 walkthrough against a Beamdrop server using the AWS SDK for Go v2.
//
// Covers: bucket create/reuse, PutObject, HeadObject, GetObject (incl. 404
// handling), ListObjectsV2 with a paginator, CopyObject, ListBuckets and
// batch DeleteObjects.
//
// Configuration comes from the environment (or a .env file next to this
// file) — see .env.example:
//
//	BEAMDROP_BASE_URL       e.g. http://localhost:7777
//	BEAMDROP_ACCESS_KEY_ID  e.g. BDK_a1b2c3d4e5f6a7b8   (API key id)
//	BEAMDROP_SECRET_KEY     e.g. sk_your_secret_key     (API key secret)
//	BEAMDROP_BUCKET         optional, default beamdrop-go-s3-example
//	BEAMDROP_CLEANUP        optional, "true" deletes the demo objects at the end
package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log"
	"os"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
	"github.com/joho/godotenv"
)

// ── helpers ──────────────────────────────────────────────────────────────

func logStep(name string) {
	log.Printf("\n== %s ==", name)
}

func requiredEnv(key string) string {
	v := trimSpace(os.Getenv(key))
	if v == "" {
		log.Fatalf("missing required environment variable %s", key)
	}
	return v
}

func optionalEnv(key, fallback string) string {
	if v := trimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func trimSpace(s string) string {
	start := 0
	for start < len(s) && isSpace(s[start]) {
		start++
	}
	end := len(s)
	for end > start && isSpace(s[end-1]) {
		end--
	}
	return s[start:end]
}

func isSpace(b byte) bool {
	return b == ' ' || b == '\t' || b == '\n' || b == '\r'
}

// ── config ───────────────────────────────────────────────────────────────

type exampleConfig struct {
	endpoint  string
	accessKey string
	secretKey string
	bucket    string
	cleanup   bool
}

func loadConfig() exampleConfig {
	return exampleConfig{
		endpoint:  requiredEnv("BEAMDROP_BASE_URL"),
		accessKey: requiredEnv("BEAMDROP_ACCESS_KEY_ID"),
		secretKey: requiredEnv("BEAMDROP_SECRET_KEY"),
		bucket:    optionalEnv("BEAMDROP_BUCKET", "beamdrop-go-s3-example"),
		cleanup:   optionalEnv("BEAMDROP_CLEANUP", "false") == "true",
	}
}

// newS3Client builds an S3 client pointed at Beamdrop. The three things that
// matter for Beamdrop (or any S3-compatible store) are:
//
//   - the endpoint (BaseEndpoint) — your Beamdrop URL,
//   - path-style addressing (UsePathStyle) — virtual-host style is not
//     supported, the bucket is the first path segment,
//   - static credentials — an API key from the Keys page: access key id is
//     the BDK_... id, the secret is the sk_... secret.
//
// Region: Beamdrop accepts any region in the signature; us-east-1 is the
// convention used throughout its docs.
func newS3Client(ctx context.Context, cfg exampleConfig) (*s3.Client, error) {
	awsCfg, err := config.LoadDefaultConfig(ctx, config.WithRegion("us-east-1"))
	if err != nil {
		return nil, err
	}
	return s3.NewFromConfig(awsCfg, func(o *s3.Options) {
		o.BaseEndpoint = aws.String(cfg.endpoint)
		o.UsePathStyle = true
		o.Credentials = credentials.NewStaticCredentialsProvider(cfg.accessKey, cfg.secretKey, "")
	}), nil
}

// errorCode extracts the S3 error code (e.g. "NoSuchKey") from an SDK error.
func errorCode(err error) string {
	var apiErr smithy.APIError
	if errors.As(err, &apiErr) {
		return apiErr.ErrorCode()
	}
	return ""
}

// ── main ─────────────────────────────────────────────────────────────────

func main() {
	log.SetFlags(0)
	_ = godotenv.Load()

	cfg := loadConfig()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	client, err := newS3Client(ctx, cfg)
	if err != nil {
		log.Fatal(err)
	}

	// 1. create the bucket (idempotent)
	logStep("creating bucket (idempotent)")
	if _, err = client.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String(cfg.bucket)}); err != nil {
		// Beamdrop answers 409 BucketAlreadyOwnedByYou when it already exists.
		if code := errorCode(err); code != "BucketAlreadyOwnedByYou" {
			log.Fatal(err)
		}
		log.Printf("bucket %q already exists", cfg.bucket)
	} else {
		log.Printf("bucket %q created", cfg.bucket)
	}

	// 2. put an object with content type and user metadata
	logStep("putting object")
	hello := "hello beamdrop over the S3 wire protocol\n"
	if _, err = client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:      aws.String(cfg.bucket),
		Key:         aws.String("demo/hello.txt"),
		Body:        bytes.NewReader([]byte(hello)),
		ContentType: aws.String("text/plain; charset=utf-8"),
		Metadata:    map[string]string{"origin": "go-s3-example"},
	}); err != nil {
		log.Fatal(err)
	}
	log.Printf("uploaded demo/hello.txt (%d bytes)", len(hello))

	// 3. head the object to read its metadata
	logStep("heading object")
	head, err := client.HeadObject(ctx, &s3.HeadObjectInput{
		Bucket: aws.String(cfg.bucket),
		Key:    aws.String("demo/hello.txt"),
	})
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("contentType=%s length=%d etag=%s meta.origin=%s",
		aws.ToString(head.ContentType), aws.ToInt64(head.ContentLength),
		aws.ToString(head.ETag), head.Metadata["origin"])

	// 4. get the object back (incl. 404 handling)
	logStep("getting object")
	got, err := client.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(cfg.bucket),
		Key:    aws.String("demo/hello.txt"),
	})
	if err != nil {
		log.Fatal(err)
	}
	body, err := io.ReadAll(got.Body)
	got.Body.Close()
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("body=%q", bytes.TrimSuffix(body, []byte("\n")))

	// 5. handle a missing object gracefully (NoSuchKey / NotFound)
	logStep("heading a missing object")
	_, err = client.HeadObject(ctx, &s3.HeadObjectInput{
		Bucket: aws.String(cfg.bucket),
		Key:    aws.String("demo/does-not-exist.txt"),
	})
	switch errorCode(err) {
	case "NotFound", "NoSuchKey":
		log.Print("object not found (handled)")
	default:
		if err != nil {
			log.Fatal(err)
		}
		log.Print("unexpected: object exists")
	}

	// 6. list objects with a paginator (prefix + delimiter like "folders")
	logStep("listing objects")
	paginator := s3.NewListObjectsV2Paginator(client, &s3.ListObjectsV2Input{
		Bucket:    aws.String(cfg.bucket),
		Prefix:    aws.String("demo/"),
		Delimiter: aws.String("/"),
	})
	for paginator.HasMorePages() {
		page, err := paginator.NextPage(ctx)
		if err != nil {
			log.Fatal(err)
		}
		for _, obj := range page.Contents {
			log.Printf("object: %s size=%d etag=%s", aws.ToString(obj.Key), aws.ToInt64(obj.Size), aws.ToString(obj.ETag))
		}
		for _, p := range page.CommonPrefixes {
			log.Printf("prefix: %s", aws.ToString(p.Prefix))
		}
	}

	// 7. copy the object (server side)
	logStep("copying object")
	copySource := cfg.bucket + "/demo/hello.txt"
	if _, err = client.CopyObject(ctx, &s3.CopyObjectInput{
		Bucket:     aws.String(cfg.bucket),
		Key:        aws.String("demo/hello-copy.txt"),
		CopySource: aws.String(copySource),
	}); err != nil {
		log.Fatal(err)
	}
	log.Printf("copied to demo/hello-copy.txt")

	// 8. list the buckets
	logStep("listing buckets")
	buckets, err := client.ListBuckets(ctx, &s3.ListBucketsInput{})
	if err != nil {
		log.Fatal(err)
	}
	for _, b := range buckets.Buckets {
		log.Printf("bucket: %s created=%s", aws.ToString(b.Name), aws.ToTime(b.CreationDate).Format(time.RFC3339))
	}

	// 9. batch delete the demo objects
	logStep("deleting demo objects")
	out, err := client.DeleteObjects(ctx, &s3.DeleteObjectsInput{
		Bucket: aws.String(cfg.bucket),
		Delete: &types.Delete{Objects: []types.ObjectIdentifier{
			{Key: aws.String("demo/hello.txt")},
			{Key: aws.String("demo/hello-copy.txt")},
		}},
	})
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("deleted %d objects", len(out.Deleted))

	// 10. optional cleanup of everything created by this example
	if cfg.cleanup {
		logStep("cleanup (BEAMDROP_CLEANUP=true)")
		if _, err = client.DeleteObject(ctx, &s3.DeleteObjectInput{
			Bucket: aws.String(cfg.bucket),
			Key:    aws.String("demo/does-not-exist.txt"),
		}); err != nil && errorCode(err) == "" {
			log.Fatal(err)
		} // delete the failed-head key too, ignoring "not found"
		if _, err = client.DeleteBucket(ctx, &s3.DeleteBucketInput{Bucket: aws.String(cfg.bucket)}); err != nil {
			log.Fatal(err)
		}
		log.Printf("deleted bucket %q", cfg.bucket)
	}

	log.Print("\nexample completed successfully")
}
