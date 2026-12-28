package sigv4

import (
	"bufio"
	"bytes"
	"context"
	"crypto/md5"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"hash/crc32"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	v4 "github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	"github.com/aws/smithy-go/encoding/httpbinding"
)

const (
	exampleAK     = "AKIAIOSFODNN7EXAMPLE"
	exampleSecret = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"
)

var exampleTime = time.Date(2013, 5, 24, 0, 0, 0, 0, time.UTC)

func lookupFor(ak, secret string) CredentialLookup {
	return func(id string) (string, error) {
		if id == ak {
			return secret, nil
		}
		return "", ErrUnknownAccessKey
	}
}

var exampleLookup = lookupFor(exampleAK, exampleSecret)

func wantCode(t *testing.T, err error, code string) {
	t.Helper()
	var e *Error
	if !errors.As(err, &e) {
		t.Fatalf("want *Error %s, got %v", code, err)
	}
	if e.Code != code {
		t.Fatalf("want code %s, got %s (%s)", code, e.Code, e.Message)
	}
	if e.Status == 0 {
		t.Fatalf("error %s has no status", code)
	}
}

func mustVerify(t *testing.T, r *http.Request, lookup CredentialLookup, now time.Time) *Result {
	t.Helper()
	res, err := Verify(r, lookup, now)
	if err != nil {
		var e *Error
		if errors.As(err, &e) && e.CanonicalRequest != "" {
			t.Logf("canonical request:\n%s\nstring to sign:\n%s", e.CanonicalRequest, e.StringToSign)
		}
		t.Fatalf("Verify: %v", err)
	}
	return res
}

func readAll(t *testing.T, r *http.Request, res *Result) ([]byte, *BodyReader, error) {
	t.Helper()
	br, err := Body(r, res, nil)
	if err != nil {
		return nil, nil, err
	}
	defer br.Close()
	data, err := io.ReadAll(br)
	return data, br, err
}

// --- AWS published examples (sig-v4-header-based-auth / query-string-auth) ---

func TestAWSExampleGetObject(t *testing.T) {
	r := httptest.NewRequest("GET", "/test.txt", nil)
	r.Host = "examplebucket.s3.amazonaws.com"
	r.Header.Set("Range", "bytes=0-9")
	r.Header.Set("x-amz-content-sha256", EmptySHA256)
	r.Header.Set("x-amz-date", "20130524T000000Z")
	r.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41")
	res := mustVerify(t, r, exampleLookup, exampleTime)
	if res.AccessKeyID != exampleAK || res.Region != "us-east-1" || res.Presigned || res.PayloadHash != EmptySHA256 {
		t.Fatalf("unexpected result %+v", res)
	}
	data, _, err := readAll(t, r, res)
	if err != nil || len(data) != 0 {
		t.Fatalf("body: %q %v", data, err)
	}

	// Tampered header.
	r.Header.Set("Range", "bytes=0-10")
	_, err = Verify(r, exampleLookup, exampleTime)
	wantCode(t, err, CodeSignatureDoesNotMatch)
}

func TestAWSExamplePutObject(t *testing.T) {
	body := "Welcome to Amazon S3."
	r := httptest.NewRequest("PUT", "/test$file.text", strings.NewReader(body))
	r.Host = "examplebucket.s3.amazonaws.com"
	r.Header.Set("Date", "Fri, 24 May 2013 00:00:00 GMT")
	r.Header.Set("x-amz-date", "20130524T000000Z")
	r.Header.Set("x-amz-storage-class", "REDUCED_REDUNDANCY")
	r.Header.Set("x-amz-content-sha256", "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072")
	r.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class,Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd")
	res := mustVerify(t, r, exampleLookup, exampleTime.Add(10*time.Minute))
	data, br, err := readAll(t, r, res)
	if err != nil || string(data) != body {
		t.Fatalf("body: %q %v", data, err)
	}
	if br.DecodedLength() != int64(len(body)) {
		t.Fatalf("DecodedLength = %d", br.DecodedLength())
	}

	// Same request but a body that does not match x-amz-content-sha256.
	r.Body = io.NopCloser(strings.NewReader("Welcome to Amazon S4."))
	_, _, err = readAll(t, r, res)
	wantCode(t, err, CodeXAmzContentSHA256Mismatch)

	// Clock skew.
	_, err = Verify(r, exampleLookup, exampleTime.Add(16*time.Minute))
	wantCode(t, err, CodeRequestTimeTooSkewed)
	_, err = Verify(r, exampleLookup, exampleTime.Add(-16*time.Minute))
	wantCode(t, err, CodeRequestTimeTooSkewed)
}

func TestAWSExampleGetBucketLifecycle(t *testing.T) {
	r := httptest.NewRequest("GET", "/?lifecycle", nil)
	r.Host = "examplebucket.s3.amazonaws.com"
	r.Header.Set("x-amz-content-sha256", EmptySHA256)
	r.Header.Set("x-amz-date", "20130524T000000Z")
	r.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;x-amz-content-sha256;x-amz-date,Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543")
	mustVerify(t, r, exampleLookup, exampleTime)
}

