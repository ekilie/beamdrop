package s3

import (
	"bytes"
	"encoding/base64"
	"encoding/xml"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"strings"

	"github.com/ekilie/beamdrop/pkg/reqctx"
	"github.com/ekilie/beamdrop/pkg/sigv4"
	"github.com/ekilie/beamdrop/pkg/storage"
	"github.com/ekilie/beamdrop/pkg/webhooks"
)

func xmlName(local string) xml.Name { return xml.Name{Local: local} }

func sigv4Body(rq *request) (*sigv4.BodyReader, error) {
	return sigv4.Body(rq.Request, rq.p.sig, nil)
}

func (g *Gateway) listBuckets(w http.ResponseWriter, rq *request) error {
	all, err := g.store.Buckets().ListBuckets()
	if err != nil {
		return err
	}
	sort.Slice(all, func(i, j int) bool { return all[i].Name < all[j].Name })
	prefix := rq.q.Get("prefix")
	after := ""
	if tok := rq.q.Get("continuation-token"); tok != "" {
		d, err := base64.StdEncoding.DecodeString(tok)
		if err != nil {
			return errInvalidArgument.withMessage("The continuation token provided is incorrect")
		}
		after = string(d)
	}
	max := 10000
	if v := rq.q.Get("max-buckets"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 10000 {
			return errInvalidArgument.withMessage("Argument max-buckets must be an integer between 1 and 10000")
		}
		max = n
	}
	out := listAllMyBucketsResult{Xmlns: xmlNS, Owner: defaultOwner, Prefix: prefix, Buckets: []bucketEntry{}}
	for _, b := range all {
		if !rq.p.allowsBucket(b.Name) || !strings.HasPrefix(b.Name, prefix) || b.Name <= after {
			continue
		}
		if len(out.Buckets) == max {
			out.ContinuationToken = base64.StdEncoding.EncodeToString([]byte(out.Buckets[len(out.Buckets)-1].Name))
			break
		}
		e := bucketEntry{Name: b.Name, CreationDate: isoTime(b.CreatedAt)}
		if rq.has("max-buckets") || rq.has("continuation-token") || rq.has("prefix") || rq.has("bucket-region") {
			e.BucketRegion = Region
		}
		out.Buckets = append(out.Buckets, e)
	}
	writeXML(w, http.StatusOK, out)
	return nil
}

func (g *Gateway) createBucket(w http.ResponseWriter, rq *request) error {
	if err := storage.ValidateBucketName(rq.bucket); err != nil {
		return errInvalidBucketName
	}
	if err := checkCannedACL(rq.Request); err != nil {
		return err
	}
	if strings.EqualFold(rq.Header.Get("X-Amz-Bucket-Object-Lock-Enabled"), "true") {
		return errNotImplemented.withMessage("Object lock is not supported.")
	}
	// The body is an optional CreateBucketConfiguration; any region is accepted.
	data, err := g.readXMLBody(rq)
	if err != nil {
		return err
	}
	if len(bytes.TrimSpace(data)) > 0 {
		var cfg struct {
			XMLName xml.Name `xml:"CreateBucketConfiguration"`
		}
		if err := xml.Unmarshal(data, &cfg); err != nil {
			return errMalformedXML
		}
	}
	if err := g.store.Buckets().CreateBucket(rq.bucket); err != nil {
		if errors.Is(err, storage.ErrBucketExists) {
			return errBucketExists
		}
		return err
	}
	webhooks.EmitBucketCreated(rq.bucket, reqctx.GetAccessKeyID(rq.Context()))
	w.Header().Set("Location", "/"+rq.bucket)
	w.Header().Set("Content-Length", "0")
	w.WriteHeader(http.StatusOK)
	return nil
}

func (g *Gateway) headBucket(w http.ResponseWriter, rq *request) error {
	if err := storage.ValidateBucketName(rq.bucket); err != nil {
		return errInvalidBucketName
	}
	if !g.store.Buckets().BucketExists(rq.bucket) {
		return errNoSuchBucket
	}
	w.Header().Set("X-Amz-Bucket-Region", Region)
	w.Header().Set("Content-Type", "application/xml")
	w.WriteHeader(http.StatusOK)
	return nil
}

