package s3

import (
	"encoding/base64"
	"encoding/xml"
	"fmt"
	"hash/crc32"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/ekilie/beamdrop/pkg/storage"
)

// fakeAuth is a SigV4-shaped Authorization header; with auth disabled the
// gateway accepts it without verification.
const fakeAuth = "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20260101/us-east-1/s3/aws4_request, SignedHeaders=host, Signature=00"

func newTestGateway(t *testing.T, cfg Config) *Gateway {
	t.Helper()
	if cfg.SharedDir == "" {
		cfg.SharedDir = t.TempDir()
	}
	return New(cfg)
}

func do(t *testing.T, g *Gateway, method, target string, body io.Reader, hdr map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, target, body)
	r.Header.Set("Authorization", fakeAuth)
	for k, v := range hdr {
		if v == "" {
			r.Header.Del(k)
		} else {
			r.Header.Set(k, v)
		}
	}
	w := httptest.NewRecorder()
	g.ServeHTTP(w, r)
	return w
}

func mustStatus(t *testing.T, w *httptest.ResponseRecorder, status int) {
	t.Helper()
	if w.Code != status {
		t.Fatalf("status = %d, want %d; body: %s", w.Code, status, w.Body.String())
	}
}

func errorCode(t *testing.T, w *httptest.ResponseRecorder) string {
	t.Helper()
	var e struct {
		Code      string
		Message   string
		Resource  string
		RequestID string `xml:"RequestId"`
	}
	if err := xml.Unmarshal(w.Body.Bytes(), &e); err != nil {
		t.Fatalf("error body is not XML: %v: %s", err, w.Body.String())
	}
	if e.Message == "" || e.RequestID == "" {
		t.Fatalf("error body lacks Message/RequestId: %s", w.Body.String())
	}
	return e.Code
}

func TestErrorShapeAndHeaders(t *testing.T) {
	g := newTestGateway(t, Config{})
	w := do(t, g, "GET", "/missing/some/key", nil, nil)
	mustStatus(t, w, 404)
	if c := errorCode(t, w); c != "NoSuchBucket" {
		t.Fatalf("code = %s", c)
	}
	if !strings.HasPrefix(w.Body.String(), "<?xml") || !strings.Contains(w.Body.String(), "<Resource>/missing/some/key</Resource>") {
		t.Fatalf("body: %s", w.Body.String())
	}
	for _, h := range []string{"X-Amz-Request-Id", "X-Amz-Id-2"} {
		if w.Header().Get(h) == "" {
			t.Fatalf("missing %s", h)
		}
	}
	if w.Header().Get("Server") != "Beamdrop" || w.Header().Get("Content-Type") != "application/xml" {
		t.Fatalf("headers: %v", w.Header())
	}

	// HEAD errors have no body.
	w = do(t, g, "HEAD", "/missing", nil, nil)
	mustStatus(t, w, 404)
	if w.Body.Len() != 0 {
		t.Fatalf("HEAD error has a body: %q", w.Body.String())
	}
}

func TestUnsignedRequestDenied(t *testing.T) {
	g := newTestGateway(t, Config{})
	r := httptest.NewRequest("GET", "/", nil)
	w := httptest.NewRecorder()
	g.ServeHTTP(w, r)
	mustStatus(t, w, 403)
	if c := errorCode(t, w); c != "AccessDenied" {
		t.Fatalf("code = %s", c)
	}
}

