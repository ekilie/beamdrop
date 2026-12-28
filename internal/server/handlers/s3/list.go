package s3

import (
	"encoding/base64"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"

	"github.com/ekilie/beamdrop/pkg/storage"
)

// listOptions are the parameters shared by ListObjects V1 and V2.
type listOptions struct {
	prefix, delimiter string
	maxKeys           int
	urlEncode         bool
}

func parseListOptions(q url.Values) (listOptions, error) {
	o := listOptions{prefix: q.Get("prefix"), delimiter: q.Get("delimiter"), maxKeys: storage.DefaultMaxKeys}
	if v := q.Get("max-keys"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			return o, errInvalidArgument.withMessage("Provided max-keys not an integer or within integer range").
				with("ArgumentName", "max-keys").with("ArgumentValue", v)
		}
		o.maxKeys = n
	}
	switch q.Get("encoding-type") {
	case "":
	case "url":
		o.urlEncode = true
	default:
		return o, errInvalidArgument.withMessage("Invalid Encoding Method specified in Request").
			with("ArgumentName", "encoding-type")
	}
	return o, nil
}

// s3URLEncode applies S3's encoding-type=url encoding (form encoding, '/' kept).
func s3URLEncode(s string) string {
	return strings.ReplaceAll(url.QueryEscape(s), "%2F", "/")
}

func (o listOptions) enc(s string) string {
	if o.urlEncode && s != "" {
		return s3URLEncode(s)
	}
	return s
}

func (o listOptions) encodingType() string {
	if o.urlEncode {
		return "url"
	}
	return ""
}

// listPage fetches one page; max-keys=0 yields an empty, non-truncated page.
func (g *Gateway) listPage(bucket string, o listOptions, startAfter string) (*storage.ListPage, error) {
	if err := g.requireBucket(bucket); err != nil {
		return nil, err
	}
	if o.maxKeys == 0 {
		return &storage.ListPage{}, nil
	}
	return g.store.List(bucket, storage.ListParams{
		Prefix:     o.prefix,
		Delimiter:  o.delimiter,
		StartAfter: startAfter,
		MaxKeys:    min(o.maxKeys, storage.DefaultMaxKeys),
	})
}

func (o listOptions) entries(page *storage.ListPage, withOwner bool) ([]listObject, []commonPrefix) {
	objs := make([]listObject, 0, len(page.Objects))
	for _, obj := range page.Objects {
		e := listObject{
			Key:          o.enc(obj.Key),
			LastModified: isoTime(obj.LastModified),
			ETag:         quoteETag(obj.ETag),
			Size:         obj.Size,
			StorageClass: obj.Meta.StorageClass,
		}
		if e.StorageClass == "" {
			e.StorageClass = storage.DefaultStorageClass
		}
		if len(obj.Meta.Checksums) > 0 {
			algos := make([]string, 0, len(obj.Meta.Checksums))
			for a := range obj.Meta.Checksums {
				algos = append(algos, a)
			}
			sort.Strings(algos)
			e.ChecksumAlgorithm = strings.ToUpper(algos[0])
			e.ChecksumType = obj.Meta.ChecksumType
		}
		if withOwner {
			ow := defaultOwner
			e.Owner = &ow
		}
		objs = append(objs, e)
	}
	cps := make([]commonPrefix, 0, len(page.CommonPrefixes))
	for _, p := range page.CommonPrefixes {
		cps = append(cps, commonPrefix{Prefix: o.enc(p)})
	}
	return objs, cps
}

func (g *Gateway) listObjectsV1(w http.ResponseWriter, rq *request) error {
	o, err := parseListOptions(rq.q)
	if err != nil {
		return err
	}
	marker := rq.q.Get("marker")
	page, err := g.listPage(rq.bucket, o, marker)
	if err != nil {
		return err
	}
	objs, cps := o.entries(page, true)
	res := listBucketResultV1{
		Xmlns:          xmlNS,
		Name:           rq.bucket,
		Prefix:         o.enc(o.prefix),
		Marker:         o.enc(marker),
		MaxKeys:        o.maxKeys,
		Delimiter:      o.enc(o.delimiter),
		IsTruncated:    page.IsTruncated,
		EncodingType:   o.encodingType(),
		Contents:       objs,
		CommonPrefixes: cps,
	}
	if page.IsTruncated && o.delimiter != "" {
		res.NextMarker = o.enc(page.NextStartAfter)
	}
	writeXML(w, http.StatusOK, res)
	return nil
}

func encodeToken(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }

func decodeToken(s string) (string, error) {
	b, err := base64.StdEncoding.DecodeString(s)
	if err != nil || len(b) == 0 {
		return "", errInvalidArgument.withMessage("The continuation token provided is incorrect").
			with("ArgumentName", "continuation-token")
	}
	return string(b), nil
}

func (g *Gateway) listObjectsV2(w http.ResponseWriter, rq *request) error {
	o, err := parseListOptions(rq.q)
	if err != nil {
		return err
	}
	startAfter := rq.q.Get("start-after")
	from := startAfter
	token, hasToken := rq.q.Get("continuation-token"), rq.q.Has("continuation-token")
	if hasToken {
		if from, err = decodeToken(token); err != nil {
			return err
		}
	}
	page, err := g.listPage(rq.bucket, o, from)
	if err != nil {
		return err
	}
	objs, cps := o.entries(page, rq.q.Get("fetch-owner") == "true")
	res := listBucketResultV2{
		Xmlns:             xmlNS,
		Name:              rq.bucket,
		Prefix:            o.enc(o.prefix),
		Delimiter:         o.enc(o.delimiter),
		MaxKeys:           o.maxKeys,
		EncodingType:      o.encodingType(),
		KeyCount:          len(objs) + len(cps),
		IsTruncated:       page.IsTruncated,
		ContinuationToken: token,
		StartAfter:        o.enc(startAfter),
		Contents:          objs,
		CommonPrefixes:    cps,
	}
	if page.IsTruncated {
		res.NextContinuationToken = encodeToken(page.NextStartAfter)
	}
	writeXML(w, http.StatusOK, res)
	return nil
}
