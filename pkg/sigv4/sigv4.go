// Package sigv4 verifies AWS Signature Version 4 requests the way Amazon S3
// does: header-signed requests, presigned (query) requests, aws-chunked
// streaming payloads (signed and unsigned, with or without trailers) and the
// S3 additional checksums (CRC32, CRC32C, SHA-1, SHA-256, CRC64NVME) plus
// Content-MD5.
//
// The package has no dependencies on the rest of beamdrop. Typical use:
//
//	res, err := sigv4.Verify(r, lookup, time.Now())
//	if err != nil { /* map *sigv4.Error to an S3 XML error */ }
//	body, err := sigv4.Body(r, res, lookup)
//	if err != nil { ... }
//	defer body.Close()
//	// stream body to a temp file; ANY Read error means the upload must be discarded.
//
// Additions to the shared interface contract (all additive, nothing renamed):
//   - ErrUnknownAccessKey: the sentinel a CredentialLookup returns for an unknown key.
//   - Error has two extra optional fields, CanonicalRequest and StringToSign, filled on
//     SignatureDoesNotMatch (S3 echoes them in its XML error), and an Unwrap method.
//   - Result has extra exported fields SignedAt, Expires (presigned only) and Signature.
//   - IsSigV4Request(r) helper for request detection, StripAWSChunked helper for
//     Content-Encoding, and the error code constants Code*.
//   - Body accepts res == nil (or a Result not produced by Verify, e.g. when auth is
//     disabled): the payload is still decoded and hashes/checksums are still
//     verified, but aws-chunked chunk/trailer signatures cannot be checked.
package sigv4

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Algorithm is the only signing algorithm supported.
const Algorithm = "AWS4-HMAC-SHA256"

// Special x-amz-content-sha256 values.
const (
	UnsignedPayload                 = "UNSIGNED-PAYLOAD"
	StreamingPayload                = "STREAMING-AWS4-HMAC-SHA256-PAYLOAD"
	StreamingPayloadTrailer         = "STREAMING-AWS4-HMAC-SHA256-PAYLOAD-TRAILER"
	StreamingUnsignedPayloadTrailer = "STREAMING-UNSIGNED-PAYLOAD-TRAILER"
	// EmptySHA256 is the hex SHA-256 of the empty string.
	EmptySHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
)

const (
	amzDateFormat   = "20060102T150405Z"
	scopeDateFormat = "20060102"
	// MaxClockSkew is the allowed difference between the request time and now.
	MaxClockSkew = 15 * time.Minute
	// MaxPresignExpires is the longest X-Amz-Expires S3 accepts (7 days).
	MaxPresignExpires = 604800
)

// ErrUnknownAccessKey must be returned by a CredentialLookup when the access key
// does not exist. Verify maps it to InvalidAccessKeyId.
var ErrUnknownAccessKey = errors.New("sigv4: unknown access key")

// CredentialLookup returns the secret key for an access key id, or
// ErrUnknownAccessKey if it does not exist. Any other error becomes InternalError.
type CredentialLookup func(accessKeyID string) (secret string, err error)

// Result describes a successfully verified request.
type Result struct {
	AccessKeyID string
	Region      string
	Presigned   bool
	// PayloadHash is the value of x-amz-content-sha256 (for presigned requests the
	// X-Amz-Content-Sha256 query parameter, or UNSIGNED-PAYLOAD).
	PayloadHash string

	// SignedAt is the request time (x-amz-date / Date / X-Amz-Date).
	SignedAt time.Time
	// Expires is the presigned URL lifetime (0 for header auth).
	Expires time.Duration
	// Signature is the request (seed) signature, lower-case hex.
	Signature string

	signingKey []byte
	scope      string
	amzDate    string
}

// S3 error codes produced by this package.
const (
	CodeAccessDenied                      = "AccessDenied"
	CodeSignatureDoesNotMatch             = "SignatureDoesNotMatch"
	CodeInvalidAccessKeyID                = "InvalidAccessKeyId"
	CodeRequestTimeTooSkewed              = "RequestTimeTooSkewed"
	CodeAuthorizationHeaderMalformed      = "AuthorizationHeaderMalformed"
	CodeAuthorizationQueryParametersError = "AuthorizationQueryParametersError"
	CodeXAmzContentSHA256Mismatch         = "XAmzContentSHA256Mismatch"
	CodeBadDigest                         = "BadDigest"
	CodeInvalidDigest                     = "InvalidDigest"
	CodeIncompleteBody                    = "IncompleteBody"
	CodeInvalidRequest                    = "InvalidRequest"
	CodeInvalidArgument                   = "InvalidArgument"
	CodeMissingSecurityHeader             = "MissingSecurityHeader"
	CodeInternalError                     = "InternalError"
)