func TestAWSExampleListObjects(t *testing.T) {
	r := httptest.NewRequest("GET", "/?max-keys=2&prefix=J", nil)
	r.Host = "examplebucket.s3.amazonaws.com"
	r.Header.Set("x-amz-content-sha256", EmptySHA256)
	r.Header.Set("x-amz-date", "20130524T000000Z")
	r.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;x-amz-content-sha256;x-amz-date,Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7")
	mustVerify(t, r, exampleLookup, exampleTime)

	// Query parameter order on the wire must not matter.
	r2 := httptest.NewRequest("GET", "/?prefix=J&max-keys=2", nil)
	r2.Host = r.Host
	r2.Header = r.Header.Clone()
	mustVerify(t, r2, exampleLookup, exampleTime)

	// Tampered query.
	r3 := httptest.NewRequest("GET", "/?max-keys=3&prefix=J", nil)
	r3.Host = r.Host
	r3.Header = r.Header.Clone()
	_, err := Verify(r3, exampleLookup, exampleTime)
	wantCode(t, err, CodeSignatureDoesNotMatch)

	// Wrong secret / unknown key.
	_, err = Verify(r, lookupFor(exampleAK, "wrong"), exampleTime)
	wantCode(t, err, CodeSignatureDoesNotMatch)
	_, err = Verify(r, lookupFor("OTHER", exampleSecret), exampleTime)
	wantCode(t, err, CodeInvalidAccessKeyID)

	// Lookup failures become InternalError and keep the cause.
	boom := errors.New("db down")
	_, err = Verify(r, func(string) (string, error) { return "", boom }, exampleTime)
	wantCode(t, err, CodeInternalError)
	if !errors.Is(err, boom) {
		t.Fatalf("cause not wrapped: %v", err)
	}
}

const examplePresignURL = "/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"

func TestAWSExamplePresigned(t *testing.T) {
	r := httptest.NewRequest("GET", examplePresignURL, nil)
	r.Host = "examplebucket.s3.amazonaws.com"
	res := mustVerify(t, r, exampleLookup, exampleTime.Add(23*time.Hour))
	if !res.Presigned || res.PayloadHash != UnsignedPayload || res.Expires != 24*time.Hour {
		t.Fatalf("unexpected result %+v", res)
	}

	_, err := Verify(r, exampleLookup, exampleTime.Add(24*time.Hour+time.Second))
	wantCode(t, err, CodeAccessDenied)
	if !strings.Contains(err.Error(), "Request has expired") {
		t.Fatalf("message: %v", err)
	}
	_, err = Verify(r, exampleLookup, exampleTime.Add(-time.Hour))
	wantCode(t, err, CodeAccessDenied)

	r2 := httptest.NewRequest("GET", strings.Replace(examplePresignURL, "/test.txt", "/test2.txt", 1), nil)
	r2.Host = r.Host
	_, err = Verify(r2, exampleLookup, exampleTime)
	wantCode(t, err, CodeSignatureDoesNotMatch)

	r3 := httptest.NewRequest("GET", examplePresignURL+"&extra=1", nil)
	r3.Host = r.Host
	_, err = Verify(r3, exampleLookup, exampleTime)
	wantCode(t, err, CodeSignatureDoesNotMatch)

	for _, tc := range []struct{ from, to, code string }{
		{"X-Amz-Expires=86400", "X-Amz-Expires=604801", CodeAuthorizationQueryParametersError},
		{"X-Amz-Expires=86400", "X-Amz-Expires=0", CodeAuthorizationQueryParametersError},
		{"X-Amz-Expires=86400", "X-Amz-Expires=abc", CodeAuthorizationQueryParametersError},
		{"%2Fs3%2F", "%2Fec2%2F", CodeAuthorizationQueryParametersError},
		{"%2F20130524%2F", "%2F20130525%2F", CodeAuthorizationQueryParametersError},
		{"X-Amz-Algorithm=AWS4-HMAC-SHA256", "X-Amz-Algorithm=AWS4-HMAC-SHA1", CodeAuthorizationQueryParametersError},
		{"&X-Amz-SignedHeaders=host", "", CodeAuthorizationQueryParametersError},
	} {
		rr := httptest.NewRequest("GET", strings.Replace(examplePresignURL, tc.from, tc.to, 1), nil)
		rr.Host = r.Host
		_, err := Verify(rr, exampleLookup, exampleTime)
		wantCode(t, err, tc.code)
	}

	// Both mechanisms at once.
	r.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential=x")
	_, err = Verify(r, exampleLookup, exampleTime)
	wantCode(t, err, CodeInvalidArgument)
}