func (g *Gateway) deleteBucket(w http.ResponseWriter, rq *request) error {
	if err := storage.ValidateBucketName(rq.bucket); err != nil {
		return errNoSuchBucket
	}
	if err := g.store.DeleteBucket(rq.bucket); err != nil {
		return err
	}
	webhooks.EmitBucketDeleted(rq.bucket, reqctx.GetAccessKeyID(rq.Context()))
	w.WriteHeader(http.StatusNoContent)
	return nil
}

func (g *Gateway) getBucketLocation(w http.ResponseWriter, rq *request) error {
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	// us-east-1 is reported as an empty LocationConstraint.
	writeXML(w, http.StatusOK, locationConstraint{Xmlns: xmlNS})
	return nil
}

func (g *Gateway) getBucketVersioning(w http.ResponseWriter, rq *request) error {
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	writeXML(w, http.StatusOK, versioningConfiguration{Xmlns: xmlNS})
	return nil
}

func (g *Gateway) getEmptyBucketConfig(w http.ResponseWriter, rq *request) error {
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	switch {
	case rq.has("notification"):
		writeXML(w, http.StatusOK, emptyConfig{XMLName: xmlName("NotificationConfiguration"), Xmlns: xmlNS})
	case rq.has("logging"):
		writeXML(w, http.StatusOK, emptyConfig{XMLName: xmlName("BucketLoggingStatus"), Xmlns: xmlNS})
	case rq.has("accelerate"):
		writeXML(w, http.StatusOK, emptyConfig{XMLName: xmlName("AccelerateConfiguration"), Xmlns: xmlNS})
	default:
		writeXML(w, http.StatusOK, requestPaymentConfiguration{Xmlns: xmlNS, Payer: "BucketOwner"})
	}
	return nil
}

func ownerACL() accessControlPolicy {
	return accessControlPolicy{
		Xmlns: xmlNS,
		Owner: defaultOwner,
		Grants: []grant{{
			Grantee: grantee{
				XMLNSXsi:    "http://www.w3.org/2001/XMLSchema-instance",
				XsiType:     "CanonicalUser",
				ID:          defaultOwner.ID,
				DisplayName: defaultOwner.DisplayName,
			},
			Permission: "FULL_CONTROL",
		}},
	}
}

// getACL serves GetBucketAcl and GetObjectAcl: the owner always has FULL_CONTROL.
func (g *Gateway) getACL(w http.ResponseWriter, rq *request) error {
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	if rq.key != "" {
		if _, err := g.store.Stat(rq.bucket, rq.key); err != nil {
			return err
		}
	}
	writeXML(w, http.StatusOK, ownerACL())
	return nil
}

// putACL serves PutBucketAcl / PutObjectAcl, accepting only private ACLs
// (the canned "private" ACL or a policy granting only FULL_CONTROL to canonical users).
func (g *Gateway) putACL(w http.ResponseWriter, rq *request) error {
	if err := g.requireBucket(rq.bucket); err != nil {
		return err
	}
	if rq.key != "" {
		if _, err := g.store.Stat(rq.bucket, rq.key); err != nil {
			return err
		}
	}
	if err := checkCannedACL(rq.Request); err != nil {
		return err
	}
	data, err := g.readXMLBody(rq)
	if err != nil {
		return err
	}
	if len(bytes.TrimSpace(data)) > 0 {
		var acl aclRequest
		if err := xml.Unmarshal(data, &acl); err != nil {
			return errMalformedXML
		}
		for _, gr := range acl.Grants {
			if gr.Permission != "FULL_CONTROL" || gr.Grantee.URI != "" || gr.Grantee.Mail != "" ||
				(gr.Grantee.Type != "" && gr.Grantee.Type != "CanonicalUser") {
				return errNotImplemented.withMessage("Only private ACLs are supported.")
			}
		}
	}
	w.WriteHeader(http.StatusOK)
	return nil
}

func (g *Gateway) getObjectTagging(w http.ResponseWriter, rq *request) error {
	if _, err := g.store.Stat(rq.bucket, rq.key); err != nil {
		return err
	}
	writeXML(w, http.StatusOK, taggingResult{Xmlns: xmlNS})
	return nil
}