// Error is an S3-style error. Status is the HTTP status code to return.
type Error struct {
	Code    string
	Message string
	Status  int

	// Filled for SignatureDoesNotMatch only (S3 returns them in the XML body).
	CanonicalRequest string
	StringToSign     string

	cause error
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

// Unwrap returns the underlying cause (e.g. the CredentialLookup error or an I/O error).
func (e *Error) Unwrap() error { return e.cause }

func newErr(code string, status int, format string, args ...any) *Error {
	return &Error{Code: code, Status: status, Message: fmt.Sprintf(format, args...)}
}

func errHeaderMalformed(format string, args ...any) *Error {
	return newErr(CodeAuthorizationHeaderMalformed, http.StatusBadRequest,
		"The authorization header is malformed; "+format, args...)
}

func errQueryMalformed(format string, args ...any) *Error {
	return newErr(CodeAuthorizationQueryParametersError, http.StatusBadRequest, format, args...)
}

// IsSigV4Request reports whether r carries SigV4 authentication, either an
// Authorization header starting with "AWS4-HMAC-SHA256 " or an X-Amz-Algorithm
// query parameter of AWS4-HMAC-SHA256.
func IsSigV4Request(r *http.Request) bool {
	if strings.HasPrefix(r.Header.Get("Authorization"), Algorithm+" ") {
		return true
	}
	return queryParam(r.URL.RawQuery, "X-Amz-Algorithm") == Algorithm
}

// queryParam returns the first value of key from a raw query without
// allocating a full url.Values.
func queryParam(rawQuery, key string) string {
	for rawQuery != "" {
		var part string
		part, rawQuery, _ = strings.Cut(rawQuery, "&")
		k, v, _ := strings.Cut(part, "=")
		if dk, err := url.QueryUnescape(k); err == nil && dk == key {
			dv, err := url.QueryUnescape(v)
			if err != nil {
				return ""
			}
			return dv
		}
	}
	return ""
}

// StripAWSChunked removes the "aws-chunked" token from a Content-Encoding
// value, returning what should be stored as the object's Content-Encoding.
func StripAWSChunked(contentEncoding string) string {
	var out []string
	for _, p := range strings.Split(contentEncoding, ",") {
		p = strings.TrimSpace(p)
		if p == "" || strings.EqualFold(p, "aws-chunked") {
			continue
		}
		out = append(out, p)
	}
	return strings.Join(out, ",")
}

// credential is the parsed Credential=AK/date/region/service/aws4_request.
type credential struct {
	accessKey string
	date      string
	region    string
	service   string
}

func (c credential) scope() string {
	return c.date + "/" + c.region + "/" + c.service + "/aws4_request"
}

func parseCredential(s string) (credential, string) {
	parts := strings.Split(s, "/")
	if len(parts) != 5 {
		return credential{}, "the Credential is mal-formed; expecting \"<YOUR-AKID>/YYYYMMDD/REGION/SERVICE/aws4_request\"."
	}
	c := credential{accessKey: parts[0], date: parts[1], region: parts[2], service: parts[3]}
	if c.accessKey == "" {
		return c, "the Credential is mal-formed; access key id is empty."
	}
	if _, err := time.Parse(scopeDateFormat, c.date); err != nil || len(c.date) != 8 {
		return c, fmt.Sprintf("incorrect date format %q. This date in the credential must be in the format \"yyyyMMdd\".", c.date)
	}
	if c.region == "" {
		return c, "the region is empty."
	}
	if c.service != "s3" {
		return c, fmt.Sprintf("incorrect service %q. This endpoint belongs to \"s3\".", c.service)
	}
	if parts[4] != "aws4_request" {
		return c, fmt.Sprintf("incorrect terminal %q. This endpoint uses \"aws4_request\".", parts[4])
	}
	return c, ""
}

// authParams is everything needed to recompute a signature.
type authParams struct {
	cred          credential
	signedHeaders []string
	signedStr     string
	signature     string
	t             time.Time
	payloadHash   string
	presigned     bool
	expires       time.Duration
}

// Verify authenticates a header-signed or presigned request. It does not read r.Body.
func Verify(r *http.Request, lookup CredentialLookup, now time.Time) (*Result, error) {
	authz := r.Header.Get("Authorization")
	hasHeader := authz != ""
	hasQuery := queryHas(r.URL.RawQuery, "X-Amz-Algorithm") ||
		queryHas(r.URL.RawQuery, "X-Amz-Signature") || queryHas(r.URL.RawQuery, "X-Amz-Credential")

	var p *authParams
	var e *Error
	switch {
	case hasHeader && hasQuery:
		return nil, newErr(CodeInvalidArgument, http.StatusBadRequest,
			"Only one auth mechanism allowed; only the X-Amz-Algorithm query parameter or the Authorization header should be specified")
	case hasHeader:
		p, e = parseHeaderAuth(r, now)
	case hasQuery:
		p, e = parsePresigned(r, now)
	default:
		return nil, newErr(CodeAccessDenied, http.StatusForbidden, "Request is missing Authentication information")
	}
	if e != nil {
		return nil, e
	}
	if e := checkUnsignedAmzHeaders(r, p); e != nil {
		return nil, e
	}

	if lookup == nil {
		return nil, newErr(CodeInternalError, http.StatusInternalServerError, "no credential lookup configured")
	}
	secret, err := lookup(p.cred.accessKey)
	if err != nil {
		if errors.Is(err, ErrUnknownAccessKey) {
			return nil, &Error{Code: CodeInvalidAccessKeyID, Status: http.StatusForbidden,
				Message: "The AWS Access Key Id you provided does not exist in our records.", cause: err}
		}
		return nil, &Error{Code: CodeInternalError, Status: http.StatusInternalServerError,
			Message: "We encountered an internal error. Please try again.", cause: err}
	}

	key := deriveSigningKey(secret, p.cred.date, p.cred.region, p.cred.service)
	amzDate := p.t.UTC().Format(amzDateFormat)
	scope := p.cred.scope()

	canonicalHeaders := buildCanonicalHeaders(r, p.signedHeaders)
	query := canonicalQuery(r.URL.RawQuery, p.presigned)

	var lastCR, lastSTS string
	ok := false
	for _, uri := range candidateURIs(r) {
		cr := strings.Join([]string{r.Method, uri, query, canonicalHeaders, p.signedStr, p.payloadHash}, "\n")
		sts := stringToSign(amzDate, scope, cr)
		sig := hex.EncodeToString(hmacSHA256(key, []byte(sts)))
		if hmac.Equal([]byte(sig), []byte(strings.ToLower(p.signature))) {
			ok = true
			break
		}
		if lastCR == "" {
			lastCR, lastSTS = cr, sts
		}
	}
	if !ok {
		return nil, &Error{Code: CodeSignatureDoesNotMatch, Status: http.StatusForbidden,
			Message:          "The request signature we calculated does not match the signature you provided. Check your key and signing method.",
			CanonicalRequest: lastCR, StringToSign: lastSTS}
	}

	return &Result{
		AccessKeyID: p.cred.accessKey,
		Region:      p.cred.region,
		Presigned:   p.presigned,
		PayloadHash: p.payloadHash,
		SignedAt:    p.t,
		Expires:     p.expires,
		Signature:   strings.ToLower(p.signature),
		signingKey:  key,
		scope:       scope,
		amzDate:     amzDate,
	}, nil
}

// checkUnsignedAmzHeaders rejects requests carrying an x-amz-* header that is
// not covered by the signature, as S3 does: such headers change the meaning of
// a request (x-amz-copy-source, x-amz-meta-*, x-amz-metadata-directive...), so
// accepting them would let anyone holding a presigned URL, or replaying a
// captured request, alter it. For presigned requests x-amz-content-sha256 is
// exempt (S3 allows it unsigned there; the payload is not signed anyway).
func checkUnsignedAmzHeaders(r *http.Request, p *authParams) *Error {
	for name := range r.Header {
		lower := strings.ToLower(name)
		if !strings.HasPrefix(lower, "x-amz-") {
			continue
		}
		if p.presigned && lower == "x-amz-content-sha256" {
			continue
		}
		if !slices.Contains(p.signedHeaders, lower) {
			return newErr(CodeAccessDenied, http.StatusForbidden,
				"There were headers present in the request which were not signed")
		}
	}
	return nil
}

func queryHas(rawQuery, key string) bool {
	for rawQuery != "" {
		var part string
		part, rawQuery, _ = strings.Cut(rawQuery, "&")
		k, _, _ := strings.Cut(part, "=")
		if dk, err := url.QueryUnescape(k); err == nil && dk == key {
			return true
		}
	}
	return false
}

func parseHeaderAuth(r *http.Request, now time.Time) (*authParams, *Error) {
	authz := r.Header.Get("Authorization")
	if !strings.HasPrefix(authz, Algorithm+" ") {
		if strings.HasPrefix(authz, "AWS ") {
			return nil, newErr(CodeInvalidRequest, http.StatusBadRequest,
				"The authorization mechanism you have provided is not supported. Please use AWS4-HMAC-SHA256.")
		}
		return nil, errHeaderMalformed("the authorization header requires the AWS4-HMAC-SHA256 algorithm.")
	}
	fields := map[string]string{}
	for _, part := range strings.Split(authz[len(Algorithm)+1:], ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		k, v, ok := strings.Cut(part, "=")
		if !ok {
			return nil, errHeaderMalformed("the authorization component %q is malformed.", part)
		}
		k = strings.TrimSpace(k)
		if _, dup := fields[k]; dup {
			return nil, errHeaderMalformed("the authorization component %q is repeated.", k)
		}
		fields[k] = strings.TrimSpace(v)
	}
	for _, k := range []string{"Credential", "SignedHeaders", "Signature"} {
		if fields[k] == "" {
			return nil, errHeaderMalformed("the authorization header requires a %s component.", k)
		}
	}
	cred, msg := parseCredential(fields["Credential"])
	if msg != "" {
		return nil, errHeaderMalformed("%s", msg)
	}

	var t time.Time
	if v := r.Header.Get("X-Amz-Date"); v != "" {
		var err error
		t, err = time.Parse(amzDateFormat, v)
		if err != nil {
			return nil, newErr(CodeAccessDenied, http.StatusForbidden, "AWS authentication requires a valid Date or x-amz-date header")
		}
	} else if v := r.Header.Get("Date"); v != "" {
		var err error
		t, err = http.ParseTime(v)
		if err != nil {
			return nil, newErr(CodeAccessDenied, http.StatusForbidden, "AWS authentication requires a valid Date or x-amz-date header")
		}
	} else {
		return nil, newErr(CodeAccessDenied, http.StatusForbidden, "AWS authentication requires a valid Date or x-amz-date header")
	}
	t = t.UTC()
	if d := now.Sub(t); d > MaxClockSkew || d < -MaxClockSkew {
		return nil, newErr(CodeRequestTimeTooSkewed, http.StatusForbidden,
			"The difference between the request time and the current time is too large.")
	}
	if cred.date != t.Format(scopeDateFormat) {
		return nil, errHeaderMalformed("Invalid credential date %q. This date is not the same as X-Amz-Date: %q.",
			cred.date, t.Format(scopeDateFormat))
	}

	signed, e := parseSignedHeaders(fields["SignedHeaders"])
	if e != "" {
		return nil, errHeaderMalformed("%s", e)
	}

	ph := r.Header.Get("X-Amz-Content-Sha256")
	if ph == "" {
		return nil, newErr(CodeInvalidRequest, http.StatusBadRequest,
			"Missing required header for this request: x-amz-content-sha256")
	}
	if !validPayloadHash(ph) {
		return nil, newErr(CodeInvalidArgument, http.StatusBadRequest,
			"x-amz-content-sha256 must be UNSIGNED-PAYLOAD, a STREAMING-* value, or a valid sha256 value.")
	}
	if !isHex(fields["Signature"], 64) {
		return nil, errHeaderMalformed("the Signature component is not a valid signature.")
	}
	return &authParams{
		cred: cred, signedHeaders: signed, signedStr: fields["SignedHeaders"],
		signature: fields["Signature"], t: t, payloadHash: ph,
	}, nil
}

func parsePresigned(r *http.Request, now time.Time) (*authParams, *Error) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return nil, errQueryMalformed("Error parsing the query string.")
	}
	get := func(k string) string { return q.Get(k) }
	if get("X-Amz-Algorithm") != Algorithm {
		return nil, errQueryMalformed("X-Amz-Algorithm only supports \"AWS4-HMAC-SHA256\"")
	}
	for _, k := range []string{"X-Amz-Credential", "X-Amz-Date", "X-Amz-Expires", "X-Amz-SignedHeaders", "X-Amz-Signature"} {
		if get(k) == "" {
			return nil, errQueryMalformed("Query-string authentication version 4 requires the X-Amz-Algorithm, X-Amz-Credential, X-Amz-Signature, X-Amz-Date, X-Amz-SignedHeaders, and X-Amz-Expires parameters.")
		}
	}
	cred, msg := parseCredential(get("X-Amz-Credential"))
	if msg != "" {
		return nil, errQueryMalformed("Error parsing the X-Amz-Credential parameter; %s", msg)
	}
	t, err := time.Parse(amzDateFormat, get("X-Amz-Date"))
	if err != nil {
		return nil, errQueryMalformed("X-Amz-Date must be in the ISO8601 Long Format \"yyyyMMdd'T'HHmmss'Z'\"")
	}
	t = t.UTC()
	exp, err := strconv.ParseInt(get("X-Amz-Expires"), 10, 64)
	if err != nil {
		return nil, errQueryMalformed("X-Amz-Expires should be a number")
	}
	if exp < 1 {
		return nil, errQueryMalformed("X-Amz-Expires must be non-negative")
	}
	if exp > MaxPresignExpires {
		return nil, errQueryMalformed("X-Amz-Expires must be less than a week (in seconds) that is 604800")
	}
	if cred.date != t.Format(scopeDateFormat) {
		return nil, errQueryMalformed("Error parsing the X-Amz-Credential parameter; Invalid credential date %q. This date is not the same as X-Amz-Date: %q.",
			cred.date, t.Format(scopeDateFormat))
	}
	if now.Before(t.Add(-MaxClockSkew)) {
		return nil, newErr(CodeAccessDenied, http.StatusForbidden, "Request is not valid yet")
	}
	expires := time.Duration(exp) * time.Second
	if now.After(t.Add(expires)) {
		return nil, newErr(CodeAccessDenied, http.StatusForbidden, "Request has expired")
	}
	signed, e := parseSignedHeaders(get("X-Amz-SignedHeaders"))
	if e != "" {
		return nil, errQueryMalformed("%s", e)
	}
	if !isHex(get("X-Amz-Signature"), 64) {
		return nil, errQueryMalformed("X-Amz-Signature is not a valid signature")
	}
	ph := UnsignedPayload
	if v := get("X-Amz-Content-Sha256"); v != "" {
		if !validPayloadHash(v) {
			return nil, newErr(CodeInvalidArgument, http.StatusBadRequest,
				"X-Amz-Content-Sha256 must be UNSIGNED-PAYLOAD, a STREAMING-* value, or a valid sha256 value.")
		}
		ph = v
	}
	return &authParams{
		cred: cred, signedHeaders: signed, signedStr: get("X-Amz-SignedHeaders"),
		signature: get("X-Amz-Signature"), t: t, payloadHash: ph, presigned: true, expires: expires,
	}, nil
}