func TestHeaderAuthErrors(t *testing.T) {
	base := func() *http.Request {
		r := httptest.NewRequest("GET", "/test.txt", nil)
		r.Host = "examplebucket.s3.amazonaws.com"
		r.Header.Set("Range", "bytes=0-9")
		r.Header.Set("x-amz-content-sha256", EmptySHA256)
		r.Header.Set("x-amz-date", "20130524T000000Z")
		r.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41")
		return r
	}
	r := httptest.NewRequest("GET", "/", nil)
	_, err := Verify(r, exampleLookup, exampleTime)
	wantCode(t, err, CodeAccessDenied)

	for _, tc := range []struct {
		name string
		mod  func(*http.Request)
		code string
	}{
		{"service", func(r *http.Request) {
			r.Header.Set("Authorization", strings.Replace(r.Header.Get("Authorization"), "/s3/", "/iam/", 1))
		}, CodeAuthorizationHeaderMalformed},
		{"scope date", func(r *http.Request) {
			r.Header.Set("Authorization", strings.Replace(r.Header.Get("Authorization"), "/20130524/", "/20130523/", 1))
		}, CodeAuthorizationHeaderMalformed},
		{"missing signature", func(r *http.Request) {
			a := r.Header.Get("Authorization")
			r.Header.Set("Authorization", a[:strings.Index(a, ",Signature")])
		}, CodeAuthorizationHeaderMalformed},
		{"host unsigned", func(r *http.Request) {
			r.Header.Set("Authorization", strings.Replace(r.Header.Get("Authorization"), "host;", "", 1))
		}, CodeAuthorizationHeaderMalformed},
		{"no content sha", func(r *http.Request) { r.Header.Del("x-amz-content-sha256") }, CodeInvalidRequest},
		{"bad content sha", func(r *http.Request) { r.Header.Set("x-amz-content-sha256", "nope") }, CodeInvalidArgument},
		{"no date", func(r *http.Request) { r.Header.Del("x-amz-date") }, CodeAccessDenied},
		{"sigv2", func(r *http.Request) { r.Header.Set("Authorization", "AWS AKID:sig") }, CodeInvalidRequest},
		{"tampered host", func(r *http.Request) { r.Host = "evil.s3.amazonaws.com" }, CodeSignatureDoesNotMatch},
		{"tampered path", func(r *http.Request) { r.URL.Path = "/test.txu"; r.RequestURI = "/test.txu" }, CodeSignatureDoesNotMatch},
		{"tampered method", func(r *http.Request) { r.Method = "DELETE" }, CodeSignatureDoesNotMatch},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := base()
			tc.mod(r)
			_, err := Verify(r, exampleLookup, exampleTime)
			wantCode(t, err, tc.code)
		})
	}
	// Sanity: base verifies.
	mustVerify(t, base(), exampleLookup, exampleTime)
}

// --- aws-chunked (published example: 66560 bytes of 'a', 64 KiB chunks) ---

func buildChunked(sizes []int, data []byte, sigs []string, trailer string) []byte {
	var b bytes.Buffer
	off := 0
	for i, n := range append(sizes, 0) {
		b.WriteString(strconv.FormatInt(int64(n), 16))
		if sigs != nil {
			b.WriteString(";chunk-signature=" + sigs[i])
		}
		b.WriteString("\r\n")
		if n == 0 {
			break
		}
		b.Write(data[off : off+n])
		off += n
		b.WriteString("\r\n")
	}
	b.WriteString(trailer)
	b.WriteString("\r\n")
	return b.Bytes()
}

func exampleChunkedRequest(body []byte) *http.Request {
	r := httptest.NewRequest("PUT", "/examplebucket/chunkObject.txt", bytes.NewReader(body))
	r.Host = "s3.amazonaws.com"
	r.Header.Set("x-amz-date", "20130524T000000Z")
	r.Header.Set("x-amz-storage-class", "REDUCED_REDUNDANCY")
	r.Header.Set("Content-Encoding", "aws-chunked")
	r.Header.Set("x-amz-decoded-content-length", "66560")
	r.Header.Set("Content-Length", "66824")
	r.Header.Set("x-amz-content-sha256", StreamingPayload)
	r.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=content-encoding;content-length;host;x-amz-content-sha256;x-amz-date;x-amz-decoded-content-length;x-amz-storage-class,Signature=4f232c4386841ef735655705268965c44a0e4690baa4adea153f7db9fa80a0a9")
	return r
}

var exampleChunkSigs = []string{
	"ad80c730a21e5b8d04586a2213dd63b9a0e99e0e2307b0ade35a65485a288648",
	"0055627c9e194cb4542bae2aa5492e3c1575bbb81b612b7d234b86a503ef5497",
	"b6c6ea8a5354eaf15b3cb7646744f4275b71ea724fed81ceb9323e279d449df9",
}