func TestBucketRoutingAndSubresources(t *testing.T) {
	g := newTestGateway(t, Config{})
	w := do(t, g, "PUT", "/bkt", strings.NewReader(`<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>eu-west-1</LocationConstraint></CreateBucketConfiguration>`), nil)
	mustStatus(t, w, 200)
	if w.Header().Get("Location") != "/bkt" {
		t.Fatalf("Location = %q", w.Header().Get("Location"))
	}
	w = do(t, g, "PUT", "/bkt", nil, nil)
	mustStatus(t, w, 409)
	if c := errorCode(t, w); c != "BucketAlreadyOwnedByYou" {
		t.Fatalf("code = %s", c)
	}
	mustStatus(t, do(t, g, "PUT", "/bkt2", strings.NewReader("<nope"), nil), 400)
	mustStatus(t, do(t, g, "PUT", "/Bad_Bucket", nil, nil), 400)

	w = do(t, g, "HEAD", "/bkt", nil, nil)
	mustStatus(t, w, 200)
	if w.Header().Get("X-Amz-Bucket-Region") != "us-east-1" {
		t.Fatal("missing x-amz-bucket-region")
	}

	cases := []struct {
		target string
		status int
		code   string
	}{
		{"/bkt?cors", 404, "NoSuchCORSConfiguration"},
		{"/bkt?policy", 404, "NoSuchBucketPolicy"},
		{"/bkt?lifecycle", 404, "NoSuchLifecycleConfiguration"},
		{"/bkt?tagging", 404, "NoSuchTagSet"},
		{"/bkt?encryption", 404, "ServerSideEncryptionConfigurationNotFoundError"},
		{"/bkt?website", 404, "NoSuchWebsiteConfiguration"},
		{"/bkt?replication", 404, "ReplicationConfigurationNotFoundError"},
		{"/bkt?object-lock", 404, "ObjectLockConfigurationNotFoundError"},
		{"/nobkt?cors", 404, "NoSuchBucket"},
		{"/bkt?torrent", 501, "NotImplemented"},
		{"/bkt?inventory", 501, "NotImplemented"},
		{"/bkt?list-type=3", 400, "InvalidArgument"},
		{"/bkt?max-keys=-1", 400, "InvalidArgument"},
		{"/bkt?list-type=2&continuation-token=%25%25", 400, "InvalidArgument"},
		{"/bkt?encoding-type=base64", 400, "InvalidArgument"},
		{"/bkt/key?versionId=abc", 400, "InvalidArgument"},
	}
	for _, c := range cases {
		w := do(t, g, "GET", c.target, nil, nil)
		if w.Code != c.status || errorCode(t, w) != c.code {
			t.Errorf("GET %s: %d %s", c.target, w.Code, w.Body.String())
		}
	}

	for _, target := range []string{"/bkt?location", "/bkt?versioning", "/bkt?acl", "/bkt?notification", "/bkt?requestPayment", "/bkt?x-id=ListObjects"} {
		w := do(t, g, "GET", target, nil, nil)
		if w.Code != 200 || !strings.Contains(w.Body.String(), `xmlns="`+xmlNS+`"`) {
			t.Errorf("GET %s: %d %s", target, w.Code, w.Body.String())
		}
	}
	w = do(t, g, "GET", "/bkt?acl", nil, nil)
	if !strings.Contains(w.Body.String(), `xsi:type="CanonicalUser"`) || !strings.Contains(w.Body.String(), "<Permission>FULL_CONTROL</Permission>") {
		t.Fatalf("ACL body: %s", w.Body.String())
	}
	mustStatus(t, do(t, g, "PUT", "/bkt?acl", nil, map[string]string{"X-Amz-Acl": "private"}), 200)
	mustStatus(t, do(t, g, "PUT", "/bkt?acl", nil, map[string]string{"X-Amz-Acl": "public-read"}), 501)

	w = do(t, g, "GET", "/", nil, nil)
	mustStatus(t, w, 200)
	var lb listAllMyBucketsResult
	if err := xml.Unmarshal(w.Body.Bytes(), &lb); err != nil || len(lb.Buckets) != 1 || lb.Buckets[0].Name != "bkt" || lb.Owner.ID == "" {
		t.Fatalf("ListBuckets: %v %s", err, w.Body.String())
	}

	mustStatus(t, do(t, g, "DELETE", "/bkt?cors", nil, nil), 204)
	mustStatus(t, do(t, g, "DELETE", "/bkt", nil, nil), 204)
	w = do(t, g, "DELETE", "/bkt", nil, nil)
	if w.Code != 404 || errorCode(t, w) != "NoSuchBucket" {
		t.Fatalf("delete missing bucket: %d", w.Code)
	}
}