func parseSignedHeaders(s string) ([]string, string) {
	parts := strings.Split(s, ";")
	hasHost := false
	for _, h := range parts {
		if h == "" || h != strings.ToLower(h) || strings.ContainsAny(h, " \t:") {
			return nil, fmt.Sprintf("invalid SignedHeaders %q.", s)
		}
		if h == "host" {
			hasHost = true
		}
	}
	if !hasHost {
		return nil, "the host header must be signed."
	}
	return parts, ""
}

func validPayloadHash(v string) bool {
	switch v {
	case UnsignedPayload, StreamingPayload, StreamingPayloadTrailer, StreamingUnsignedPayloadTrailer:
		return true
	}
	return isHex(v, 64)
}

func isHex(s string, n int) bool {
	if len(s) != n {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F') {
			return false
		}
	}
	return true
}

func hmacSHA256(key, data []byte) []byte {
	m := hmac.New(sha256.New, key)
	m.Write(data)
	return m.Sum(nil)
}

func sha256Hex(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

func deriveSigningKey(secret, date, region, service string) []byte {
	k := hmacSHA256([]byte("AWS4"+secret), []byte(date))
	k = hmacSHA256(k, []byte(region))
	k = hmacSHA256(k, []byte(service))
	return hmacSHA256(k, []byte("aws4_request"))
}

func stringToSign(amzDate, scope, canonicalRequest string) string {
	return Algorithm + "\n" + amzDate + "\n" + scope + "\n" + sha256Hex([]byte(canonicalRequest))
}

// uriEncode encodes every byte except the unreserved characters A-Z a-z 0-9 - . _ ~
// (and '/' when keepSlash) as %XX with upper-case hex, as SigV4 requires.
func uriEncode(s string, keepSlash bool) string {
	const hexDigits = "0123456789ABCDEF"
	var b strings.Builder
	b.Grow(len(s) + 16)
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' ||
			c == '-' || c == '.' || c == '_' || c == '~' || (keepSlash && c == '/') {
			b.WriteByte(c)
			continue
		}
		b.WriteByte('%')
		b.WriteByte(hexDigits[c>>4])
		b.WriteByte(hexDigits[c&15])
	}
	return b.String()
}