func TestAWSExampleChunked(t *testing.T) {
	payload := bytes.Repeat([]byte{'a'}, 66560)
	body := buildChunked([]int{65536, 1024}, payload, exampleChunkSigs, "")
	if len(body) != 66824 {
		t.Fatalf("encoded length %d, want 66824", len(body))
	}
	r := exampleChunkedRequest(body)
	res := mustVerify(t, r, exampleLookup, exampleTime)
	if res.Signature != "4f232c4386841ef735655705268965c44a0e4690baa4adea153f7db9fa80a0a9" {
		t.Fatalf("seed signature %s", res.Signature)
	}
	data, br, err := readAll(t, r, res)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if !bytes.Equal(data, payload) || br.DecodedLength() != 66560 {
		t.Fatalf("decoded %d bytes, DecodedLength %d", len(data), br.DecodedLength())
	}

	// Small reads exercise chunk boundaries.
	r = exampleChunkedRequest(body)
	b2, err := Body(r, res, nil)
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(struct{ io.Reader }{io.LimitReader(b2, 1<<20)})
	if err != nil || len(got) != len(payload) {
		t.Fatalf("got %d %v", len(got), err)
	}

	// Each chunk signature, when corrupted, must fail.
	for i := range exampleChunkSigs {
		sigs := append([]string(nil), exampleChunkSigs...)
		sigs[i] = strings.Repeat("0", 64)
		r := exampleChunkedRequest(buildChunked([]int{65536, 1024}, payload, sigs, ""))
		_, _, err := readAll(t, r, res)
		wantCode(t, err, CodeSignatureDoesNotMatch)
	}

	// Tampered chunk data.
	bad := append([]byte(nil), body...)
	bad[1000] = 'b'
	_, _, err = readAll(t, exampleChunkedRequest(bad), res)
	wantCode(t, err, CodeSignatureDoesNotMatch)

	// Truncated body.
	_, _, err = readAll(t, exampleChunkedRequest(body[:40000]), res)
	wantCode(t, err, CodeIncompleteBody)
	_, _, err = readAll(t, exampleChunkedRequest(body[:66700]), res)
	wantCode(t, err, CodeIncompleteBody)

	// Decoded length mismatch.
	r = exampleChunkedRequest(body)
	res2 := *res
	r.Header.Set("x-amz-decoded-content-length", "66561")
	_, _, err = readAll(t, r, &res2)
	wantCode(t, err, CodeIncompleteBody)

	// Without a Result (auth disabled) the body still decodes.
	data, _, err = readAll(t, exampleChunkedRequest(body), nil)
	if err != nil || !bytes.Equal(data, payload) {
		t.Fatalf("nil result: %d %v", len(data), err)
	}
}

func TestChunkHeaderLineBounded(t *testing.T) {
	r := exampleChunkedRequest(append([]byte("10000;chunk-signature="), bytes.Repeat([]byte{'a'}, 1<<20)...))
	res := mustVerify(t, r, exampleLookup, exampleTime)
	_, _, err := readAll(t, r, res)
	wantCode(t, err, CodeIncompleteBody)
}

// --- checksums ---

func TestCRC64NVMEVector(t *testing.T) {
	h := NewChecksumHash(ChecksumCRC64NVME)
	h.Write([]byte("123456789"))
	if got := binary.BigEndian.Uint64(h.Sum(nil)); got != 0xae8b14860a799888 {
		t.Fatalf("crc64nvme(123456789) = %#x", got)
	}
	h = NewChecksumHash(ChecksumCRC32C)
	h.Write([]byte("123456789"))
	if got := binary.BigEndian.Uint32(h.Sum(nil)); got != 0xe3069283 {
		t.Fatalf("crc32c(123456789) = %#x", got)
	}
}

func b64(algo string, data []byte) string {
	h := NewChecksumHash(algo)
	h.Write(data)
	return base64.StdEncoding.EncodeToString(h.Sum(nil))
}

func plainRequest(body string) *http.Request {
	r := httptest.NewRequest("PUT", "/b/k", strings.NewReader(body))
	r.Header.Set("x-amz-content-sha256", UnsignedPayload)
	return r
}

func TestPlainBodyChecksumsAndMD5(t *testing.T) {
	body := "hello checksums"
	r := plainRequest(body)
	for _, algo := range ChecksumAlgorithms {
		r.Header.Set("x-amz-checksum-"+algo, b64(algo, []byte(body)))
	}
	sum := md5Sum(body)
	r.Header.Set("Content-MD5", sum)
	data, br, err := readAll(t, r, nil)
	if err != nil || string(data) != body {
		t.Fatalf("%q %v", data, err)
	}
	for _, algo := range ChecksumAlgorithms {
		if br.Checksums()[algo] != b64(algo, []byte(body)) {
			t.Fatalf("%s: %v", algo, br.Checksums())
		}
	}

	r = plainRequest(body)
	r.Header.Set("x-amz-checksum-crc32", b64("crc32", []byte("other")))
	_, _, err = readAll(t, r, nil)
	wantCode(t, err, CodeBadDigest)

	r = plainRequest(body)
	r.Header.Set("x-amz-checksum-crc32", "notbase64!")
	_, err = Body(r, nil, nil)
	wantCode(t, err, CodeInvalidRequest)

	r = plainRequest(body)
	r.Header.Set("Content-MD5", md5Sum("other"))
	_, _, err = readAll(t, r, nil)
	wantCode(t, err, CodeBadDigest)

	r = plainRequest(body)
	r.Header.Set("Content-MD5", "abc")
	_, err = Body(r, nil, nil)
	wantCode(t, err, CodeInvalidDigest)

	// Algorithm requested without a value: computed and exposed.
	r = plainRequest(body)
	r.Header.Set("x-amz-sdk-checksum-algorithm", "CRC32C")
	_, br, err = readAll(t, r, nil)
	if err != nil || br.Checksums()["crc32c"] != b64("crc32c", []byte(body)) {
		t.Fatalf("%v %v", err, br.Checksums())
	}

	// Truncated plain body (Content-Length larger than what arrives).
	raw := "PUT /b/k HTTP/1.1\r\nHost: x\r\nContent-Length: 10\r\nX-Amz-Content-Sha256: UNSIGNED-PAYLOAD\r\n\r\nabc"
	sr, err := http.ReadRequest(bufio.NewReader(strings.NewReader(raw)))
	if err != nil {
		t.Fatal(err)
	}
	_, _, err = readAll(t, sr, nil)
	wantCode(t, err, CodeIncompleteBody)
}