func TestPutObjectHeadersAndValidation(t *testing.T) {
	g := newTestGateway(t, Config{})
	mustStatus(t, do(t, g, "PUT", "/bkt1", nil, nil), 200)

	w := do(t, g, "PUT", "/bkt1/a%20b/c.txt", strings.NewReader("hello"), map[string]string{
		"Content-Type":        "text/plain",
		"X-Amz-Meta-Color":    "red",
		"Content-Language":    "en",
		"X-Amz-Storage-Class": "STANDARD",
	})
	mustStatus(t, w, 200)
	if w.Header().Get("ETag") != `"5d41402abc4b2a76b9719d911017c592"` || w.Body.Len() != 0 {
		t.Fatalf("PUT response: %v %q", w.Header(), w.Body.String())
	}
	w = do(t, g, "HEAD", "/bkt1/a%20b/c.txt", nil, nil)
	mustStatus(t, w, 200)
	if w.Header().Get("Content-Length") != "5" || strings.Join(w.Header()["x-amz-meta-color"], ",") != "red" ||
		w.Header().Get("Content-Language") != "en" || w.Header().Get("Accept-Ranges") != "bytes" {
		t.Fatalf("HEAD headers: %v", w.Header())
	}
	if _, err := http.ParseTime(w.Header().Get("Last-Modified")); err != nil {
		t.Fatalf("Last-Modified: %v", err)
	}
	w = do(t, g, "GET", "/bkt1/a%20b/c.txt?response-content-type=application/x-test&response-cache-control=no-cache", nil, nil)
	if w.Header().Get("Content-Type") != "application/x-test" || w.Header().Get("Cache-Control") != "no-cache" || w.Body.String() != "hello" {
		t.Fatalf("response-* overrides: %v", w.Header())
	}

	// Content-MD5 mismatch => BadDigest, nothing stored.
	w = do(t, g, "PUT", "/bkt1/md5", strings.NewReader("data"), map[string]string{"Content-MD5": base64.StdEncoding.EncodeToString(make([]byte, 16))})
	if w.Code != 400 || errorCode(t, w) != "BadDigest" {
		t.Fatalf("bad md5: %d %s", w.Code, w.Body.String())
	}
	mustStatus(t, do(t, g, "HEAD", "/bkt1/md5", nil, nil), 404)

	// Wrong x-amz-checksum-crc32.
	w = do(t, g, "PUT", "/bkt1/crc", strings.NewReader("data"), map[string]string{"X-Amz-Checksum-Crc32": "AAAAAA=="})
	if w.Code != 400 || errorCode(t, w) != "BadDigest" {
		t.Fatalf("bad crc: %d %s", w.Code, w.Body.String())
	}

	for name, hdr := range map[string]map[string]string{
		"InvalidStorageClass": {"X-Amz-Storage-Class": "GLACIER"},
		"NotImplemented":      {"X-Amz-Acl": "public-read"},
		"MetadataTooLarge":    {"X-Amz-Meta-Big": strings.Repeat("x", 2100)},
	} {
		w := do(t, g, "PUT", "/bkt1/x", strings.NewReader("x"), hdr)
		if code := errorCode(t, w); code != name {
			t.Errorf("%v: got %d %s", hdr, w.Code, code)
		}
	}
	w = do(t, g, "PUT", "/bkt1/a%20b/c.txt", strings.NewReader("x"), map[string]string{"If-None-Match": "*"})
	if w.Code != 412 || errorCode(t, w) != "PreconditionFailed" {
		t.Fatalf("If-None-Match: %d", w.Code)
	}
	w = do(t, g, "PUT", "/bkt1/new", strings.NewReader("x"), map[string]string{"If-Match": `"abc"`})
	if w.Code != 404 || errorCode(t, w) != "NoSuchKey" {
		t.Fatalf("If-Match on missing: %d", w.Code)
	}
	// Invalid key => cannot exist: GET 404, DELETE 204.
	mustStatus(t, do(t, g, "GET", "/bkt1/a/../b", nil, nil), 404)
	mustStatus(t, do(t, g, "DELETE", "/bkt1/a/../b", nil, nil), 204)
}

