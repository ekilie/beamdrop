package handlers

import (
	"bytes"
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ekilie/beamdrop/pkg/auth"
	"github.com/ekilie/beamdrop/pkg/crypto"
)

func TestAuthCookie_SecureUnderTLS(t *testing.T) {
	setupDownloadZipTestDB(t)
	if err := auth.InitJWTSecret(strings.Repeat("s", 32), t.TempDir()); err != nil {
		t.Fatal(err)
	}
	// InitJWTSecret also replaces the at-rest encryption key; restore the
	// one the shared test DB was set up with.
	defer crypto.SetEncryptionKey(bytes.Repeat([]byte("z"), 32))
	h := NewAuthHandler(auth.NewPasswordService("pw"))

	login := func(useTLS bool) *http.Cookie {
		req := httptest.NewRequest(http.MethodPost, "/auth/login", bytes.NewBufferString(`{"password":"pw"}`))
		if useTLS {
			req.TLS = &tls.ConnectionState{}
		}
		rec := httptest.NewRecorder()
		h.Login(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("login failed: %d %s", rec.Code, rec.Body.String())
		}
		for _, c := range rec.Result().Cookies() {
			if c.Name == "beamdrop_token" {
				return c
			}
		}
		t.Fatal("no session cookie set")
		return nil
	}

	if c := login(true); !c.Secure || !c.HttpOnly {
		t.Fatalf("TLS login cookie must be Secure and HttpOnly: %+v", c)
	}
	if c := login(false); c.Secure {
		t.Fatal("plain-HTTP login cookie must not be Secure (browser would drop it)")
	}

	req := httptest.NewRequest(http.MethodPost, "/auth/logout", nil)
	req.TLS = &tls.ConnectionState{}
	rec := httptest.NewRecorder()
	h.Logout(rec, req)
	for _, c := range rec.Result().Cookies() {
		if c.Name == "beamdrop_token" && !c.Secure {
			t.Fatal("logout cookie must also be Secure under TLS")
		}
	}
}
