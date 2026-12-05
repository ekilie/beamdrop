package webhooks

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
	"time"
)

func TestValidateTargetURL(t *testing.T) {
	SetAllowPrivateTargets(false)
	blocked := []string{
		"http://127.0.0.1/hook",
		"http://localhost:8080/hook",
		"http://api.localhost/hook",
		"http://169.254.169.254/latest/meta-data/",
		"http://10.0.0.5/",
		"http://192.168.1.1/",
		"http://172.16.0.1/",
		"http://100.64.0.1/",
		"http://0.0.0.0:7777/",
		"http://[::1]/",
		"http://[fd00:ec2::254]/",
		"http://[::ffff:127.0.0.1]/",
		"http://[fe80::1]/",
	}
	for _, u := range blocked {
		if err := ValidateTargetURL(u); !errors.Is(err, ErrTargetNotAllowed) {
			t.Fatalf("%s: expected ErrTargetNotAllowed, got %v", u, err)
		}
	}

	invalid := []string{"ftp://example.com/", "file:///etc/passwd", "http://", "https://user:pw@example.com/", "gopher://x"}
	for _, u := range invalid {
		if err := ValidateTargetURL(u); err == nil {
			t.Fatalf("%s: expected validation error", u)
		}
	}

	for _, u := range []string{"https://hooks.example.com/beamdrop", "http://93.184.216.34:8080/x"} {
		if err := ValidateTargetURL(u); err != nil {
			t.Fatalf("%s: unexpected error %v", u, err)
		}
	}
}

func TestValidateTargetURL_AllowPrivateOptIn(t *testing.T) {
	SetAllowPrivateTargets(true)
	defer SetAllowPrivateTargets(false)
	if err := ValidateTargetURL("http://192.168.1.10:9000/hook"); err != nil {
		t.Fatalf("private target should be allowed when opted in: %v", err)
	}
	if err := ValidateTargetURL("file:///etc/passwd"); err == nil {
		t.Fatal("scheme validation must still apply when private targets are allowed")
	}
}

// The dial-time guard catches host names that resolve to internal
// addresses (and DNS rebinding), which URL validation cannot see.
func TestDeliveryClient_RefusesInternalAddressesAtDialTime(t *testing.T) {
	SetAllowPrivateTargets(false)
	hit := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit = true
	}))
	defer srv.Close()

	client := newDeliveryClient(2 * time.Second)
	_, err := client.Post(srv.URL, "application/json", nil)
	if err == nil || !errors.Is(err, ErrTargetNotAllowed) {
		t.Fatalf("expected ErrTargetNotAllowed dialing %s, got %v", srv.URL, err)
	}
	if hit {
		t.Fatal("internal server must not receive the request")
	}

	SetAllowPrivateTargets(true)
	defer SetAllowPrivateTargets(false)
	resp, err := client.Post(srv.URL, "application/json", nil)
	if err != nil {
		t.Fatalf("opted-in delivery failed: %v", err)
	}
	resp.Body.Close()
}

func TestDeliveryClient_DoesNotFollowRedirects(t *testing.T) {
	SetAllowPrivateTargets(true) // test servers live on loopback
	defer SetAllowPrivateTargets(false)

	followed := false
	internal := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		followed = true
	}))
	defer internal.Close()
	redirector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, internal.URL, http.StatusTemporaryRedirect)
	}))
	defer redirector.Close()

	resp, err := newDeliveryClient(2*time.Second).Post(redirector.URL, "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if followed || resp.StatusCode != http.StatusTemporaryRedirect {
		t.Fatalf("redirect must not be followed (status %d, followed=%v)", resp.StatusCode, followed)
	}
}

func TestIsBlockedAddr(t *testing.T) {
	for _, s := range []string{"127.0.0.1", "::1", "169.254.169.254", "10.1.2.3", "::ffff:10.0.0.1", "224.0.0.1", "198.18.0.1", "64:ff9b::7f00:1"} {
		if !isBlockedAddr(netip.MustParseAddr(s)) {
			t.Fatalf("%s should be blocked", s)
		}
	}
	for _, s := range []string{"93.184.216.34", "2606:4700::1111"} {
		if isBlockedAddr(netip.MustParseAddr(s)) {
			t.Fatalf("%s should be allowed", s)
		}
	}
}