// candidateURIs returns the canonical URI(s) to try. The primary one is the
// strict SigV4 encoding of the decoded path (what every AWS SDK produces for
// S3, which signs without double-encoding or normalization). As a fallback for
// clients that leave some reserved characters unescaped, the path exactly as
// it appeared on the wire is tried too; both decode to the same object key.
func candidateURIs(r *http.Request) []string {
	p := r.URL.Path
	if p == "" {
		p = "/"
	}
	primary := uriEncode(p, true)
	out := []string{primary}
	raw := ""
	if ru := r.RequestURI; ru != "" {
		ru, _, _ = strings.Cut(ru, "?")
		if strings.HasPrefix(ru, "/") {
			raw = ru
		} else if u, err := url.Parse(ru); err == nil {
			raw = u.EscapedPath()
		}
	} else {
		raw = r.URL.EscapedPath()
	}
	if raw != "" && raw != primary {
		out = append(out, raw)
	}
	return out
}

// canonicalQuery builds the canonical query string: every parameter decoded
// then strictly URI-encoded, sorted by key then value, "key=" for empty values.
// X-Amz-Signature is omitted for presigned requests.
func canonicalQuery(rawQuery string, presigned bool) string {
	type kv struct{ k, v string }
	var pairs []kv
	for rawQuery != "" {
		var part string
		part, rawQuery, _ = strings.Cut(rawQuery, "&")
		if part == "" {
			continue
		}
		k, v, _ := strings.Cut(part, "=")
		dk, err := url.QueryUnescape(k)
		if err != nil {
			dk = k
		}
		dv, err := url.QueryUnescape(v)
		if err != nil {
			dv = v
		}
		if presigned && dk == "X-Amz-Signature" {
			continue
		}
		pairs = append(pairs, kv{uriEncode(dk, false), uriEncode(dv, false)})
	}
	sort.Slice(pairs, func(i, j int) bool {
		if pairs[i].k != pairs[j].k {
			return pairs[i].k < pairs[j].k
		}
		return pairs[i].v < pairs[j].v
	})
	var b strings.Builder
	for i, p := range pairs {
		if i > 0 {
			b.WriteByte('&')
		}
		b.WriteString(p.k)
		b.WriteByte('=')
		b.WriteString(p.v)
	}
	return b.String()
}