// TestAWSChunkedUnsignedTrailerAuthDisabled drives the aws-chunked decoder
// with a CRC32 trailer while signature verification is disabled.
func TestAWSChunkedUnsignedTrailerAuthDisabled(t *testing.T) {
	g := newTestGateway(t, Config{})
	mustStatus(t, do(t, g, "PUT", "/chunk", nil, nil), 200)
	payload := "hello chunked world"
	sum := crc32.ChecksumIEEE([]byte(payload))
	crc := base64.StdEncoding.EncodeToString([]byte{byte(sum >> 24), byte(sum >> 16), byte(sum >> 8), byte(sum)})
	body := fmt.Sprintf("%x\r\n%s\r\n0\r\nx-amz-checksum-crc32:%s\r\n\r\n", len(payload), payload, crc)
	w := do(t, g, "PUT", "/chunk/obj", strings.NewReader(body), map[string]string{
		"X-Amz-Content-Sha256":         "STREAMING-UNSIGNED-PAYLOAD-TRAILER",
		"Content-Encoding":             "aws-chunked,gzip",
		"X-Amz-Decoded-Content-Length": fmt.Sprint(len(payload)),
		"X-Amz-Trailer":                "x-amz-checksum-crc32",
	})
	mustStatus(t, w, 200)
	if w.Header().Get("X-Amz-Checksum-Crc32") != crc {
		t.Fatalf("checksum header = %q, want %q", w.Header().Get("X-Amz-Checksum-Crc32"), crc)
	}
	w = do(t, g, "GET", "/chunk/obj", nil, map[string]string{"X-Amz-Checksum-Mode": "ENABLED"})
	if w.Body.String() != payload || w.Header().Get("Content-Encoding") != "gzip" || w.Header().Get("X-Amz-Checksum-Crc32") != crc {
		t.Fatalf("GET: %q %v", w.Body.String(), w.Header())
	}

	// Corrupt trailer => BadDigest and nothing stored.
	bad := strings.Replace(body, crc, "AAAAAA==", 1)
	w = do(t, g, "PUT", "/chunk/bad", strings.NewReader(bad), map[string]string{
		"X-Amz-Content-Sha256":         "STREAMING-UNSIGNED-PAYLOAD-TRAILER",
		"Content-Encoding":             "aws-chunked",
		"X-Amz-Decoded-Content-Length": fmt.Sprint(len(payload)),
		"X-Amz-Trailer":                "x-amz-checksum-crc32",
	})
	if w.Code != 400 || errorCode(t, w) != "BadDigest" {
		t.Fatalf("bad trailer: %d %s", w.Code, w.Body.String())
	}
	mustStatus(t, do(t, g, "HEAD", "/chunk/bad", nil, nil), 404)
}

func TestLimitsAndQuota(t *testing.T) {
	g := newTestGateway(t, Config{MaxUploadSize: 4})
	mustStatus(t, do(t, g, "PUT", "/lim", nil, nil), 200)
	mustStatus(t, do(t, g, "PUT", "/lim/ok", strings.NewReader("1234"), nil), 200)
	w := do(t, g, "PUT", "/lim/big", strings.NewReader("12345"), nil)
	if w.Code != 400 || errorCode(t, w) != "EntityTooLarge" {
		t.Fatalf("too large: %d %s", w.Code, w.Body.String())
	}

	q := newTestGateway(t, Config{MaxStorage: 1})
	mustStatus(t, do(t, q, "PUT", "/quota", nil, nil), 200)
	mustStatus(t, do(t, q, "PUT", "/quota/a", strings.NewReader("xx"), nil), 200)
	w = do(t, q, "PUT", "/quota/b", strings.NewReader("xx"), nil)
	if w.Code != http.StatusInsufficientStorage || errorCode(t, w) != "StorageFull" {
		t.Fatalf("quota: %d %s", w.Code, w.Body.String())
	}
	// Reads and deletes still work when full.
	mustStatus(t, do(t, q, "GET", "/quota/a", nil, nil), 200)
	mustStatus(t, do(t, q, "DELETE", "/quota/a", nil, nil), 204)
}

