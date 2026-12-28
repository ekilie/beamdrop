package s3compat

import (
	"encoding/xml"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// s3ErrorXML is the standard S3 error document.
type s3ErrorXML struct {
	XMLName   xml.Name `xml:"Error"`
	Code      string   `xml:"Code"`
	Message   string   `xml:"Message"`
	Resource  string   `xml:"Resource"`
	RequestID string   `xml:"RequestId"`
}

// requireXMLError asserts resp is an S3 XML error with the given status and code.
func requireXMLError(t testing.TB, resp *http.Response, status int, codes ...string) s3ErrorXML {
	t.Helper()
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != status {
		t.Fatalf("HTTP %d, want %d; body: %.300s", resp.StatusCode, status, b)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.Contains(ct, "xml") {
		t.Errorf("error Content-Type = %q, want application/xml", ct)
	}
	var e s3ErrorXML
	if err := xml.Unmarshal(b, &e); err != nil {
		t.Fatalf("error body is not S3 XML (%v): %.300s", err, b)
	}
	for _, c := range codes {
		if e.Code == c {
			return e
		}
	}
	t.Fatalf("error Code = %q, want %v; body: %.300s", e.Code, codes, b)
	return e
}

func TestPresigned(t *testing.T) {
	c := client(t)
	pc := s3.NewPresignClient(c)
	bucket := newBucket(t)
	putString(t, bucket, "pre/get me.txt", "presigned content")

	t.Run("GET", func(t *testing.T) {
		req, err := pc.PresignGetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("pre/get me.txt")}, s3.WithPresignExpires(5*time.Minute))
		requireNoErr(t, err, "PresignGetObject")
		resp, err := httpClient.Get(req.URL)
		requireNoErr(t, err, "http GET")
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("presigned GET: HTTP %d: %.300s", resp.StatusCode, b)
		}
		eq(t, "body", string(b), "presigned content")
		eq(t, "ETag", resp.Header.Get("ETag"), quoted(md5Hex([]byte("presigned content"))))
	})
	t.Run("GETResponseOverrides", func(t *testing.T) {
		req, err := pc.PresignGetObject(ctx(t), &s3.GetObjectInput{
			Bucket: aws.String(bucket), Key: aws.String("pre/get me.txt"),
			ResponseContentDisposition: aws.String(`attachment; filename="dl.txt"`),
			ResponseContentType:        aws.String("application/x-override"),
		})
		requireNoErr(t, err, "PresignGetObject")
		resp, err := httpClient.Get(req.URL)
		requireNoErr(t, err, "http GET")
		io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		eq(t, "status", resp.StatusCode, http.StatusOK)
		eq(t, "Content-Type", resp.Header.Get("Content-Type"), "application/x-override")
		eq(t, "Content-Disposition", resp.Header.Get("Content-Disposition"), `attachment; filename="dl.txt"`)
	})
	t.Run("HEAD", func(t *testing.T) {
		req, err := pc.PresignHeadObject(ctx(t), &s3.HeadObjectInput{Bucket: aws.String(bucket), Key: aws.String("pre/get me.txt")})
		requireNoErr(t, err, "PresignHeadObject")
		resp, err := httpClient.Head(req.URL)
		requireNoErr(t, err, "http HEAD")
		resp.Body.Close()
		eq(t, "status", resp.StatusCode, http.StatusOK)
		eq(t, "Content-Length", resp.ContentLength, int64(len("presigned content")))
	})
	t.Run("PUT", func(t *testing.T) {
		req, err := pc.PresignPutObject(ctx(t), &s3.PutObjectInput{Bucket: aws.String(bucket), Key: aws.String("pre/uploaded+1.txt")})
		requireNoErr(t, err, "PresignPutObject")
		hreq, _ := http.NewRequest(req.Method, req.URL, strings.NewReader("uploaded via presigned PUT"))
		for k, vs := range req.SignedHeader {
			if strings.EqualFold(k, "host") {
				continue
			}
			for _, v := range vs {
				hreq.Header.Add(k, v)
			}
		}
		resp, err := httpClient.Do(hreq)
		requireNoErr(t, err, "http PUT")
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("presigned PUT: HTTP %d: %.300s", resp.StatusCode, b)
		}
		eq(t, "ETag", resp.Header.Get("ETag"), quoted(md5Hex([]byte("uploaded via presigned PUT"))))
		eq(t, "stored body", getString(t, bucket, "pre/uploaded+1.txt"), "uploaded via presigned PUT")
	})
	t.Run("Expired", func(t *testing.T) {
		req, err := pc.PresignGetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("pre/get me.txt")}, s3.WithPresignExpires(1*time.Second))
		requireNoErr(t, err, "PresignGetObject")
		time.Sleep(2500 * time.Millisecond)
		resp, err := httpClient.Get(req.URL)
		requireNoErr(t, err, "http GET")
		requireXMLError(t, resp, http.StatusForbidden, "AccessDenied")
	})
	t.Run("TamperedSignature", func(t *testing.T) {
		req, err := pc.PresignGetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("pre/get me.txt")})
		requireNoErr(t, err, "PresignGetObject")
		u, _ := url.Parse(req.URL)
		q := u.Query()
		sig := q.Get("X-Amz-Signature")
		if sig == "" {
			t.Fatalf("no X-Amz-Signature in %s", req.URL)
		}
		flip := "0"
		if sig[len(sig)-1] == '0' {
			flip = "1"
		}
		q.Set("X-Amz-Signature", sig[:len(sig)-1]+flip)
		u.RawQuery = q.Encode()
		resp, err := httpClient.Get(u.String())
		requireNoErr(t, err, "http GET")
		requireXMLError(t, resp, http.StatusForbidden, "SignatureDoesNotMatch")
	})
	t.Run("TamperedKey", func(t *testing.T) {
		putString(t, bucket, "pre/other.txt", "secret")
		req, err := pc.PresignGetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String("pre/get me.txt")})
		requireNoErr(t, err, "PresignGetObject")
		u, _ := url.Parse(req.URL)
		u.Path = "/" + bucket + "/pre/other.txt"
		u.RawPath = ""
		resp, err := httpClient.Get(u.String())
		requireNoErr(t, err, "http GET")
		requireXMLError(t, resp, http.StatusForbidden, "SignatureDoesNotMatch")
	})
}
