// Package s3 implements the AWS S3 wire-compatible gateway (issue #147).
//
// Requests carrying AWS Signature V4 authentication (an Authorization header
// starting with "AWS4-HMAC-SHA256 " or a presigned X-Amz-Algorithm query) are
// routed here by Server.ServeHTTP. Addressing is path-style only:
//
//	GET    /                       ListBuckets
//	PUT    /{bucket}               CreateBucket
//	GET    /{bucket}?list-type=2   ListObjectsV2
//	PUT    /{bucket}/{key}         PutObject
//	...
//
// Credentials are beamdrop API keys (access key id + secret from the Keys
// page); permissions and bucket scope follow the /api/v1 rules. Storage
// semantics live in pkg/storage.S3Store, signature and payload verification
// in pkg/sigv4.
//
// Not implemented (answered with NotImplemented or the S3 "NoSuch..."
// configuration errors): versioning, object tagging, bucket policies / CORS /
// lifecycle / encryption / website / replication / object lock
// configuration, non-private ACLs, server-side encryption, POST policy
// uploads, ListObjectVersions, virtual-host addressing, SelectObjectContent.
package s3

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/ekilie/beamdrop/config"
	"github.com/ekilie/beamdrop/pkg/reqctx"
	"github.com/ekilie/beamdrop/pkg/storage"
)

// Region is the region reported for every bucket.
const Region = "us-east-1"

// maxPartSize is S3's limit for a single part (and for PutObject).
const maxPartSize int64 = 5 << 30

// maxXMLBodySize bounds XML request bodies (DeleteObjects, Complete, ACL...).
const maxXMLBodySize = 4 << 20

// Config configures a Gateway.
type Config struct {
	SharedDir string
	// Store is the S3 storage layer; it should share the server's ObjectManager.
	Store *storage.S3Store
	// AuthEnabled verifies signatures and applies API-key permissions. When
	// false, any SigV4-shaped request is accepted without verification.
	AuthEnabled bool
	// MaxUploadSize limits object bodies (PutObject, each part, and the total
	// of a multipart upload). <= 0 uses config.MaxUploadSize.
	MaxUploadSize int64
	// MaxStorage rejects writes once the shared directory uses this many bytes (0 = unlimited).
	MaxStorage int64
	// Now returns the current time (tests); nil = time.Now.
	Now func() time.Time
	// LimitAuthFailure, if set, is charged for every request that fails
	// authentication (it returns false and a retry delay once the client is
	// over its limit; the request then gets 503 SlowDown). Authenticated
	// requests are never charged, so busy clients are not throttled while
	// credential guessing still is. Typically middleware.RateLimiter.Allow.
	LimitAuthFailure func(r *http.Request) (allowed bool, retryAfter time.Duration)
}

// Gateway is the S3 HTTP handler.
type Gateway struct {
	sharedDir   string
	store       *storage.S3Store
	authEnabled bool
	maxUpload   int64
	maxStorage  int64
	now         func() time.Time
	limitAuth   func(r *http.Request) (bool, time.Duration)
}

// New creates a Gateway.
func New(cfg Config) *Gateway {
	g := &Gateway{
		sharedDir:   cfg.SharedDir,
		store:       cfg.Store,
		authEnabled: cfg.AuthEnabled,
		maxUpload:   cfg.MaxUploadSize,
		maxStorage:  cfg.MaxStorage,
		now:         cfg.Now,
		limitAuth:   cfg.LimitAuthFailure,
	}
	if g.store == nil {
		g.store = storage.NewS3Store(cfg.SharedDir, nil)
	}
	if g.maxUpload <= 0 {
		g.maxUpload = config.MaxUploadSize
	}
	if g.now == nil {
		g.now = time.Now
	}
	return g
}

// defaultOwner is the single owner reported for all buckets and objects.
var defaultOwner = func() owner {
	sum := sha256.Sum256([]byte("beamdrop"))
	return owner{ID: hex.EncodeToString(sum[:]), DisplayName: "beamdrop"}
}()

// request carries the parsed request through the handlers.
type request struct {
	*http.Request
	bucket string
	key    string
	q      url.Values
	p      *principal
}

func (rq *request) has(name string) bool { return rq.q.Has(name) }

