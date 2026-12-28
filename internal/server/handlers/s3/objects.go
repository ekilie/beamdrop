package s3

import (
	"encoding/xml"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/ekilie/beamdrop/pkg/reqctx"
	"github.com/ekilie/beamdrop/pkg/storage"
	"github.com/ekilie/beamdrop/pkg/webhooks"
)

// maxDeleteObjects is the S3 limit of keys per DeleteObjects request.
const maxDeleteObjects = 1000

func (g *Gateway) putLimit() int64 {
	return min(g.maxUpload, maxPartSize)
}

// checkWriteConditions implements If-None-Match: * and If-Match on writes.
// (Evaluated before the write; a concurrent writer can still race it.)
func (g *Gateway) checkWriteConditions(rq *request) error {
	inm := rq.Header.Get("If-None-Match")
	im := rq.Header.Get("If-Match")
	if inm == "" && im == "" {
		return nil
	}
	if inm != "" && strings.TrimSpace(inm) != "*" {
		return errNotImplemented.withMessage("If-None-Match on writes only supports '*'.")
	}
	obj, err := g.store.Stat(rq.bucket, rq.key)
	switch {
	case err == nil:
		if inm != "" {
			return errPreconditionFailed.with("Condition", "If-None-Match")
		}
		if !etagMatches(im, obj.ETag) {
			return errPreconditionFailed.with("Condition", "If-Match")
		}
		return nil
	case errors.Is(err, storage.ErrObjectNotFound):
		if im != "" {
			return errNoSuchKey
		}
		return nil
	default:
		return err
	}
}

func (g *Gateway) putObject(w http.ResponseWriter, rq *request) error {
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	if err := storage.ValidateS3Key(rq.key); err != nil {
		return err
	}
	meta, err := metaFromRequest(rq.Request)
	if err != nil {
		return err
	}
	if err := g.checkQuota(); err != nil {
		return err
	}
	if err := g.checkWriteConditions(rq); err != nil {
		return err
	}
	body, closeFn, err := g.body(rq, g.putLimit())
	if err != nil {
		return err
	}
	defer closeFn()
	obj, err := g.store.Put(rq.bucket, rq.key, body, meta)
	if err != nil {
		return err
	}
	webhooks.EmitObjectCreated(rq.bucket, rq.key, reqctx.GetAccessKeyID(rq.Context()), obj.Size, obj.ETag)
	h := w.Header()
	h.Set("ETag", quoteETag(obj.ETag))
	setChecksumHeaders(h, obj.Meta.Checksums, obj.Meta.ChecksumType)
	h.Set("Content-Length", "0")
	w.WriteHeader(http.StatusOK)
	return nil
}

func (g *Gateway) getObject(w http.ResponseWriter, rq *request, head bool) error {
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	f, obj, unlock, err := g.store.Open(rq.bucket, rq.key)
	if err != nil {
		if errors.Is(err, storage.ErrInvalidKey) || errors.Is(err, storage.ErrPathEscape) {
			return errNoSuchKey // such a key can never have been stored
		}
		return err
	}
	defer unlock()
	defer f.Close()

	// Object bodies are untrusted content served from the web UI's origin
	// (e.g. a stored text/html object opened from a presigned link): never
	// let the browser sniff them into something active, and sandbox them so
	// any script runs in an opaque origin. These replace the web UI's
	// security headers that middleware.SecurityHeaders set on the way in.
	h := w.Header()
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "sandbox")

	switch evalConditions(rq.Header, "", obj) {
	case condPreconditionFailed:
		return errPreconditionFailed
	case condNotModified:
		h.Set("ETag", quoteETag(obj.ETag))
		h.Set("Last-Modified", obj.LastModified.UTC().Format(http.TimeFormat))
		w.WriteHeader(http.StatusNotModified)
		return nil
	}

	start, length := int64(0), obj.Size
	status := http.StatusOK
	partial := false
	if pn := rq.q.Get("partNumber"); pn != "" {
		// Part boundaries are not kept after completion: the whole object is part 1.
		n, err := strconv.Atoi(pn)
		if err != nil || n < 1 || n > storage.MaxPartNumber {
			return errInvalidPartNumber
		}
		if n != 1 {
			return newError("InvalidPartNumber", http.StatusRequestedRangeNotSatisfiable, "The requested partnumber is not satisfiable")
		}
		if rq.Header.Get("Range") != "" {
			return errInvalidRequest.withMessage("Cannot specify both Range header and partNumber query parameter")
		}
		if obj.Size > 0 {
			status, partial = http.StatusPartialContent, true
		}
		w.Header().Set("X-Amz-Mp-Parts-Count", "1")
	} else {
		br, ok, err := parseRange(rq.Header.Get("Range"), obj.Size)
		if err != nil {
			return err
		}
		if ok {
			start, length = br.start, br.end-br.start+1
			status, partial = http.StatusPartialContent, true
		}
	}

	setObjectHeaders(w, rq.Request, obj)
	if partial {
		h.Set("Content-Range", "bytes "+strconv.FormatInt(start, 10)+"-"+strconv.FormatInt(start+length-1, 10)+"/"+strconv.FormatInt(obj.Size, 10))
		// Full-object checksums do not describe a range.
		for k := range h {
			if strings.HasPrefix(k, "X-Amz-Checksum-") {
				h.Del(k)
			}
		}
	}
	h.Set("Content-Length", strconv.FormatInt(length, 10))
	w.WriteHeader(status)
	if head || length == 0 {
		return nil
	}
	if _, err := io.Copy(w, io.NewSectionReader(f, start, length)); err != nil {
		// Headers are sent; nothing can be reported to the client.
		slog.Debug("s3: GetObject copy aborted", "bucket", rq.bucket, "key", rq.key, "error", err)
	}
	return nil
}