func md5Sum(s string) string {
	h := md5.Sum([]byte(s))
	return base64.StdEncoding.EncodeToString(h[:])
}

func TestUnsignedTrailer(t *testing.T) {
	payload := bytes.Repeat([]byte("0123456789"), 1000)
	mk := func(trailer string, decoded int) *http.Request {
		body := buildChunked([]int{8192, len(payload) - 8192}, payload, nil, trailer)
		r := httptest.NewRequest("PUT", "/b/k", bytes.NewReader(body))
		r.Header.Set("x-amz-content-sha256", StreamingUnsignedPayloadTrailer)
		r.Header.Set("Content-Encoding", "aws-chunked")
		r.Header.Set("x-amz-decoded-content-length", strconv.Itoa(decoded))
		r.Header.Set("x-amz-trailer", "x-amz-checksum-crc32")
		return r
	}
	good := "x-amz-checksum-crc32:" + b64("crc32", payload) + "\r\n"
	data, br, err := readAll(t, mk(good, len(payload)), nil)
	if err != nil || !bytes.Equal(data, payload) {
		t.Fatalf("%d %v", len(data), err)
	}
	if br.Checksums()["crc32"] != b64("crc32", payload) {
		t.Fatalf("checksums %v", br.Checksums())
	}

	var crc [4]byte
	binary.BigEndian.PutUint32(crc[:], crc32.ChecksumIEEE(payload)+1)
	bad := "x-amz-checksum-crc32:" + base64.StdEncoding.EncodeToString(crc[:]) + "\r\n"
	_, _, err = readAll(t, mk(bad, len(payload)), nil)
	wantCode(t, err, CodeBadDigest)

	_, _, err = readAll(t, mk("", len(payload)), nil) // announced trailer missing
	wantCode(t, err, CodeInvalidRequest)

	_, _, err = readAll(t, mk(good, len(payload)-1), nil)
	wantCode(t, err, CodeIncompleteBody)

	r := mk(good, len(payload))
	r.Header.Set("x-amz-trailer", "x-amz-foo")
	_, err = Body(r, nil, nil)
	wantCode(t, err, CodeInvalidRequest)
}

// --- round trips with the AWS SDK Go v2 signer ---

var (
	sdkCreds = aws.Credentials{AccessKeyID: "AKIDROUNDTRIP", SecretAccessKey: "s3cr3t/key+with=chars"}
	sdkNow   = time.Date(2026, 12, 28, 12, 34, 56, 0, time.UTC)
	sdkLook  = lookupFor(sdkCreds.AccessKeyID, sdkCreds.SecretAccessKey)
	signer   = v4.NewSigner(func(o *v4.SignerOptions) { o.DisableURIPathEscaping = true })
)

// newClientRequest builds an outgoing request for bucket/key the way the S3
// SDK serializes it (path escaped with EscapePath, no double-encoding).
func newClientRequest(t *testing.T, method, bucket, key, rawQuery string, body []byte) *http.Request {
	t.Helper()
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequest(method, "http://127.0.0.1:7777/", rd)
	if err != nil {
		t.Fatal(err)
	}
	p := "/" + bucket
	if key != "" {
		p += "/" + key
	}
	req.URL.Path = p
	req.URL.RawPath = httpbinding.EscapePath(p, false)
	req.URL.RawQuery = rawQuery
	return req
}

// toServer serializes a client request onto the wire and parses it back the
// way net/http's server does.
func toServer(t *testing.T, req *http.Request) *http.Request {
	t.Helper()
	if req.GetBody != nil {
		b, err := req.GetBody()
		if err != nil {
			t.Fatal(err)
		}
		req.Body = b
	}
	var buf bytes.Buffer
	if err := req.Write(&buf); err != nil {
		t.Fatal(err)
	}
	sr, err := http.ReadRequest(bufio.NewReader(&buf))
	if err != nil {
		t.Fatal(err)
	}
	return sr
}

func signHeader(t *testing.T, req *http.Request, payloadHash string) {
	t.Helper()
	req.Header.Set("X-Amz-Content-Sha256", payloadHash)
	if err := signer.SignHTTP(context.Background(), sdkCreds, req, payloadHash, "s3", "us-east-1", sdkNow); err != nil {
		t.Fatal(err)
	}
}

var roundTripKeys = []string{
	"plain.txt",
	"dir/sub/file name with spaces.txt",
	"a+b=c&d.txt",
	"ünïcödé/日本語/файл.bin",
	"weird !$'()*,;:@[]~`^{}|\"<>#%.txt",
	"question?mark",
	"trailing/",
	"tab\there",
}

