package server

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"

	"github.com/ekilie/beamdrop/config"
)

// TestS3PresignedUnsignedHeaderInjection: x-amz-* headers added to a
// presigned request are not covered by its signature and must be rejected
// (e.g. turning a presigned PUT into a CopyObject of a secret object).
func TestS3PresignedUnsignedHeaderInjection(t *testing.T) {
	e := newS3Env(t, config.Flags{APIAuth: true})
	ctx := context.Background()
	c := e.client(e.http, e.ak, e.sk)
	mustCreate(t, ctx, c, "inject")
	put(t, ctx, c, "inject", "secret.txt", []byte("TOP SECRET"))

	preq, err := s3.NewPresignClient(c).PresignPutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("inject"), Key: aws.String("upload.txt")})
	if err != nil {
		t.Fatal(err)
	}
	for _, hdr := range []map[string]string{
		{"X-Amz-Copy-Source": "inject/secret.txt"},
		{"X-Amz-Meta-Evil": "1"},
	} {
		req, _ := http.NewRequest(http.MethodPut, preq.URL, strings.NewReader("x"))
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		resp, err := e.http.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden || !strings.Contains(string(b), "<Code>AccessDenied</Code>") ||
			!strings.Contains(string(b), "headers present in the request which were not signed") {
			t.Fatalf("%v: %d %s", hdr, resp.StatusCode, b)
		}
	}
	if _, err := c.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String("inject"), Key: aws.String("upload.txt")}); httpStatus(err) != 404 {
		t.Fatalf("upload.txt must not exist: %v", err)
	}
}

// TestS3ObjectResponseSecurityHeaders: object bodies are served with nosniff
// and a sandbox CSP (exactly once, replacing the web UI policy), so a stored
// HTML object cannot run script in the web UI's origin.
func TestS3ObjectResponseSecurityHeaders(t *testing.T) {
	for _, disableCSP := range []bool{false, true} {
		e := newS3Env(t, config.Flags{APIAuth: true, DisableCSP: disableCSP})
		ctx := context.Background()
		c := e.client(e.http, e.ak, e.sk)
		mustCreate(t, ctx, c, "html")
		if _, err := c.PutObject(ctx, &s3.PutObjectInput{Bucket: aws.String("html"), Key: aws.String("x.html"),
			Body: strings.NewReader("<script>alert(1)</script>"), ContentType: aws.String("text/html")}); err != nil {
			t.Fatal(err)
		}
		ps := s3.NewPresignClient(c)
		greq, err := ps.PresignGetObject(ctx, &s3.GetObjectInput{Bucket: aws.String("html"), Key: aws.String("x.html")})
		if err != nil {
			t.Fatal(err)
		}
		hreq, err := ps.PresignHeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String("html"), Key: aws.String("x.html")})
		if err != nil {
			t.Fatal(err)
		}
		for method, u := range map[string]string{http.MethodGet: greq.URL, http.MethodHead: hreq.URL} {
			req, _ := http.NewRequest(method, u, nil)
			resp, err := e.http.Client().Do(req)
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if resp.StatusCode != 200 {
				t.Fatalf("%s: %d", method, resp.StatusCode)
			}
			if v := resp.Header.Values("Content-Security-Policy"); len(v) != 1 || v[0] != "sandbox" {
				t.Fatalf("%s disableCSP=%v: CSP %q", method, disableCSP, v)
			}
			if v := resp.Header.Values("X-Content-Type-Options"); len(v) != 1 || v[0] != "nosniff" {
				t.Fatalf("%s: X-Content-Type-Options %q", method, v)
			}
		}
	}
}

// TestS3RateLimitOnlyChargesAuthFailures: authenticated S3 traffic is not
// throttled by the per-IP limiter, while requests that fail authentication
// are charged and get 503 SlowDown once over the limit.
func TestS3RateLimitOnlyChargesAuthFailures(t *testing.T) {
	const limit = 5
	e := newS3Env(t, config.Flags{APIAuth: true, RateLimit: limit})
	ctx := context.Background()
	c := e.client(e.http, e.ak, e.sk)
	mustCreate(t, ctx, c, "busy")
	for i := 0; i < 4*limit; i++ {
		if _, err := c.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: aws.String("busy")}); err != nil {
			t.Fatalf("authenticated request %d throttled: %v", i, err)
		}
	}

	bad := e.client(e.http, e.ak, "wrong-secret")
	codes := map[string]int{}
	for i := 0; i < 2*limit; i++ {
		_, err := bad.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: aws.String("busy")})
		switch httpStatus(err) {
		case http.StatusForbidden:
			codes["denied"]++
		case http.StatusServiceUnavailable:
			codes["slowdown"]++
		default:
			t.Fatalf("bad signature: %v", err)
		}
	}
	if codes["denied"] != limit || codes["slowdown"] != limit {
		t.Fatalf("failed-auth requests: %v", codes)
	}
	_, err := bad.ListBuckets(ctx, &s3.ListBucketsInput{})
	if apiCode(err) != "SlowDown" {
		t.Fatalf("want SlowDown, got %v", err)
	}
	// The limited IP can still use valid credentials.
	if _, err := c.HeadBucket(ctx, &s3.HeadBucketInput{Bucket: aws.String("busy")}); err != nil {
		t.Fatalf("authenticated request after limit: %v", err)
	}
}
