package s3

import (
	"encoding/xml"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/ekilie/beamdrop/pkg/reqctx"
	"github.com/ekilie/beamdrop/pkg/storage"
	"github.com/ekilie/beamdrop/pkg/webhooks"
)

func (g *Gateway) createMultipartUpload(w http.ResponseWriter, rq *request) error {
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
	algo := strings.ToLower(rq.Header.Get("X-Amz-Checksum-Algorithm"))
	if algo != "" && !validChecksumAlgo(algo) {
		return errBadChecksumAlgo
	}
	switch t := strings.ToUpper(rq.Header.Get("X-Amz-Checksum-Type")); t {
	case "":
	case storage.ChecksumTypeFullObject, storage.ChecksumTypeComposite:
		if algo == "" {
			return errInvalidRequest.withMessage("The x-amz-checksum-type header can only be used with the x-amz-checksum-algorithm header.")
		}
		meta.ChecksumType = t
	default:
		return errInvalidRequest.withMessage("Value for x-amz-checksum-type header is invalid.")
	}
	if err := g.checkQuota(); err != nil {
		return err
	}
	u, err := g.store.CreateUpload(rq.bucket, rq.key, meta, algo)
	if err != nil {
		return err
	}
	if u.ChecksumAlgorithm != "" {
		w.Header().Set("X-Amz-Checksum-Algorithm", strings.ToUpper(u.ChecksumAlgorithm))
		if u.Meta.ChecksumType != "" {
			w.Header().Set("X-Amz-Checksum-Type", u.Meta.ChecksumType)
		}
	}
	writeXML(w, http.StatusOK, initiateMultipartUploadResult{Xmlns: xmlNS, Bucket: rq.bucket, Key: rq.key, UploadID: u.ID})
	return nil
}

func parsePartNumber(rq *request) (int, error) {
	n, err := strconv.Atoi(rq.q.Get("partNumber"))
	if err != nil || n < storage.MinPartNumber || n > storage.MaxPartNumber {
		return 0, errInvalidPartNumber
	}
	return n, nil
}

func (g *Gateway) uploadPart(w http.ResponseWriter, rq *request) error {
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	n, err := parsePartNumber(rq)
	if err != nil {
		return err
	}
	uploadID := rq.q.Get("uploadId")
	if uploadID == "" {
		return errNoSuchUpload
	}
	// The object being assembled may not outgrow MaxUploadSize: limit this
	// part to what the other stored parts leave (Complete checks again).
	others, err := g.store.PartsSize(uploadID, rq.bucket, rq.key, n)
	if err != nil {
		return err
	}
	limit := min(g.putLimit(), g.maxUpload-others)
	if limit < 0 {
		return errEntityTooLarge
	}
	body, closeFn, err := g.body(rq, limit)
	if err != nil {
		return err
	}
	defer closeFn()
	if err := g.checkQuotaFor(body.length); err != nil {
		return err
	}
	part, err := g.store.PutPart(uploadID, rq.bucket, rq.key, n, body, nil)
	if err != nil {
		return err
	}
	storage.AddDirUsage(g.sharedDir, part.Size)
	h := w.Header()
	h.Set("ETag", quoteETag(part.ETag))
	setChecksumHeaders(h, part.Checksums, "")
	h.Set("Content-Length", "0")
	w.WriteHeader(http.StatusOK)
	return nil
}

// parseCopySourceRange parses x-amz-copy-source-range ("bytes=first-last").
func parseCopySourceRange(v string, size int64) (start, end int64, err error) {
	if v == "" {
		return -1, -1, nil
	}
	bad := errInvalidArgument.withMessage("The x-amz-copy-source-range value must be of the form bytes=first-last where first and last are the zero-based offsets of the first and last bytes to copy")
	spec, ok := strings.CutPrefix(v, "bytes=")
	if !ok {
		return 0, 0, bad
	}
	a, b, ok := strings.Cut(spec, "-")
	if !ok {
		return 0, 0, bad
	}
	start, err1 := strconv.ParseInt(a, 10, 64)
	end, err2 := strconv.ParseInt(b, 10, 64)
	if err1 != nil || err2 != nil || start < 0 || end < start {
		return 0, 0, bad
	}
	if end >= size {
		return 0, 0, errInvalidArgument.withMessage("Range specified is not valid for source object of size: " + strconv.FormatInt(size, 10))
	}
	return start, end, nil
}

