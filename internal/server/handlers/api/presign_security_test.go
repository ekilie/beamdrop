package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/ekilie/beamdrop/pkg/crypto"
	"github.com/ekilie/beamdrop/pkg/db"
	"github.com/ekilie/beamdrop/pkg/reqctx"
)

func presignedRequest(method, bucket, key, accessKeyID, secretKey string) *http.Request {
	expires := time.Now().Add(10 * time.Minute).UTC().Truncate(time.Second)
	token := crypto.GeneratePresignedToken(secretKey, method, bucket, key, expires)
	q := url.Values{}
	q.Set("token", token)
	q.Set("expires", expires.Format(time.RFC3339))
	q.Set("access_key", accessKeyID)
	return httptest.NewRequest(method, "/api/v1/buckets/"+bucket+"/"+key+"?"+q.Encode(), nil)
}

func runMiddleware(t *testing.T, req *http.Request) (int, bool) {
	t.Helper()
	called := false
	h := NewAPIAuthMiddleware(true).Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		w.WriteHeader(http.StatusOK)
	}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec.Code, called
}

func TestPresignedQueryToken_EnforcesKeyPermissions(t *testing.T) {
	setupMiddlewareTestDB(t)
	key, secret, err := db.CreateAPIKey("ro", "read", "", nil)
	if err != nil {
		t.Fatal(err)
	}

	// A read-only key must not be able to sign its way to writes/deletes.
	for _, m := range []string{http.MethodPut, http.MethodDelete} {
		code, called := runMiddleware(t, presignedRequest(m, "photos", "a.jpg", key.AccessKeyID, secret))
		if called || code != http.StatusForbidden {
			t.Fatalf("%s via presigned token with read-only key: status %d, called=%v", m, code, called)
		}
	}
	if code, called := runMiddleware(t, presignedRequest(http.MethodGet, "photos", "a.jpg", key.AccessKeyID, secret)); !called {
		t.Fatalf("GET with read key should pass, got %d", code)
	}
}

func TestPresignedQueryToken_EnforcesBucketScope(t *testing.T) {
	setupMiddlewareTestDB(t)
	key, secret, err := db.CreateAPIKey("scoped", "read,write", "photos", nil)
	if err != nil {
		t.Fatal(err)
	}

	if code, called := runMiddleware(t, presignedRequest(http.MethodGet, "secrets", "x.txt", key.AccessKeyID, secret)); called || code != http.StatusForbidden {
		t.Fatalf("presigned token for out-of-scope bucket: status %d, called=%v", code, called)
	}
	if _, called := runMiddleware(t, presignedRequest(http.MethodGet, "photos", "x.txt", key.AccessKeyID, secret)); !called {
		t.Fatal("presigned token inside the key's bucket scope should pass")
	}
}

func TestPresignCreate_UsesAuthenticatedKeyAsCreator(t *testing.T) {
	setupMiddlewareTestDB(t)
	h := NewPresignHandler(t.TempDir(), nil)

	body, _ := json.Marshal(map[string]any{"bucket": "photos", "key": "a.jpg"})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/presign", bytes.NewReader(body))
	req.Header.Set("X-Access-Key-Id", "spoofed-key")
	req = req.WithContext(contextWithAccessKey(req, "real-key"))
	rec := httptest.NewRecorder()
	h.Handle(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Token string `json:"token"`
	}
	json.Unmarshal(rec.Body.Bytes(), &resp)
	p, err := db.GetPresignedURLByToken(resp.Token)
	if err != nil || p == nil {
		t.Fatalf("presigned URL not stored: %v", err)
	}
	if p.CreatedBy != "real-key" {
		t.Fatalf("CreatedBy = %q, want the authenticated key", p.CreatedBy)
	}

	// Invalid object keys are rejected up front.
	body, _ = json.Marshal(map[string]any{"bucket": "photos", "key": "../../etc/passwd"})
	rec = httptest.NewRecorder()
	h.Handle(rec, httptest.NewRequest(http.MethodPost, "/api/v1/presign", bytes.NewReader(body)))
	if rec.Code == http.StatusCreated {
		t.Fatal("presign must reject traversal keys")
	}
}

func contextWithAccessKey(r *http.Request, id string) context.Context {
	return context.WithValue(r.Context(), reqctx.AccessKeyIDKey, id)
}

// DELETE /api/v1/presign?token=<t> revokes a presigned URL. Its "token" query
// parameter names the URL to revoke; it must not be mistaken for presigned
// authentication (which only applies to object paths), or every revoke in
// this documented form is rejected with 403.
func TestPresignRevoke_TokenQueryUsesHeaderAuth(t *testing.T) {
	setupMiddlewareTestDB(t)
	key, secret, err := db.CreateAPIKey("admin", "read,write", "", nil)
	if err != nil {
		t.Fatal(err)
	}

	// The signature covers the path only, not the query string.
	req := newSignedRequest(http.MethodDelete, "/api/v1/presign", key.AccessKeyID, secret)
	req.URL.RawQuery = "token=abc123"
	if code, called := runMiddleware(t, req); !called {
		t.Fatalf("signed revoke with ?token= should reach the handler, got %d", code)
	}

	// Without credentials the request must still be rejected.
	unsigned := httptest.NewRequest(http.MethodDelete, "/api/v1/presign?token=abc123", nil)
	if code, called := runMiddleware(t, unsigned); called || code < 400 {
		t.Fatalf("unsigned revoke must be rejected, got %d called=%v", code, called)
	}
}