func TestSDKRoundTripHeader(t *testing.T) {
	for _, key := range roundTripKeys {
		t.Run(key, func(t *testing.T) {
			body := []byte("payload for " + key)
			req := newClientRequest(t, "PUT", "bucket", key, "", body)
			req.Header.Set("Content-Type", "text/plain")
			req.Header.Set("X-Amz-Meta-Note", "  spaced    value  ")
			signHeader(t, req, sha256Hex(body))
			sr := toServer(t, req)
			if sr.URL.Path != "/bucket/"+key {
				t.Fatalf("server path %q", sr.URL.Path)
			}
			res := mustVerify(t, sr, sdkLook, sdkNow.Add(time.Minute))
			data, _, err := readAll(t, sr, res)
			if err != nil || !bytes.Equal(data, body) {
				t.Fatalf("%q %v", data, err)
			}

			// Unsigned payload.
			req = newClientRequest(t, "GET", "bucket", key, "", nil)
			signHeader(t, req, UnsignedPayload)
			mustVerify(t, toServer(t, req), sdkLook, sdkNow)

			// Tampered path: signed for key, sent for key+"x".
			req = newClientRequest(t, "GET", "bucket", key, "", nil)
			signHeader(t, req, EmptySHA256)
			req.URL.Path += "x"
			req.URL.RawPath = httpbinding.EscapePath(req.URL.Path, false)
			_, err = Verify(toServer(t, req), sdkLook, sdkNow)
			wantCode(t, err, CodeSignatureDoesNotMatch)
		})
	}
}

func TestSDKRoundTripQuery(t *testing.T) {
	for _, q := range []string{
		"list-type=2&prefix=&delimiter=%2F",
		"uploads",
		"acl=",
		"prefix=a%20b%2Bc&max-keys=10&encoding-type=url",
		"prefix=%E6%97%A5%E6%9C%AC&start-after=x~y*z",
		"tagging&versionId=",
		"a=2&a=1&b=",
	} {
		t.Run(q, func(t *testing.T) {
			req := newClientRequest(t, "GET", "bucket", "", q, nil)
			signHeader(t, req, EmptySHA256)
			sr := toServer(t, req)
			mustVerify(t, sr, sdkLook, sdkNow)

			sr.URL.RawQuery += "&injected=1"
			_, err := Verify(sr, sdkLook, sdkNow)
			wantCode(t, err, CodeSignatureDoesNotMatch)
		})
	}
}

func TestSDKRoundTripNegative(t *testing.T) {
	req := newClientRequest(t, "PUT", "bucket", "k", "", []byte("data"))
	req.Header.Set("X-Amz-Meta-A", "1")
	signHeader(t, req, sha256Hex([]byte("data")))

	_, err := Verify(toServer(t, req), lookupFor(sdkCreds.AccessKeyID, "wrong"), sdkNow)
	wantCode(t, err, CodeSignatureDoesNotMatch)

	_, err = Verify(toServer(t, req), sdkLook, sdkNow.Add(20*time.Minute))
	wantCode(t, err, CodeRequestTimeTooSkewed)

	sr := toServer(t, req)
	sr.Header.Set("X-Amz-Meta-A", "2")
	_, err = Verify(sr, sdkLook, sdkNow)
	wantCode(t, err, CodeSignatureDoesNotMatch)

	// Body swapped after signing.
	sr = toServer(t, req)
	res := mustVerify(t, sr, sdkLook, sdkNow)
	sr.Body = io.NopCloser(strings.NewReader("DATA"))
	_, _, err = readAll(t, sr, res)
	wantCode(t, err, CodeXAmzContentSHA256Mismatch)
}

func TestSDKPresign(t *testing.T) {
	for _, key := range roundTripKeys {
		t.Run(key, func(t *testing.T) {
			req := newClientRequest(t, "GET", "bucket", key, "X-Amz-Expires=900&response-content-type=text%2Fplain&x-id=GetObject", nil)
			u, hdr, err := signer.PresignHTTP(context.Background(), sdkCreds, req, UnsignedPayload, "s3", "eu-west-1", sdkNow)
			if err != nil {
				t.Fatal(err)
			}
			creq, err := http.NewRequest("GET", u, nil)
			if err != nil {
				t.Fatal(err)
			}
			for k, v := range hdr {
				if k != "Host" {
					creq.Header[k] = v
				}
			}
			sr := toServer(t, creq)
			res := mustVerify(t, sr, sdkLook, sdkNow.Add(10*time.Minute))
			if !res.Presigned || res.Region != "eu-west-1" || res.PayloadHash != UnsignedPayload {
				t.Fatalf("%+v", res)
			}

			_, err = Verify(sr, sdkLook, sdkNow.Add(901*time.Second))
			wantCode(t, err, CodeAccessDenied)

			_, err = Verify(sr, lookupFor(sdkCreds.AccessKeyID, "nope"), sdkNow)
			wantCode(t, err, CodeSignatureDoesNotMatch)

			sr.URL.RawQuery = strings.Replace(sr.URL.RawQuery, "text%2Fplain", "text%2Fhtml", 1)
			_, err = Verify(sr, sdkLook, sdkNow)
			wantCode(t, err, CodeSignatureDoesNotMatch)
		})
	}
}

