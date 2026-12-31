// Presigned URLs against a Beamdrop server using the AWS SDK for Go v2.
//
// Presigned URLs let you share access to an object for a limited time
// without exposing the API key: the URL embeds a SigV4 signature and an
// expiry. Beamdrop supports presigned GET (download) and PUT (upload).
//
// Run: go run ./examples/go-s3/presigned
//
// Configuration comes from the environment (or a .env file next to
// examples/go-s3) — see .env.example:
//
//	BEAMDROP_BASE_URL       e.g. http://localhost:7777
//	BEAMDROP_ACCESS_KEY_ID  BDK_... API key id
//	BEAMDROP_SECRET_KEY     sk_... API key secret
//	BEAMDROP_BUCKET         optional, default beamdrop-go-s3-example
//	BEAMDROP_CLEANUP        optional, "true" deletes the demo object at the end
package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
	"github.com/joho/godotenv"
)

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
	key := "demo/presigned-demo.txt"
	expiry := 15 * time.Minute

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	s3Client, err := newS3Client(ctx, endpoint, accessKey, secretKey)
	if err != nil {
		log.Fatal(err)
	}
	presign := s3.NewPresignClient(s3Client)

	// 1. make sure the bucket and object exist
	logStep("setup")
	if _, err = s3Client.CreateBucket(ctx, &s3.CreateBucketInput{Bucket: aws.String(bucket)}); err != nil {
		if !alreadyExists(err) {
			log.Fatal(err)
		}
		log.Printf("bucket %q already exists", bucket)
	}
	content := "this file is private; the only way in is a presigned URL\n"
	if _, err = s3Client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:      aws.String(bucket),
		Key:         aws.String(key),
		Body:        bytes.NewReader([]byte(content)),
		ContentType: aws.String("text/plain; charset=utf-8"),
	}); err != nil {
		log.Fatal(err)
	}
	log.Printf("uploaded %s (%d bytes)", key, len(content))

	// 2. presign a GET and fetch it with a plain HTTP client (no API key)
	logStep("presigned GET")
	getReq, err := presign.PresignGetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(bucket),
		Key:    aws.String(key),
	}, s3.WithPresignExpires(expiry))
	if err != nil {
		log.Fatal(err)
	}
	resp, err := http.Get(getReq.URL)
	if err != nil {
		log.Fatal(err)
	}
	body, err := io.ReadAll(resp.Body)
	resp.Body.Close()
	if err != nil {
		log.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK {
		log.Fatalf("presigned GET failed: %s", resp.Status)
	}
	log.Printf("URL (valid %s): %s", expiry, getReq.URL)
	log.Printf("fetched with no credentials: status=%d body=%q", resp.StatusCode, strings.TrimSpace(string(body)))

	// 3. presign a GET with response overrides (e.g. force a download name)
	logStep("presigned GET with response overrides")
	dlReq, err := presign.PresignGetObject(ctx, &s3.GetObjectInput{
		Bucket:                     aws.String(bucket),
		Key:                        aws.String(key),
		ResponseContentDisposition: aws.String(`attachment; filename="secret-note.txt"`),
	}, s3.WithPresignExpires(expiry))
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("browser-friendly URL: %s", dlReq.URL)

	// 4. presign a PUT and upload with a plain HTTP client
	logStep("presigned PUT")
	putKey := "demo/presigned-upload.txt"
	putReq, err := presign.PresignPutObject(ctx, &s3.PutObjectInput{
		Bucket:      aws.String(bucket),
		Key:         aws.String(putKey),
		ContentType: aws.String("text/plain; charset=utf-8"),
	}, s3.WithPresignExpires(expiry))
	if err != nil {
		log.Fatal(err)
	}
	uploadBody := "uploaded through a presigned PUT URL\n"
	putReq2, err := http.NewRequestWithContext(ctx, http.MethodPut, putReq.URL, strings.NewReader(uploadBody))
	if err != nil {
		log.Fatal(err)
	}
	putReq2.Header.Set("Content-Type", "text/plain; charset=utf-8")
	putResp, err := http.DefaultClient.Do(putReq2)
	if err != nil {
		log.Fatal(err)
	}
	putResp.Body.Close()
	if putResp.StatusCode != http.StatusOK {
		log.Fatalf("presigned PUT failed: %s", putResp.Status)
	}
	log.Printf("uploaded %s via presigned PUT: status=%d", putKey, putResp.StatusCode)

	// 5. verify the presigned upload landed
	head, err := s3Client.HeadObject(ctx, &s3.HeadObjectInput{
		Bucket: aws.String(bucket),
		Key:    aws.String(putKey),
	})
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("verified: length=%d etag=%s", aws.ToInt64(head.ContentLength), aws.ToString(head.ETag))

	// 6. optional cleanup
	if cleanup {
		logStep("cleanup (BEAMDROP_CLEANUP=true)")
		for _, k := range []string{key, putKey} {
			if _, err = s3Client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(bucket), Key: aws.String(k)}); err != nil {
				log.Fatal(err)
			}
			log.Printf("deleted %s", k)
		}
	}

	log.Print("\nexample completed successfully")
}
