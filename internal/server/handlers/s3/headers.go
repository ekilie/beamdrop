package s3

import (
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/ekilie/beamdrop/pkg/sigv4"
	"github.com/ekilie/beamdrop/pkg/storage"
)

// maxUserMetadataSize is S3's limit for user-defined metadata (names + values).
const maxUserMetadataSize = 2048

// checksumHeader returns the response header name for a checksum algorithm.
func checksumHeader(algo string) string { return "X-Amz-Checksum-" + strings.ToUpper(algo) }

// metaFromRequest builds object metadata from PutObject / CreateMultipartUpload
// / CopyObject (REPLACE) headers.
func metaFromRequest(r *http.Request) (storage.ObjectMeta, error) {
	h := r.Header
	m := storage.ObjectMeta{
		ContentType:        h.Get("Content-Type"),
		ContentEncoding:    sigv4.StripAWSChunked(h.Get("Content-Encoding")),
		ContentDisposition: h.Get("Content-Disposition"),
		ContentLanguage:    h.Get("Content-Language"),
		CacheControl:       h.Get("Cache-Control"),
		Expires:            h.Get("Expires"),
	}
	size := 0
	for name, vals := range h {
		lower := strings.ToLower(name)
		if !strings.HasPrefix(lower, "x-amz-meta-") {
			continue
		}
		k := strings.TrimPrefix(lower, "x-amz-meta-")
		if k == "" {
			continue
		}
		v := strings.Join(vals, ",")
		if m.UserMeta == nil {
			m.UserMeta = map[string]string{}
		}
		m.UserMeta[k] = v
		size += len(k) + len(v)
	}
	if size > maxUserMetadataSize {
		return m, errMetadataTooLarge
	}
	if err := checkStorageClass(r); err != nil {
		return m, err
	}
	if err := checkUnsupportedObjectHeaders(r); err != nil {
		return m, err
	}
	m.StorageClass = storage.DefaultStorageClass
	return m, nil
}

func checkStorageClass(r *http.Request) error {
	sc := r.Header.Get("X-Amz-Storage-Class")
	if sc != "" && sc != storage.DefaultStorageClass {
		return errInvalidStorageClass
	}
	return nil
}

// checkCannedACL accepts only the private canned ACL and rejects explicit grants.
func checkCannedACL(r *http.Request) error {
	if acl := r.Header.Get("X-Amz-Acl"); acl != "" && acl != "private" {
		return errNotImplemented.withMessage("Only the 'private' canned ACL is supported.")
	}
	for name := range r.Header {
		if strings.HasPrefix(strings.ToLower(name), "x-amz-grant-") {
			return errNotImplemented.withMessage("ACL grants are not supported.")
		}
	}
	return nil
}

// checkUnsupportedObjectHeaders rejects write options whose semantics cannot be honoured.
func checkUnsupportedObjectHeaders(r *http.Request) error {
	if err := checkCannedACL(r); err != nil {
		return err
	}
	h := r.Header
	switch {
	case h.Get("X-Amz-Server-Side-Encryption") != "",
		h.Get("X-Amz-Server-Side-Encryption-Customer-Algorithm") != "":
		return errNotImplemented.withMessage("Server-side encryption is not supported.")
	case h.Get("X-Amz-Object-Lock-Mode") != "",
		h.Get("X-Amz-Object-Lock-Retain-Until-Date") != "",
		h.Get("X-Amz-Object-Lock-Legal-Hold") != "":
		return errNotImplemented.withMessage("Object lock is not supported.")
	case h.Get("X-Amz-Tagging") != "":
		return errNotImplemented.withMessage("Object tagging is not supported.")
	}
	return nil
}

// setObjectHeaders writes the standard object response headers (not Content-Length).
func setObjectHeaders(w http.ResponseWriter, r *http.Request, obj *storage.S3Object) {
	h := w.Header()
	m := obj.Meta
	ct := m.ContentType
	if ct == "" {
		ct = storage.DefaultS3ContentType
	}
	h.Set("Content-Type", ct)
	h.Set("ETag", quoteETag(obj.ETag))
	h.Set("Last-Modified", obj.LastModified.UTC().Format(http.TimeFormat))
	h.Set("Accept-Ranges", "bytes")
	setIf := func(name, v string) {
		if v != "" {
			h.Set(name, v)
		}
	}
	setIf("Content-Encoding", m.ContentEncoding)
	setIf("Content-Disposition", m.ContentDisposition)
	setIf("Content-Language", m.ContentLanguage)
	setIf("Cache-Control", m.CacheControl)
	setIf("Expires", m.Expires)
	if m.StorageClass != "" && m.StorageClass != storage.DefaultStorageClass {
		h.Set("X-Amz-Storage-Class", m.StorageClass)
	}
	keys := make([]string, 0, len(m.UserMeta))
	for k := range m.UserMeta {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		// Assigned directly, not via Set: Set would canonicalise the name to
		// X-Amz-Meta-Foo, and boto3 and the AWS CLI take the metadata key's
		// case from the raw header. S3 sends these lower-case.
		h["x-amz-meta-"+k] = []string{m.UserMeta[k]}
	}
	if strings.EqualFold(r.Header.Get("X-Amz-Checksum-Mode"), "ENABLED") {
		setChecksumHeaders(h, m.Checksums, m.ChecksumType)
	}
	// response-* overrides (GetObject only, but harmless on HEAD).
	q := r.URL.Query()
	for param, header := range map[string]string{
		"response-content-type":        "Content-Type",
		"response-content-language":    "Content-Language",
		"response-expires":             "Expires",
		"response-cache-control":       "Cache-Control",
		"response-content-disposition": "Content-Disposition",
		"response-content-encoding":    "Content-Encoding",
	} {
		if v := q.Get(param); v != "" {
			h.Set(header, v)
		}
	}
}