func (g *Gateway) uploadPartCopy(w http.ResponseWriter, rq *request) error {
	srcBucket, srcKey, err := parseCopySource(rq)
	if err != nil {
		return err
	}
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	n, err := parsePartNumber(rq)
	if err != nil {
		return err
	}
	uploadID := rq.q.Get("uploadId")
	if uploadID == "" {
		return errNoSuchUpload
	}
	src, err := g.checkCopySource(rq, srcBucket, srcKey)
	if err != nil {
		return err
	}
	start, end, err := parseCopySourceRange(rq.Header.Get("X-Amz-Copy-Source-Range"), src.Size)
	if err != nil {
		return err
	}
	length := src.Size
	if start >= 0 {
		length = end - start + 1
	}
	others, err := g.store.PartsSize(uploadID, rq.bucket, rq.key, n)
	if err != nil {
		return err
	}
	if length > g.putLimit() || others+length > g.maxUpload {
		return errEntityTooLarge
	}
	if err := g.checkQuotaFor(length); err != nil {
		return err
	}
	part, err := g.store.CopyPart(uploadID, rq.bucket, rq.key, n, srcBucket, srcKey, start, end)
	if err != nil {
		if err == storage.ErrInvalidRange {
			return errInvalidArgument.withMessage("Range specified is not valid for source object of size: " + strconv.FormatInt(src.Size, 10))
		}
		return err
	}
	storage.AddDirUsage(g.sharedDir, part.Size)
	res := copyPartResult{Xmlns: xmlNS, ETag: quoteETag(part.ETag), LastModified: isoTime(part.LastModified)}
	fillChecksums(part.Checksums, &res.ChecksumCRC32, &res.ChecksumCRC32C, &res.ChecksumCRC64NVME, &res.ChecksumSHA1, &res.ChecksumSHA256)
	writeXML(w, http.StatusOK, res)
	return nil
}

// uploadSize sums the sizes of the listed parts (for the MaxUploadSize check).
func (g *Gateway) uploadSize(uploadID, bucket, key string, nums map[int]bool) (int64, error) {
	var total int64
	marker := 0
	for {
		parts, truncated, _, err := g.store.ListParts(uploadID, bucket, key, marker, storage.DefaultMaxKeys)
		if err != nil {
			return 0, err
		}
		for _, p := range parts {
			if nums[p.Number] {
				total += p.Size
			}
			marker = p.Number
		}
		if !truncated || len(parts) == 0 {
			return total, nil
		}
	}
}

func (g *Gateway) completeMultipartUpload(w http.ResponseWriter, rq *request) error {
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	uploadID := rq.q.Get("uploadId")
	data, err := g.readXMLBody(rq)
	if err != nil {
		return err
	}
	var req completeMultipartUpload
	if err := xml.Unmarshal(data, &req); err != nil || len(req.Parts) == 0 {
		return errMalformedXML
	}
	parts := make([]storage.CompletePart, len(req.Parts))
	nums := make(map[int]bool, len(req.Parts))
	for i, p := range req.Parts {
		parts[i] = storage.CompletePart{Number: p.PartNumber, ETag: p.ETag}
		nums[p.PartNumber] = true
	}
	total, err := g.uploadSize(uploadID, rq.bucket, rq.key, nums)
	if err != nil {
		return err
	}
	if total > g.maxUpload {
		return errEntityTooLarge
	}
	if err := g.checkQuota(); err != nil {
		return err
	}
	if err := g.checkWriteConditions(rq); err != nil {
		return err
	}
	obj, err := g.store.Complete(uploadID, rq.bucket, rq.key, parts)
	if err != nil {
		return err
	}
	webhooks.EmitObjectCreated(rq.bucket, rq.key, reqctx.GetAccessKeyID(rq.Context()), obj.Size, obj.ETag)
	scheme := "http"
	if rq.TLS != nil {
		scheme = "https"
	}
	loc := (&url.URL{Scheme: scheme, Host: rq.Host, Path: "/" + rq.bucket + "/" + rq.key}).String()
	res := completeMultipartUploadResult{
		Xmlns:    xmlNS,
		Location: loc,
		Bucket:   rq.bucket,
		Key:      rq.key,
		ETag:     quoteETag(obj.ETag),
	}
	fillChecksums(obj.Meta.Checksums, &res.ChecksumCRC32, &res.ChecksumCRC32C, &res.ChecksumCRC64NVME, &res.ChecksumSHA1, &res.ChecksumSHA256)
	if len(obj.Meta.Checksums) > 0 {
		res.ChecksumType = obj.Meta.ChecksumType
	}
	writeXML(w, http.StatusOK, res)
	return nil
}