// TestSDKPresignPut checks a presigned PUT that also signs a header.
func TestSDKPresignPut(t *testing.T) {
	req := newClientRequest(t, "PUT", "bucket", "up load.bin", "X-Amz-Expires=60", []byte("xyz"))
	req.Header.Set("Content-Type", "application/x-test")
	u, hdr, err := signer.PresignHTTP(context.Background(), sdkCreds, req, UnsignedPayload, "s3", "us-east-1", sdkNow)
	if err != nil {
		t.Fatal(err)
	}
	creq, _ := http.NewRequest("PUT", u, strings.NewReader("xyz"))
	for k, v := range hdr {
		if k != "Host" {
			creq.Header[k] = v
		}
	}
	sr := toServer(t, creq)
	res := mustVerify(t, sr, sdkLook, sdkNow)
	data, _, err := readAll(t, sr, res)
	if err != nil || string(data) != "xyz" {
		t.Fatalf("%q %v", data, err)
	}
	sr = toServer(t, creq)
	sr.Header.Set("Content-Type", "text/html")
	_, err = Verify(sr, sdkLook, sdkNow)
	wantCode(t, err, CodeSignatureDoesNotMatch)
}

// signedStreamingRequest builds a STREAMING-AWS4-HMAC-SHA256-PAYLOAD[-TRAILER]
// request. Chunk signatures come from the SDK's StreamSigner (whose
// string-to-sign with empty headers equals the aws-chunked one); the trailer
// signature, which the Go SDK does not produce, is computed here.
func signedStreamingRequest(t *testing.T, payload []byte, chunk int, trailers string, mutate func(sigs []string)) *http.Request {
	t.Helper()
	var sizes []int
	for off := 0; off < len(payload); off += chunk {
		sizes = append(sizes, min(chunk, len(payload)-off))
	}
	mode := StreamingPayload
	trailerBlock := ""
	placeholderTrailer := ""
	if trailers != "" {
		mode = StreamingPayloadTrailer
		placeholderTrailer = trailers + "x-amz-trailer-signature:" + strings.Repeat("0", 64) + "\r\n"
	}
	zero := make([]string, len(sizes)+1)
	for i := range zero {
		zero[i] = strings.Repeat("0", 64)
	}
	encLen := len(buildChunked(sizes, payload, zero, placeholderTrailer))

	req := newClientRequest(t, "PUT", "bucket", "streamed obj", "", nil)
	req.Header.Set("Content-Encoding", "aws-chunked")
	req.Header.Set("X-Amz-Decoded-Content-Length", strconv.Itoa(len(payload)))
	if trailers != "" {
		var names []string
		for _, l := range strings.Split(strings.TrimSpace(trailers), "\r\n") {
			n, _, _ := strings.Cut(l, ":")
			names = append(names, n)
		}
		req.Header.Set("X-Amz-Trailer", strings.Join(names, ","))
	}
	req.ContentLength = int64(encLen)
	signHeader(t, req, mode)
	authz := req.Header.Get("Authorization")
	seedHex := authz[strings.Index(authz, "Signature=")+len("Signature="):]
	seed, _ := hex.DecodeString(seedHex)

	ss := v4.NewStreamSigner(sdkCreds, "s3", "us-east-1", seed)
	sigs := make([]string, 0, len(sizes)+1)
	off := 0
	for _, n := range append(sizes, 0) {
		s, err := ss.GetSignature(context.Background(), nil, payload[off:off+n], sdkNow)
		if err != nil {
			t.Fatal(err)
		}
		sigs = append(sigs, hex.EncodeToString(s))
		off += n
	}
	if trailers != "" {
		var canon strings.Builder
		for _, l := range strings.Split(strings.TrimSpace(trailers), "\r\n") {
			canon.WriteString(l + "\n")
		}
		key := deriveSigningKey(sdkCreds.SecretAccessKey, sdkNow.Format("20060102"), "us-east-1", "s3")
		sts := "AWS4-HMAC-SHA256-TRAILER\n" + sdkNow.Format(amzDateFormat) + "\n" +
			sdkNow.Format("20060102") + "/us-east-1/s3/aws4_request\n" + sigs[len(sigs)-1] + "\n" + sha256Hex([]byte(canon.String()))
		trailerBlock = trailers + "x-amz-trailer-signature:" + hex.EncodeToString(hmacSHA256(key, []byte(sts))) + "\r\n"
	}
	if mutate != nil {
		mutate(sigs)
	}
	body := buildChunked(sizes, payload, sigs, trailerBlock)
	if len(body) != encLen {
		t.Fatalf("length mismatch %d vs %d", len(body), encLen)
	}
	req.Body = io.NopCloser(bytes.NewReader(body))
	return toServer(t, req)
}