func setChecksumHeaders(h http.Header, sums map[string]string, typ string) {
	if len(sums) == 0 {
		return
	}
	for algo, v := range sums {
		if v != "" {
			h.Set(checksumHeader(algo), v)
		}
	}
	if typ != "" {
		h.Set("X-Amz-Checksum-Type", typ)
	}
}

func quoteETag(etag string) string {
	if strings.HasPrefix(etag, `"`) {
		return etag
	}
	return `"` + etag + `"`
}

// etagMatches reports whether an If-Match / If-None-Match list matches etag.
func etagMatches(list, etag string) bool {
	etag = strings.Trim(etag, `"`)
	for _, v := range strings.Split(list, ",") {
		v = strings.TrimSpace(v)
		v = strings.TrimPrefix(v, "W/")
		if v == "*" || strings.Trim(v, `"`) == etag {
			return true
		}
	}
	return false
}

func parseHTTPTime(v string) (time.Time, bool) {
	if v == "" {
		return time.Time{}, false
	}
	t, err := http.ParseTime(v)
	return t, err == nil
}

// conditionResult is the outcome of evaluating conditional request headers.
type conditionResult int

const (
	condProceed conditionResult = iota
	condNotModified
	condPreconditionFailed
)

// evalConditions applies S3's precedence for If-Match, If-Unmodified-Since,
// If-None-Match and If-Modified-Since (prefix "" for GET/HEAD headers, or
// "X-Amz-Copy-Source-" for copy-source conditions).
func evalConditions(h http.Header, prefix string, obj *storage.S3Object) conditionResult {
	lm := obj.LastModified.UTC().Truncate(time.Second)
	ifMatch := h.Get(prefix + "If-Match")
	if ifMatch != "" {
		if !etagMatches(ifMatch, obj.ETag) {
			return condPreconditionFailed
		}
	} else if t, ok := parseHTTPTime(h.Get(prefix + "If-Unmodified-Since")); ok && lm.After(t) {
		return condPreconditionFailed
	}
	ifNoneMatch := h.Get(prefix + "If-None-Match")
	if ifNoneMatch != "" {
		if etagMatches(ifNoneMatch, obj.ETag) {
			return condNotModified
		}
	} else if t, ok := parseHTTPTime(h.Get(prefix + "If-Modified-Since")); ok && !lm.After(t) {
		return condNotModified
	}
	return condProceed
}

// byteRange is an inclusive range.
type byteRange struct{ start, end int64 }

// parseRange parses a single-range "bytes=" header for an object of size.
// ok=false means "ignore the header and serve the whole object" (absent,
// malformed or multi-range, as S3 does); err is InvalidRange.
func parseRange(v string, size int64) (br byteRange, ok bool, err error) {
	if v == "" {
		return br, false, nil
	}
	spec, found := strings.CutPrefix(strings.TrimSpace(v), "bytes=")
	if !found || strings.Contains(spec, ",") {
		return br, false, nil
	}
	first, last, found := strings.Cut(strings.TrimSpace(spec), "-")
	if !found {
		return br, false, nil
	}
	first, last = strings.TrimSpace(first), strings.TrimSpace(last)
	unsatisfiable := func() (byteRange, bool, error) {
		e := *errInvalidRange
		e.contentRange = "bytes */" + strconv.FormatInt(size, 10)
		e.extra = []xmlField{{XMLName: xmlName("RangeRequested"), Value: v}, {XMLName: xmlName("ActualObjectSize"), Value: strconv.FormatInt(size, 10)}}
		return byteRange{}, false, &e
	}
	if first == "" {
		n, perr := strconv.ParseInt(last, 10, 64)
		if perr != nil || n < 0 {
			return br, false, nil
		}
		if n == 0 || size == 0 {
			return unsatisfiable()
		}
		if n > size {
			n = size
		}
		return byteRange{size - n, size - 1}, true, nil
	}
	s, perr := strconv.ParseInt(first, 10, 64)
	if perr != nil || s < 0 {
		return br, false, nil
	}
	e := size - 1
	if last != "" {
		e, perr = strconv.ParseInt(last, 10, 64)
		if perr != nil || e < s {
			return br, false, nil
		}
		if e > size-1 {
			e = size - 1
		}
	}
	if s >= size {
		return unsatisfiable()
	}
	return byteRange{s, e}, true, nil
}