// buildCanonicalHeaders returns "name:value\n" for every signed header, in
// the order of SignedHeaders.
func buildCanonicalHeaders(r *http.Request, signed []string) string {
	var b strings.Builder
	for _, name := range signed {
		var vals []string
		switch name {
		case "host":
			vals = []string{r.Host}
			if r.Host == "" {
				vals = []string{r.URL.Host}
			}
		default:
			vals = r.Header.Values(name)
			if len(vals) == 0 {
				switch name {
				case "content-length":
					if r.ContentLength > 0 || (r.ContentLength == 0 && r.Body != nil && r.Body != http.NoBody) {
						vals = []string{strconv.FormatInt(r.ContentLength, 10)}
					}
				case "transfer-encoding":
					vals = r.TransferEncoding
				}
			}
		}
		b.WriteString(name)
		b.WriteByte(':')
		for i, v := range vals {
			if i > 0 {
				b.WriteByte(',')
			}
			b.WriteString(trimAll(v))
		}
		b.WriteByte('\n')
	}
	return b.String()
}

// trimAll trims surrounding whitespace and collapses runs of spaces/tabs into one space.
func trimAll(s string) string {
	s = strings.TrimSpace(s)
	if !strings.Contains(s, "  ") && !strings.ContainsAny(s, "\t\r\n") {
		return s
	}
	var b strings.Builder
	space := false
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c == ' ' || c == '\t' || c == '\r' || c == '\n' {
			if !space {
				b.WriteByte(' ')
			}
			space = true
			continue
		}
		space = false
		b.WriteByte(c)
	}
	return b.String()
}