func (g *Gateway) deleteObject(w http.ResponseWriter, rq *request) error {
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	if err := g.store.Delete(rq.bucket, rq.key); err != nil && !errors.Is(err, storage.ErrInvalidKey) {
		// Keys the server cannot store cannot exist, so deleting them succeeds.
		return err
	}
	webhooks.EmitObjectDeleted(rq.bucket, rq.key, reqctx.GetAccessKeyID(rq.Context()))
	w.WriteHeader(http.StatusNoContent)
	return nil
}

// parseCopySource parses x-amz-copy-source ("bucket/key" or "/bucket/key",
// URL-encoded, with an optional ?versionId=...).
func parseCopySource(rq *request) (bucket, key string, err error) {
	raw := rq.Header.Get("X-Amz-Copy-Source")
	if i := strings.IndexByte(raw, '?'); i >= 0 {
		vals, perr := url.ParseQuery(raw[i+1:])
		if perr != nil {
			return "", "", errInvalidArgument.withMessage("Invalid copy source.")
		}
		if v, ok := vals["versionId"]; ok && (len(v) != 1 || v[0] != "null") {
			return "", "", errInvalidVersionID
		}
		raw = raw[:i]
	}
	dec, perr := url.PathUnescape(raw)
	if perr != nil {
		return "", "", errInvalidArgument.withMessage("Invalid copy source encoding.")
	}
	dec = strings.TrimPrefix(dec, "/")
	bucket, key, ok := strings.Cut(dec, "/")
	if !ok || bucket == "" || key == "" {
		return "", "", errInvalidArgument.withMessage("Copy Source must mention the source bucket and key: sourcebucket/sourcekey")
	}
	if !rq.p.allowsBucket(bucket) || !rq.p.canRead {
		return "", "", errAccessDenied
	}
	return bucket, key, nil
}

// checkCopySource stats the copy source and evaluates the copy-source conditionals.
func (g *Gateway) checkCopySource(rq *request, bucket, key string) (*storage.S3Object, error) {
	if err := g.requireBucket(bucket); err != nil {
		return nil, err
	}
	src, err := g.store.Stat(bucket, key)
	if err != nil {
		return nil, err
	}
	if evalConditions(rq.Header, "X-Amz-Copy-Source-", src) != condProceed {
		return nil, errPreconditionFailed
	}
	return src, nil
}