func TestSDKSignedStreaming(t *testing.T) {
	payload := make([]byte, 200*1024+17)
	for i := range payload {
		payload[i] = byte(i * 7)
	}
	sr := signedStreamingRequest(t, payload, 64*1024, "", nil)
	res := mustVerify(t, sr, sdkLook, sdkNow)
	data, _, err := readAll(t, sr, res)
	if err != nil || !bytes.Equal(data, payload) {
		t.Fatalf("%d %v", len(data), err)
	}

	sr = signedStreamingRequest(t, payload, 64*1024, "", func(s []string) { s[1] = s[2] })
	res = mustVerify(t, sr, sdkLook, sdkNow)
	_, _, err = readAll(t, sr, res)
	wantCode(t, err, CodeSignatureDoesNotMatch)

	// Signed trailer with CRC32 + SHA256.
	tr := "x-amz-checksum-crc32:" + b64("crc32", payload) + "\r\n" +
		"x-amz-checksum-sha256:" + b64("sha256", payload) + "\r\n"
	sr = signedStreamingRequest(t, payload, 64*1024, tr, nil)
	res = mustVerify(t, sr, sdkLook, sdkNow)
	data, br, err := readAll(t, sr, res)
	if err != nil || !bytes.Equal(data, payload) {
		t.Fatalf("%d %v", len(data), err)
	}
	if br.Checksums()["crc32"] != b64("crc32", payload) || br.Checksums()["sha256"] != b64("sha256", payload) {
		t.Fatalf("checksums %v", br.Checksums())
	}

	// Trailer value altered after signing -> trailer signature mismatch.
	sr = signedStreamingRequest(t, payload, 64*1024, tr, nil)
	res = mustVerify(t, sr, sdkLook, sdkNow)
	raw, _ := io.ReadAll(sr.Body)
	good := b64("crc32", payload)
	raw = bytes.Replace(raw, []byte(good), []byte(b64("crc32", []byte("x"))), 1)
	sr.Body = io.NopCloser(bytes.NewReader(raw))
	_, _, err = readAll(t, sr, res)
	wantCode(t, err, CodeSignatureDoesNotMatch)

	// Correctly signed but wrong checksum -> BadDigest.
	wrong := "x-amz-checksum-crc32:" + b64("crc32", []byte("other")) + "\r\n"
	sr = signedStreamingRequest(t, payload, 64*1024, wrong, nil)
	res = mustVerify(t, sr, sdkLook, sdkNow)
	_, _, err = readAll(t, sr, res)
	wantCode(t, err, CodeBadDigest)
}

func TestHelpers(t *testing.T) {
	if got := StripAWSChunked("aws-chunked, gzip"); got != "gzip" {
		t.Fatalf("StripAWSChunked = %q", got)
	}
	if got := StripAWSChunked("aws-chunked"); got != "" {
		t.Fatalf("StripAWSChunked = %q", got)
	}
	r := httptest.NewRequest("GET", examplePresignURL, nil)
	if !IsSigV4Request(r) {
		t.Fatal("presigned not detected")
	}
	r = httptest.NewRequest("GET", "/", nil)
	if IsSigV4Request(r) {
		t.Fatal("plain request detected")
	}
	r.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential=x")
	if !IsSigV4Request(r) {
		t.Fatal("header auth not detected")
	}
	if got := uriEncode("a b/ü~*", true); got != "a%20b/%C3%BC~%2A" {
		t.Fatalf("uriEncode = %s", got)
	}
}

// TestUnsignedAmzHeadersRejected: an x-amz-* header outside SignedHeaders is
// rejected (header auth and presigned), except x-amz-content-sha256 on
// presigned requests.
func TestUnsignedAmzHeadersRejected(t *testing.T) {
	const msg = "There were headers present in the request which were not signed"
	wantUnsigned := func(t *testing.T, err error) {
		t.Helper()
		wantCode(t, err, CodeAccessDenied)
		var e *Error
		if errors.As(err, &e) && e.Message != msg {
			t.Fatalf("message %q", e.Message)
		}
	}

	// Header auth: the SDK signs every header it sends; one added afterwards is unsigned.
	req := newClientRequest(t, "PUT", "bucket", "k", "", []byte("data"))
	req.Header.Set("X-Amz-Meta-A", "1")
	signHeader(t, req, sha256Hex([]byte("data")))
	sr := toServer(t, req)
	mustVerify(t, sr, sdkLook, sdkNow)
	sr.Header.Set("X-Amz-Copy-Source", "bucket/secret")
	_, err := Verify(sr, sdkLook, sdkNow)
	wantUnsigned(t, err)

	// Presigned PUT: injected copy source / metadata are rejected.
	preq := newClientRequest(t, "PUT", "bucket", "upload.txt", "X-Amz-Expires=60", nil)
	u, hdr, err := signer.PresignHTTP(context.Background(), sdkCreds, preq, UnsignedPayload, "s3", "us-east-1", sdkNow)
	if err != nil {
		t.Fatal(err)
	}
	for _, h := range []string{"X-Amz-Copy-Source", "X-Amz-Meta-Evil", "X-Amz-Metadata-Directive"} {
		creq, _ := http.NewRequest("PUT", u, strings.NewReader("x"))
		for k, v := range hdr {
			if k != "Host" {
				creq.Header[k] = v
			}
		}
		creq.Header.Set(h, "v")
		_, err := Verify(toServer(t, creq), sdkLook, sdkNow)
		wantUnsigned(t, err)
	}
	// ...but an unsigned x-amz-content-sha256 is allowed on presigned requests.
	creq, _ := http.NewRequest("PUT", u, strings.NewReader("x"))
	creq.Header.Set("X-Amz-Content-Sha256", UnsignedPayload)
	mustVerify(t, toServer(t, creq), sdkLook, sdkNow)
}
