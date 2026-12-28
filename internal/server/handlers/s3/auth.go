package s3

import (
	"context"
	"net/http"

	"github.com/ekilie/beamdrop/internal/server/handlers/api"
	"github.com/ekilie/beamdrop/pkg/db"
	"github.com/ekilie/beamdrop/pkg/reqctx"
	"github.com/ekilie/beamdrop/pkg/sigv4"
)

// principal is the authenticated caller of a request.
type principal struct {
	accessKeyID string
	canRead     bool
	canWrite    bool
	bucketScope string // "" = all buckets
	sig         *sigv4.Result
}

// allowsBucket reports whether the principal may touch bucket.
func (p *principal) allowsBucket(bucket string) bool {
	return p.bucketScope == "" || p.bucketScope == bucket
}

// authenticate verifies the SigV4 signature (unless auth is disabled) and
// loads the key's permissions. With auth disabled every SigV4-shaped request
// is accepted with full permissions, mirroring -api-auth=false for /api/v1.
func (g *Gateway) authenticate(r *http.Request) (*principal, error) {
	if !sigv4.IsSigV4Request(r) {
		return nil, errAccessDenied.withMessage("Anonymous access is not allowed; sign requests with AWS Signature Version 4.")
	}
	if !g.authEnabled {
		return &principal{canRead: true, canWrite: true}, nil
	}
	var key *db.APIKey
	lookup := func(accessKeyID string) (string, error) {
		k, err := db.GetAPIKeyByAccessID(accessKeyID)
		if err != nil {
			return "", err
		}
		if k == nil {
			return "", sigv4.ErrUnknownAccessKey
		}
		secret, err := db.DecryptSecretKey(k)
		if err != nil {
			return "", err
		}
		key = k
		return secret, nil
	}
	res, err := sigv4.Verify(r, lookup, g.now())
	if err != nil {
		return nil, err
	}
	if key == nil {
		return nil, errAccessDenied
	}
	canRead, canWrite := api.ParsePermissions(key.Permissions)
	api.RecordKeyUse(key.AccessKeyID)
	return &principal{
		accessKeyID: key.AccessKeyID,
		canRead:     canRead,
		canWrite:    canWrite,
		bucketScope: key.BucketScope,
		sig:         res,
	}, nil
}

// authorize applies the /api/v1 permission model: GET/HEAD need read,
// everything else needs write, and a bucket-scoped key may only touch its
// bucket (ListBuckets is allowed and filtered).
func (p *principal) authorize(method, bucket string) error {
	switch method {
	case http.MethodGet, http.MethodHead:
		if !p.canRead {
			return errAccessDenied
		}
	default:
		if !p.canWrite {
			return errAccessDenied
		}
	}
	if bucket != "" && !p.allowsBucket(bucket) {
		return errAccessDenied
	}
	return nil
}

// withPrincipal stores the access key id in the request context for webhook
// actor attribution.
func withPrincipal(r *http.Request, p *principal) *http.Request {
	if p.accessKeyID == "" {
		return r
	}
	return r.WithContext(context.WithValue(r.Context(), reqctx.AccessKeyIDKey, p.accessKeyID))
}