func (g *Gateway) copyObject(w http.ResponseWriter, rq *request) error {
	srcBucket, srcKey, err := parseCopySource(rq)
	if err != nil {
		return err
	}
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	if err := storage.ValidateS3Key(rq.key); err != nil {
		return err
	}
	var replace *storage.ObjectMeta
	switch d := strings.ToUpper(rq.Header.Get("X-Amz-Metadata-Directive")); d {
	case "", "COPY":
		if err := checkStorageClass(rq.Request); err != nil {
			return err
		}
		if err := checkUnsupportedObjectHeaders(rq.Request); err != nil {
			return err
		}
	case "REPLACE":
		m, err := metaFromRequest(rq.Request)
		if err != nil {
			return err
		}
		replace = &m
	default:
		return errInvalidArgument.withMessage("Unknown metadata directive.")
	}
	if d := strings.ToUpper(rq.Header.Get("X-Amz-Tagging-Directive")); d == "REPLACE" {
		return errNotImplemented.withMessage("Object tagging is not supported.")
	}
	if algo := strings.ToLower(rq.Header.Get("X-Amz-Checksum-Algorithm")); algo != "" {
		if !validChecksumAlgo(algo) {
			return errBadChecksumAlgo
		}
		if replace == nil {
			// Copy the metadata but compute the requested checksum.
			src, err := g.store.Stat(srcBucket, srcKey)
			if err != nil {
				return err
			}
			m := src.Meta
			replace = &m
		}
		replace.Checksums = map[string]string{algo: ""}
	}
	if _, err := g.checkCopySource(rq, srcBucket, srcKey); err != nil {
		return err
	}
	if err := g.checkQuota(); err != nil {
		return err
	}
	if err := g.checkWriteConditions(rq); err != nil {
		return err
	}
	obj, err := g.store.Copy(srcBucket, srcKey, rq.bucket, rq.key, replace)
	if err != nil {
		return err
	}
	webhooks.EmitObjectCreated(rq.bucket, rq.key, reqctx.GetAccessKeyID(rq.Context()), obj.Size, obj.ETag)
	res := copyObjectResult{Xmlns: xmlNS, ETag: quoteETag(obj.ETag), LastModified: isoTime(obj.LastModified)}
	fillChecksums(obj.Meta.Checksums, &res.ChecksumCRC32, &res.ChecksumCRC32C, &res.ChecksumCRC64NVME, &res.ChecksumSHA1, &res.ChecksumSHA256)
	if len(obj.Meta.Checksums) > 0 {
		res.ChecksumType = obj.Meta.ChecksumType
	}
	writeXML(w, http.StatusOK, res)
	return nil
}

func validChecksumAlgo(algo string) bool {
	switch algo {
	case storage.ChecksumCRC32, storage.ChecksumCRC32C, storage.ChecksumSHA1, storage.ChecksumSHA256, storage.ChecksumCRC64NVME:
		return true
	}
	return false
}

// fillChecksums copies checksum values into XML fields.
func fillChecksums(sums map[string]string, crc32, crc32c, crc64nvme, sha1, sha256 *string) {
	*crc32 = sums[storage.ChecksumCRC32]
	*crc32c = sums[storage.ChecksumCRC32C]
	*crc64nvme = sums[storage.ChecksumCRC64NVME]
	*sha1 = sums[storage.ChecksumSHA1]
	*sha256 = sums[storage.ChecksumSHA256]
}

func (g *Gateway) deleteObjects(w http.ResponseWriter, rq *request) error {
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	data, err := g.readXMLBody(rq)
	if err != nil {
		return err
	}
	var req deleteRequest
	if err := xml.Unmarshal(data, &req); err != nil || len(req.Objects) == 0 || len(req.Objects) > maxDeleteObjects {
		return errMalformedXML
	}
	actor := reqctx.GetAccessKeyID(rq.Context())
	res := deleteResult{Xmlns: xmlNS}
	for _, o := range req.Objects {
		if o.VersionID != "" && o.VersionID != "null" {
			res.Errors = append(res.Errors, deleteErrorEntry{Key: o.Key, Code: "NoSuchVersion", Message: "The specified version does not exist."})
			continue
		}
		err := g.store.Delete(rq.bucket, o.Key)
		if err != nil && !errors.Is(err, storage.ErrInvalidKey) {
			ae, ok := toAPIError(err)
			if !ok {
				slog.Error("s3: DeleteObjects failed for key", "bucket", rq.bucket, "key", o.Key, "error", err)
				ae = errInternal
			}
			res.Errors = append(res.Errors, deleteErrorEntry{Key: o.Key, Code: ae.Code, Message: ae.Message})
			continue
		}
		webhooks.EmitObjectDeleted(rq.bucket, o.Key, actor)
		if !req.Quiet {
			res.Deleted = append(res.Deleted, deletedEntry{Key: o.Key})
		}
	}
	writeXML(w, http.StatusOK, res)
	return nil
}