func TestListEncodingAndXML(t *testing.T) {
	g := newTestGateway(t, Config{})
	mustStatus(t, do(t, g, "PUT", "/lst", nil, nil), 200)
	for _, k := range []string{"a b/1", "a b/2", "c+d", "e"} {
		mustStatus(t, do(t, g, "PUT", "/lst/"+strings.ReplaceAll(strings.ReplaceAll(k, " ", "%20"), "+", "%2B"), strings.NewReader(k), nil), 200)
	}
	w := do(t, g, "GET", "/lst?list-type=2&delimiter=/&encoding-type=url&max-keys=2", nil, nil)
	mustStatus(t, w, 200)
	var v2 listBucketResultV2
	if err := xml.Unmarshal(w.Body.Bytes(), &v2); err != nil {
		t.Fatal(err)
	}
	if v2.KeyCount != 2 || !v2.IsTruncated || v2.NextContinuationToken == "" || v2.EncodingType != "url" ||
		len(v2.CommonPrefixes) != 1 || v2.CommonPrefixes[0].Prefix != "a+b/" || v2.Contents[0].Key != "c%2Bd" {
		t.Fatalf("V2 page 1: %s", w.Body.String())
	}
	w = do(t, g, "GET", "/lst?list-type=2&delimiter=/&continuation-token="+v2.NextContinuationToken, nil, nil)
	v2 = listBucketResultV2{}
	if err := xml.Unmarshal(w.Body.Bytes(), &v2); err != nil {
		t.Fatal(err)
	}
	if v2.KeyCount != 1 || v2.IsTruncated || v2.Contents[0].Key != "e" || v2.Contents[0].StorageClass != "STANDARD" {
		t.Fatalf("V2 page 2: %s", w.Body.String())
	}

	w = do(t, g, "GET", "/lst?max-keys=0", nil, nil)
	var v1 listBucketResultV1
	if err := xml.Unmarshal(w.Body.Bytes(), &v1); err != nil || len(v1.Contents) != 0 || v1.IsTruncated || v1.MaxKeys != 0 {
		t.Fatalf("max-keys=0: %s", w.Body.String())
	}
	w = do(t, g, "GET", "/lst?delimiter=/&max-keys=1", nil, nil)
	v1 = listBucketResultV1{}
	if err := xml.Unmarshal(w.Body.Bytes(), &v1); err != nil || v1.NextMarker != "a b/" || !v1.IsTruncated || len(v1.CommonPrefixes) != 1 {
		t.Fatalf("V1 NextMarker: %s", w.Body.String())
	}
}