// handledParams are query parameters that are not subresources.
var handledParams = map[string]bool{
	// listing
	"prefix": true, "delimiter": true, "marker": true, "max-keys": true, "encoding-type": true,
	"list-type": true, "continuation-token": true, "start-after": true, "fetch-owner": true,
	"max-buckets": true, "bucket-region": true,
	// multipart
	"uploads": true, "uploadId": true, "partNumber": true, "part-number-marker": true, "max-parts": true,
	"key-marker": true, "upload-id-marker": true, "max-uploads": true,
	// objects
	"versionId":             true,
	"response-content-type": true, "response-content-language": true, "response-expires": true,
	"response-cache-control": true, "response-content-disposition": true, "response-content-encoding": true,
	// subresources with handlers
	"location": true, "versioning": true, "acl": true, "delete": true, "tagging": true,
	"cors": true, "policy": true, "lifecycle": true, "encryption": true, "website": true,
	"replication": true, "object-lock": true, "notification": true, "logging": true,
	"accelerate": true, "requestPayment": true,
	// SDK operation hint
	"x-id": true,
}

// unsupportedParam returns the first query parameter naming an unsupported subresource.
func unsupportedParam(q url.Values) string {
	for k := range q {
		if handledParams[k] || strings.HasPrefix(strings.ToLower(k), "x-amz-") {
			continue
		}
		return k
	}
	return ""
}

// ServeHTTP handles one S3 request.
func (g *Gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	reqID := reqctx.GetRequestID(r.Context())
	if reqID == "" {
		r = r.WithContext(reqctx.WithRequestID(r.Context()))
		reqID = reqctx.GetRequestID(r.Context())
	}
	h := w.Header()
	h.Set("Server", "Beamdrop")
	h.Set("X-Amz-Request-Id", reqID)
	h.Set("X-Amz-Id-2", hostID())

	path := r.URL.Path
	if !strings.HasPrefix(path, "/") {
		writeError(w, r, errInvalidRequest.withMessage("Invalid request path."))
		return
	}
	bucket, key, _ := strings.Cut(path[1:], "/")
	if err := g.serve(w, r, bucket, key); err != nil {
		writeError(w, r, err)
	}
}

func hostID() string {
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	return base64.StdEncoding.EncodeToString(b)
}

func (g *Gateway) serve(w http.ResponseWriter, r *http.Request, bucket, key string) error {
	p, err := g.authenticate(r)
	if err != nil {
		if g.limitAuth != nil {
			if ok, retry := g.limitAuth(r); !ok {
				return slowDown(retry)
			}
		}
		return err
	}
	if err := p.authorize(r.Method, bucket); err != nil {
		return err
	}
	r = withPrincipal(r, p)
	rq := &request{Request: r, bucket: bucket, key: key, q: r.URL.Query(), p: p}
	if name := unsupportedParam(rq.q); name != "" {
		return errNotImplemented.withMessage("The '" + name + "' subresource or parameter is not implemented.")
	}
	if v, ok := rq.q["versionId"]; ok && (len(v) != 1 || v[0] != "null") {
		return errInvalidVersionID
	}

	switch {
	case bucket == "":
		if r.Method == http.MethodGet {
			return g.listBuckets(w, rq)
		}
		return errMethodNotAllowed
	case key == "":
		return g.serveBucket(w, rq)
	default:
		return g.serveObject(w, rq)
	}
}

// bucketConfigErrors maps unsupported bucket configuration subresources to
// the error S3 returns when the configuration is absent.
var bucketConfigErrors = map[string]*apiError{
	"cors":        newError("NoSuchCORSConfiguration", http.StatusNotFound, "The CORS configuration does not exist"),
	"policy":      newError("NoSuchBucketPolicy", http.StatusNotFound, "The bucket policy does not exist"),
	"lifecycle":   newError("NoSuchLifecycleConfiguration", http.StatusNotFound, "The lifecycle configuration does not exist"),
	"tagging":     newError("NoSuchTagSet", http.StatusNotFound, "The TagSet does not exist"),
	"encryption":  newError("ServerSideEncryptionConfigurationNotFoundError", http.StatusNotFound, "The server side encryption configuration was not found"),
	"website":     newError("NoSuchWebsiteConfiguration", http.StatusNotFound, "The specified bucket does not have a website configuration"),
	"replication": newError("ReplicationConfigurationNotFoundError", http.StatusNotFound, "The replication configuration was not found"),
	"object-lock": newError("ObjectLockConfigurationNotFoundError", http.StatusNotFound, "Object Lock configuration does not exist for this bucket"),
}