func (g *Gateway) abortMultipartUpload(w http.ResponseWriter, rq *request) error {
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	if err := g.store.Abort(rq.q.Get("uploadId"), rq.bucket, rq.key); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func parseIntParam(q url.Values, name string, def, max int) (int, error) {
	v := q.Get(name)
	if v == "" {
		return def, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 {
		return 0, errInvalidArgument.withMessage("Provided "+name+" not an integer or within integer range").
			with("ArgumentName", name).with("ArgumentValue", v)
	}
	return min(n, max), nil
}

func (g *Gateway) listParts(w http.ResponseWriter, rq *request) error {
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	marker, err := parseIntParam(rq.q, "part-number-marker", 0, storage.MaxPartNumber)
	if err != nil {
		return err
	}
	maxParts, err := parseIntParam(rq.q, "max-parts", 1000, 1000)
	if err != nil {
		return err
	}
	uploadID := rq.q.Get("uploadId")
	res := listPartsResult{
		Xmlns:            xmlNS,
		Bucket:           rq.bucket,
		Key:              rq.key,
		UploadID:         uploadID,
		Initiator:        defaultOwner,
		Owner:            defaultOwner,
		StorageClass:     storage.DefaultStorageClass,
		PartNumberMarker: marker,
		MaxParts:         maxParts,
		Parts:            []partEntry{},
	}
	var parts []storage.Part
	var truncated bool
	var u *storage.Upload
	if maxParts == 0 {
		// Still validate the upload.
		_, _, u, err = g.store.ListParts(uploadID, rq.bucket, rq.key, marker, 1)
	} else {
		parts, truncated, u, err = g.store.ListParts(uploadID, rq.bucket, rq.key, marker, maxParts)
	}
	if err != nil {
		return err
	}
	if u.ChecksumAlgorithm != "" {
		res.ChecksumAlgorithm = strings.ToUpper(u.ChecksumAlgorithm)
		res.ChecksumType = u.Meta.ChecksumType
	}
	for _, p := range parts {
		e := partEntry{PartNumber: p.Number, LastModified: isoTime(p.LastModified), ETag: quoteETag(p.ETag), Size: p.Size}
		fillChecksums(p.Checksums, &e.ChecksumCRC32, &e.ChecksumCRC32C, &e.ChecksumCRC64NVME, &e.ChecksumSHA1, &e.ChecksumSHA256)
		res.Parts = append(res.Parts, e)
		res.NextPartNumberMarker = p.Number
	}
	res.IsTruncated = truncated
	writeXML(w, http.StatusOK, res)
	return nil
}

func (g *Gateway) listMultipartUploads(w http.ResponseWriter, rq *request) error {
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	o, err := parseListOptions(rq.q)
	if err != nil {
		return err
	}
	maxUploads, err := parseIntParam(rq.q, "max-uploads", 1000, 1000)
	if err != nil {
		return err
	}
	keyMarker, idMarker := rq.q.Get("key-marker"), rq.q.Get("upload-id-marker")
	res := listMultipartUploadsResult{
		Xmlns:          xmlNS,
		Bucket:         rq.bucket,
		KeyMarker:      o.enc(keyMarker),
		UploadIDMarker: idMarker,
		Prefix:         o.enc(o.prefix),
		Delimiter:      o.enc(o.delimiter),
		MaxUploads:     maxUploads,
		EncodingType:   o.encodingType(),
		Uploads:        []uploadEntry{},
	}
	if maxUploads == 0 {
		writeXML(w, http.StatusOK, res)
		return nil
	}
	// Uploads are loaded and sorted once; the loop below walks that finite
	// slice, so the request terminates whatever the markers are. Keys rolled
	// up into a common prefix count once towards max-uploads; in key order
	// the keys of one common prefix are contiguous.
	ups, err := g.store.ListAllUploads(rq.bucket, o.prefix, keyMarker, idMarker)
	if err != nil {
		return err
	}
	count := 0
	lastCP := ""
	for _, u := range ups {
		if o.delimiter != "" {
			rest := strings.TrimPrefix(u.Key, o.prefix)
			if j := strings.Index(rest, o.delimiter); j >= 0 {
				cp := o.prefix + rest[:j+len(o.delimiter)]
				if cp == lastCP || (keyMarker != "" && cp <= keyMarker) {
					continue
				}
				if count == maxUploads {
					res.IsTruncated = true
					break
				}
				lastCP = cp
				res.CommonPrefixes = append(res.CommonPrefixes, commonPrefix{Prefix: o.enc(cp)})
				count++
				res.NextKeyMarker, res.NextUploadIDMarker = o.enc(cp), ""
				continue
			}
		}
		if count == maxUploads {
			res.IsTruncated = true
			break
		}
		res.Uploads = append(res.Uploads, uploadEntry{
			Key:               o.enc(u.Key),
			UploadID:          u.ID,
			Initiator:         defaultOwner,
			Owner:             defaultOwner,
			StorageClass:      storage.DefaultStorageClass,
			Initiated:         isoTime(u.Initiated),
			ChecksumAlgorithm: strings.ToUpper(u.ChecksumAlgorithm),
			ChecksumType:      u.Meta.ChecksumType,
		})
		count++
		res.NextKeyMarker, res.NextUploadIDMarker = o.enc(u.Key), u.ID
	}
	return g.finishUploadList(w, res)
}

func (g *Gateway) finishUploadList(w http.ResponseWriter, res listMultipartUploadsResult) error {
	if !res.IsTruncated {
		res.NextKeyMarker, res.NextUploadIDMarker = "", ""
	}
	writeXML(w, http.StatusOK, res)
	return nil
}