func TestDeleteObjectsAndCompleteValidation(t *testing.T) {
	g := newTestGateway(t, Config{})
	mustStatus(t, do(t, g, "PUT", "/del", nil, nil), 200)
	mustStatus(t, do(t, g, "PUT", "/del/a", strings.NewReader("a"), nil), 200)

	var sb strings.Builder
	sb.WriteString("<Delete>")
	for i := 0; i <= maxDeleteObjects; i++ {
		fmt.Fprintf(&sb, "<Object><Key>k%d</Key></Object>", i)
	}
	sb.WriteString("</Delete>")
	w := do(t, g, "POST", "/del?delete", strings.NewReader(sb.String()), nil)
	if w.Code != 400 || errorCode(t, w) != "MalformedXML" {
		t.Fatalf("1001 keys: %d", w.Code)
	}
	w = do(t, g, "POST", "/del?delete", strings.NewReader(`<Delete><Object><Key>a</Key></Object><Object><Key>b</Key><VersionId>v1</VersionId></Object></Delete>`), nil)
	mustStatus(t, w, 200)
	var res deleteResult
	if err := xml.Unmarshal(w.Body.Bytes(), &res); err != nil || len(res.Deleted) != 1 || len(res.Errors) != 1 || res.Errors[0].Code != "NoSuchVersion" {
		t.Fatalf("DeleteObjects: %s", w.Body.String())
	}

	w = do(t, g, "POST", "/del/mp?uploads", nil, nil)
	mustStatus(t, w, 200)
	var init initiateMultipartUploadResult
	if err := xml.Unmarshal(w.Body.Bytes(), &init); err != nil || init.UploadID == "" {
		t.Fatalf("initiate: %s", w.Body.String())
	}
	w = do(t, g, "POST", "/del/mp?uploadId="+init.UploadID, strings.NewReader("<CompleteMultipartUpload></CompleteMultipartUpload>"), nil)
	if w.Code != 400 || errorCode(t, w) != "MalformedXML" {
		t.Fatalf("empty complete: %d %s", w.Code, w.Body.String())
	}
	w = do(t, g, "PUT", "/del/mp?partNumber=0&uploadId="+init.UploadID, strings.NewReader("x"), nil)
	if w.Code != 400 || errorCode(t, w) != "InvalidArgument" {
		t.Fatalf("partNumber=0: %d", w.Code)
	}
	w = do(t, g, "PUT", "/del/mp?partNumber=1&uploadId=bogus", strings.NewReader("x"), nil)
	if w.Code != 404 || errorCode(t, w) != "NoSuchUpload" {
		t.Fatalf("bogus upload: %d %s", w.Code, w.Body.String())
	}
	mustStatus(t, do(t, g, "PUT", "/del/mp?partNumber=1&uploadId="+init.UploadID, strings.NewReader("p1"), nil), 200)
	mustStatus(t, do(t, g, "PUT", "/del/mp?partNumber=2&uploadId="+init.UploadID, strings.NewReader("p2"), nil), 200)
	w = do(t, g, "GET", "/del/mp?uploadId="+init.UploadID, nil, nil)
	var lp listPartsResult
	if err := xml.Unmarshal(w.Body.Bytes(), &lp); err != nil || len(lp.Parts) != 2 {
		t.Fatalf("ListParts: %s", w.Body.String())
	}
	complete := fmt.Sprintf(`<CompleteMultipartUpload><Part><PartNumber>2</PartNumber><ETag>%s</ETag></Part><Part><PartNumber>1</PartNumber><ETag>%s</ETag></Part></CompleteMultipartUpload>`, lp.Parts[1].ETag, lp.Parts[0].ETag)
	w = do(t, g, "POST", "/del/mp?uploadId="+init.UploadID, strings.NewReader(complete), nil)
	if w.Code != 400 || errorCode(t, w) != "InvalidPartOrder" {
		t.Fatalf("part order: %d %s", w.Code, w.Body.String())
	}
	complete = fmt.Sprintf(`<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>%s</ETag></Part><Part><PartNumber>2</PartNumber><ETag>%s</ETag></Part></CompleteMultipartUpload>`, lp.Parts[0].ETag, lp.Parts[1].ETag)
	w = do(t, g, "POST", "/del/mp?uploadId="+init.UploadID, strings.NewReader(complete), nil)
	if w.Code != 400 || errorCode(t, w) != "EntityTooSmall" {
		t.Fatalf("small parts: %d %s", w.Code, w.Body.String())
	}
	g.store.MinPartSize = 1
	w = do(t, g, "POST", "/del/mp?uploadId="+init.UploadID, strings.NewReader(complete), nil)
	mustStatus(t, w, 200)
	var cr completeMultipartUploadResult
	if err := xml.Unmarshal(w.Body.Bytes(), &cr); err != nil || !strings.HasSuffix(cr.ETag, `-2"`) || cr.Location != "http://example.com/del/mp" {
		t.Fatalf("complete: %s", w.Body.String())
	}
	if w := do(t, g, "GET", "/del/mp", nil, nil); w.Body.String() != "p1p2" {
		t.Fatalf("assembled: %q", w.Body.String())
	}
}

func TestAuthFailureRateLimit(t *testing.T) {
	charged := 0
	g := newTestGateway(t, Config{AuthEnabled: true, LimitAuthFailure: func(*http.Request) (bool, time.Duration) {
		charged++
		return charged <= 1, 1500 * time.Millisecond
	}})
	// First failure is charged and answered normally, the next is limited.
	w := do(t, g, "GET", "/b", nil, nil)
	if w.Code != 403 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	w = do(t, g, "GET", "/b", nil, nil)
	if w.Code != 503 || w.Header().Get("Retry-After") != "2" || errorCode(t, w) != "SlowDown" {
		t.Fatalf("%d %v %s", w.Code, w.Header(), w.Body.String())
	}
	if charged != 2 {
		t.Fatalf("charged %d", charged)
	}
	// With auth disabled every SigV4-shaped request is authenticated: never charged.
	charged = 0
	g = newTestGateway(t, Config{LimitAuthFailure: func(*http.Request) (bool, time.Duration) { charged++; return false, time.Second }})
	mustStatus(t, do(t, g, "PUT", "/free", nil, nil), 200)
	if charged != 0 {
		t.Fatalf("authenticated request charged %d", charged)
	}
}