func (g *Gateway) serveBucket(w http.ResponseWriter, rq *request) error {
	switch rq.Method {
	case http.MethodGet:
		for name, e := range bucketConfigErrors {
			if rq.has(name) {
				if err := g.requireBucket(rq.bucket); err != nil {
					return err
				}
				return e
			}
		}
		switch {
		case rq.has("location"):
			return g.getBucketLocation(w, rq)
		case rq.has("versioning"):
			return g.getBucketVersioning(w, rq)
		case rq.has("acl"):
			return g.getACL(w, rq)
		case rq.has("notification"), rq.has("logging"), rq.has("accelerate"), rq.has("requestPayment"):
			return g.getEmptyBucketConfig(w, rq)
		case rq.has("uploads"):
			return g.listMultipartUploads(w, rq)
		case rq.q.Get("list-type") == "2":
			return g.listObjectsV2(w, rq)
		case rq.has("list-type"):
			return errInvalidArgument.withMessage("Invalid list type.")
		default:
			return g.listObjectsV1(w, rq)
		}
	case http.MethodHead:
		return g.headBucket(w, rq)
	case http.MethodPut:
		switch {
		case rq.has("acl"):
			return g.putACL(w, rq)
		case hasAny(rq, "versioning", "tagging", "cors", "policy", "lifecycle", "encryption", "website",
			"replication", "object-lock", "notification", "logging", "accelerate", "requestPayment"):
			return errNotImplemented
		default:
			return g.createBucket(w, rq)
		}
	case http.MethodDelete:
		switch {
		case hasAny(rq, "cors", "policy", "lifecycle", "tagging", "encryption", "website", "replication"):
			// Nothing is ever configured, so deleting it is a no-op.
			if err := g.requireBucket(rq.bucket); err != nil {
				return err
			}
			w.WriteHeader(http.StatusNoContent)
			return nil
		case hasAny(rq, "acl", "versioning", "location", "uploads", "delete", "object-lock",
			"notification", "logging", "accelerate", "requestPayment"):
			return errMethodNotAllowed
		default:
			return g.deleteBucket(w, rq)
		}
	case http.MethodPost:
		if rq.has("delete") {
			return g.deleteObjects(w, rq)
		}
		return errNotImplemented.withMessage("POST object uploads are not implemented.")
	}
	return errMethodNotAllowed
}

func (g *Gateway) serveObject(w http.ResponseWriter, rq *request) error {
	switch rq.Method {
	case http.MethodGet:
		switch {
		case rq.has("acl"):
			return g.getACL(w, rq)
		case rq.has("tagging"):
			return g.getObjectTagging(w, rq)
		case rq.has("uploadId"):
			return g.listParts(w, rq)
		case hasAny(rq, "uploads", "delete", "location", "versioning", "cors", "policy", "lifecycle",
			"encryption", "website", "replication", "object-lock", "notification", "logging",
			"accelerate", "requestPayment"):
			return errInvalidRequest.withMessage("This subresource is not valid for objects.")
		}
		return g.getObject(w, rq, false)
	case http.MethodHead:
		return g.getObject(w, rq, true)
	case http.MethodPut:
		switch {
		case rq.has("uploadId") || rq.has("partNumber"):
			if rq.Header.Get("X-Amz-Copy-Source") != "" {
				return g.uploadPartCopy(w, rq)
			}
			return g.uploadPart(w, rq)
		case rq.has("acl"):
			return g.putACL(w, rq)
		case rq.has("tagging"):
			return errNotImplemented.withMessage("Object tagging is not supported.")
		case rq.Header.Get("X-Amz-Copy-Source") != "":
			return g.copyObject(w, rq)
		}
		return g.putObject(w, rq)
	case http.MethodDelete:
		switch {
		case rq.has("uploadId"):
			return g.abortMultipartUpload(w, rq)
		case rq.has("tagging"):
			if _, err := g.store.Stat(rq.bucket, rq.key); err != nil {
				return err
			}
			w.WriteHeader(http.StatusNoContent)
			return nil
		}
		return g.deleteObject(w, rq)
	case http.MethodPost:
		switch {
		case rq.has("uploads"):
			return g.createMultipartUpload(w, rq)
		case rq.has("uploadId"):
			return g.completeMultipartUpload(w, rq)
		}
		return errNotImplemented
	}
	return errMethodNotAllowed
}

