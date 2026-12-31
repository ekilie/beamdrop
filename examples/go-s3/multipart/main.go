// Multipart upload and download against a Beamdrop server using the AWS SDK
// for Go v2 high-level transfer manager.
//
// Beamdrop supports the full S3 multipart API (CreateMultipartUpload,
// UploadPart, CompleteMultipartUpload, ...), so files larger than the 5 MiB
// part size are automatically split, uploaded in parallel parts and reassembled
// server side. Files uploaded through S3 appear in the web UI like any other
// object.
//
// Run: go run ./examples/go-s3/multipart
//
// Configuration comes from the environment (or a .env file next to
// examples/go-s3) — see .env.example:
//
//	BEAMDROP_BASE_URL       e.g. http://localhost:7777
//	BEAMDROP_ACCESS_KEY_ID  BDK_... API key id
//	BEAMDROP_SECRET_KEY     sk_... API key secret
//	BEAMDROP_BUCKET         optional, default beamdrop-go-s3-example
//	BEAMDROP_CLEANUP        optional, "true" deletes the demo objects at the end
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"log"
	"os"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/feature/s3/manager"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
	"github.com/joho/godotenv"
)

// payloadSize is 12 MiB: with the 5 MiB default part size the uploader will
// use 3 parts (5 + 5 + 2), which exercises multipart without huge fixtures.
const payloadSize = 12 << 20

func logStep(name string) {
	log.Printf("\n== %s ==", name)
}

func requiredEnv(key string) string {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		log.Fatalf("missing required environment variable %s", key)
	}
	return v
}

func optionalEnv(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func newS3Client(ctx context.Context, endpoint, accessKey, secretKey string) (*s3.Client, error) {
	awsCfg, err := config.LoadDefaultConfig(ctx, config.WithRegion("us-east-1"))
	if err != nil {
		return nil, err
	}
	return s3.NewFromConfig(awsCfg, func(o *s3.Options) {
		o.BaseEndpoint = aws.String(endpoint)
		o.UsePathStyle = true
		o.Credentials = credentials.NewStaticCredentialsProvider(accessKey, secretKey, "")
	}), nil
}

func alreadyExists(err error) bool {
	var apiErr smithy.APIError
	return errors.As(err, &apiErr) && apiErr.ErrorCode() == "BucketAlreadyOwnedByYou"
}

func main() {
	log.SetFlags(0)
	_ = godotenv.Load()

	endpoint := requiredEnv("BEAMDROP_BASE_URL")
	accessKey := requiredEnv("BEAMDROP_ACCESS_KEY_ID")
	secretKey := requiredEnv("BEAMDROP_SECRET_KEY")
	bucket := optionalEnv("BEAMDROP_BUCKET", "beamdrop-go-s3-example")
	cleanup := optionalEnv("BEAMDROP_CLEANUP", "false") == "true"
	key := "demo/multipart-demo.bin"

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()

	s3Client, err := newS3Client(ctx, endpoint, accessKey, secretKey)
	if err != nil {
		log.Fatal(err)
	}

	// 1. make sure the bucket exists
	logStep("creating bucket (idempotent)")
	if _, err = s3Client.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String(bucket)}); err != nil {
		if !alreadyExists(err) {
			log.Fatal(err)
		}
		log.Printf("bucket %q already exists", bucket)
	}

	// 2. build a random payload so the upload is not trivially compressible
	payload := make([]byte, payloadSize)
	if _, err = rand.Read(payload); err != nil {
		log.Fatal(err)
	}

	// 3. multipart upload via the transfer manager (parallel parts)
	logStep("uploading via manager.Uploader (automatic multipart)")
	uploader := manager.NewUploader(s3Client)
	up, err := uploader.Upload(ctx, &s3.PutObjectInput{
		Bucket:      aws.String(bucket),
		Key:         aws.String(key),
		Body:        bytes.NewReader(payload),
		ContentType: aws.String("application/octet-stream"),
	})
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("uploaded %s: etag=%s", key, aws.ToString(up.ETag))

	// 4. download it back with the transfer manager (ranged GETs)
	logStep("downloading via manager.Downloader")
	buf := manager.NewWriteAtBuffer([]byte{})
	downloader := manager.NewDownloader(s3Client)
	if _, err = downloader.Download(ctx, buf, &s3.GetObjectInput{
		Bucket: aws.String(bucket),
		Key:    aws.String(key),
	}); err != nil {
		log.Fatal(err)
	}
	if !bytes.Equal(buf.Bytes(), payload) {
		log.Fatalf("round-trip mismatch: got %d bytes, want %d", len(buf.Bytes()), len(payload))
	}
	log.Printf("round-trip verified: %d bytes identical", len(buf.Bytes()))

	// 5. explicit multipart for full control over the low-level API
	logStep("manual multipart (Create / UploadPart / Complete)")
	createOut, err := s3Client.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{
		Bucket:      aws.String(bucket),
		Key:         aws.String(key + "-manual"),
		ContentType: aws.String("application/octet-stream"),
	})
	if err != nil {
		log.Fatal(err)
	}
	uploadID := createOut.UploadId

	var parts []types.CompletedPart
	chunks := [][]byte{payload[:5<<20], payload[5<<20:]} // part 1: 5 MiB, part 2: the rest
	for i, chunk := range chunks {
		partOut, err := s3Client.UploadPart(ctx, &s3.UploadPartInput{
			Bucket:     aws.String(bucket),
			Key:        aws.String(key + "-manual"),
			UploadId:   uploadID,
			PartNumber: aws.Int32(int32(i + 1)),
			Body:       bytes.NewReader(chunk),
		})
		if err != nil {
			log.Fatal(err)
		}
		parts = append(parts, types.CompletedPart{
			PartNumber: aws.Int32(int32(i + 1)),
			ETag:       partOut.ETag,
		})
		log.Printf("part %d uploaded: %d bytes, etag=%s", i+1, len(chunk), aws.ToString(partOut.ETag))
	}

	completeOut, err := s3Client.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{
		Bucket:   aws.String(bucket),
		Key:      aws.String(key + "-manual"),
		UploadId: uploadID,
		MultipartUpload: &types.CompletedMultipartUpload{
			Parts: parts, // must be in ascending part-number order
		},
	})
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("manual multipart complete: etag=%s (multipart ETags end in \"-<parts>\")",
		aws.ToString(completeOut.ETag))

	// 6. optional cleanup
	if cleanup {
		logStep("cleanup (BEAMDROP_CLEANUP=true)")
		for _, k := range []string{key, key + "-manual"} {
			if _, err = s3Client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: aws.String(k)}); err != nil {
				log.Fatal(err)
			}
			log.Printf("deleted %s", k)
		}
	}

	log.Print("\nexample completed successfully")
}