func TestParseRange(t *testing.T) {
	cases := []struct {
		h          string
		size       int64
		start, end int64
		ok, err    bool
	}{
		{"", 10, 0, 0, false, false},
		{"bytes=0-4", 10, 0, 4, true, false},
		{"bytes=5-", 10, 5, 9, true, false},
		{"bytes=-3", 10, 7, 9, true, false},
		{"bytes=-30", 10, 0, 9, true, false},
		{"bytes=8-100", 10, 8, 9, true, false},
		{"bytes=10-", 10, 0, 0, false, true},
		{"bytes=0-", 0, 0, 0, false, true},
		{"bytes=0-1,3-4", 10, 0, 0, false, false},
		{"bytes=5-2", 10, 0, 0, false, false},
		{"items=0-1", 10, 0, 0, false, false},
	}
	for _, c := range cases {
		br, ok, err := parseRange(c.h, c.size)
		if ok != c.ok || (err != nil) != c.err || (ok && (br.start != c.start || br.end != c.end)) {
			t.Errorf("parseRange(%q, %d) = %+v %v %v", c.h, c.size, br, ok, err)
		}
	}
}

func TestEvalConditions(t *testing.T) {
	lm := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	obj := &storage.S3Object{ETag: "abc", LastModified: lm}
	before, after := lm.Add(-time.Hour).Format(http.TimeFormat), lm.Add(time.Hour).Format(http.TimeFormat)
	cases := []struct {
		h    map[string]string
		want conditionResult
	}{
		{map[string]string{}, condProceed},
		{map[string]string{"If-Match": `"abc"`}, condProceed},
		{map[string]string{"If-Match": `"x", "abc"`}, condProceed},
		{map[string]string{"If-Match": `"x"`}, condPreconditionFailed},
		{map[string]string{"If-Match": "*"}, condProceed},
		{map[string]string{"If-Unmodified-Since": before}, condPreconditionFailed},
		{map[string]string{"If-Match": `"abc"`, "If-Unmodified-Since": before}, condProceed},
		{map[string]string{"If-None-Match": `"abc"`}, condNotModified},
		{map[string]string{"If-None-Match": `"x"`, "If-Modified-Since": after}, condProceed},
		{map[string]string{"If-Modified-Since": after}, condNotModified},
		{map[string]string{"If-Modified-Since": before}, condProceed},
		{map[string]string{"If-Match": `"x"`, "If-None-Match": `"abc"`}, condPreconditionFailed},
	}
	for _, c := range cases {
		h := http.Header{}
		for k, v := range c.h {
			h.Set(k, v)
		}
		if got := evalConditions(h, "", obj); got != c.want {
			t.Errorf("%v: got %v want %v", c.h, got, c.want)
		}
	}
}

func TestS3URLEncode(t *testing.T) {
	for in, want := range map[string]string{"a b/c": "a+b/c", "c+d": "c%2Bd", "ü": "%C3%BC", "x%2Fy": "x%252Fy"} {
		if got := s3URLEncode(in); got != want {
			t.Errorf("s3URLEncode(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestParseCopySourceRange(t *testing.T) {
	if s, e, err := parseCopySourceRange("bytes=0-9", 10); err != nil || s != 0 || e != 9 {
		t.Fatal(s, e, err)
	}
	for _, v := range []string{"bytes=0-10", "0-1", "bytes=5-1", "bytes=-1"} {
		if _, _, err := parseCopySourceRange(v, 10); err == nil {
			t.Errorf("%q accepted", v)
		}
	}
}

func TestMetricsPath(t *testing.T) {
	for p, want := range map[string]string{"/": "/s3", "/b": "/s3/{bucket}", "/b/": "/s3/{bucket}", "/b/k/x": "/s3/{bucket}/{key}"} {
		if got := MetricsPath(httptest.NewRequest("GET", p, nil)); got != want {
			t.Errorf("%s: %s", p, got)
		}
	}
}