func hasAny(rq *request, names ...string) bool {
	for _, n := range names {
		if rq.has(n) {
			return true
		}
	}
	return false
}

func (g *Gateway) requireBucket(bucket string) error {
	if err := storage.ValidateBucketName(bucket); err != nil {
		return errNoSuchBucket
	}
	if !g.store.Buckets().BucketExists(bucket) {
		return errNoSuchBucket
	}
	return nil
}

// checkQuota rejects writes once the configured storage limit is reached.
func (g *Gateway) checkQuota() error { return g.checkQuotaFor(0) }

// checkQuotaFor is checkQuota for a write of n more bytes (n <= 0: unknown):
// it also rejects the write when it would take usage past the limit. Usage
// includes multipart part data (storage.GetDirStorageUsage).
func (g *Gateway) checkQuotaFor(n int64) error {
	if g.maxStorage <= 0 {
		return nil
	}
	usage, err := storage.GetDirStorageUsage(g.sharedDir)
	if err != nil {
		return err
	}
	if usage.UsedBytes >= uint64(g.maxStorage) || (n > 0 && usage.UsedBytes+uint64(n) > uint64(g.maxStorage)) {
		return errStorageFull
	}
	return nil
}

// limitedBody wraps the decoded payload, failing with EntityTooLarge past
// limit bytes. It keeps the sigv4 reader's Checksums method visible to the
// storage layer (storage.ChecksumReporter).
type limitedBody struct {
	r      io.Reader
	sums   func() map[string]string
	remain int64
	length int64 // decoded length announced by the request, -1 if unknown
}

func (b *limitedBody) Read(p []byte) (int, error) {
	if b.remain < 0 {
		return 0, errEntityTooLarge
	}
	if int64(len(p)) > b.remain+1 {
		p = p[:b.remain+1]
	}
	n, err := b.r.Read(p)
	b.remain -= int64(n)
	if b.remain < 0 {
		return 0, errEntityTooLarge
	}
	return n, err
}

func (b *limitedBody) Checksums() map[string]string { return b.sums() }

// body returns the verified, decoded request payload limited to limit bytes.
// The caller must Close it.
func (g *Gateway) body(rq *request, limit int64) (*limitedBody, func(), error) {
	br, err := sigv4Body(rq)
	if err != nil {
		return nil, nil, err
	}
	if n := br.DecodedLength(); n > limit {
		br.Close()
		return nil, nil, errEntityTooLarge
	}
	return &limitedBody{r: br, sums: br.Checksums, remain: limit, length: br.DecodedLength()}, func() { br.Close() }, nil
}

// readXMLBody reads a small XML request body (verified like any payload).
func (g *Gateway) readXMLBody(rq *request) ([]byte, error) {
	b, closeFn, err := g.body(rq, maxXMLBodySize)
	if err != nil {
		if err == errEntityTooLarge {
			return nil, errMalformedXML.withMessage("The XML you provided was larger than the maximum allowed size.")
		}
		return nil, err
	}
	defer closeFn()
	data, err := io.ReadAll(b)
	if err != nil {
		if err == errEntityTooLarge {
			return nil, errMalformedXML.withMessage("The XML you provided was larger than the maximum allowed size.")
		}
		return nil, err
	}
	return data, nil
}

// slowDown is the S3 SlowDown error (503, which SDKs retry with backoff)
// with a Retry-After header.
func slowDown(retryAfter time.Duration) error {
	e := *errSlowDown
	e.retryAfter = retryAfter
	return &e
}

// MetricsPath is the Prometheus path label for S3 requests (bounded cardinality).
func MetricsPath(r *http.Request) string {
	bucket, key, _ := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
	switch {
	case bucket == "":
		return "/s3"
	case key == "":
		return "/s3/{bucket}"
	default:
		return "/s3/{bucket}/{key}"
	}
}
