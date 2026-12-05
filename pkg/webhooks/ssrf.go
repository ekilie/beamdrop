package webhooks

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
)

// ErrTargetNotAllowed is returned when a webhook target URL points at a
// loopback, private, link-local or otherwise internal address.
var ErrTargetNotAllowed = errors.New("webhook target address is not allowed")

// allowPrivateTargets disables the internal-address guard. It is off by
// default and enabled with -webhook-allow-private for setups whose webhook
// receivers live on the LAN.
var allowPrivateTargets atomic.Bool

// SetAllowPrivateTargets enables or disables delivery to internal addresses.
func SetAllowPrivateTargets(allow bool) { allowPrivateTargets.Store(allow) }

// blockedPrefixes are special-purpose ranges not covered by the netip
// helpers used in isBlockedAddr.
var blockedPrefixes = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),      // "this network"
	netip.MustParsePrefix("100.64.0.0/10"),  // carrier-grade NAT
	netip.MustParsePrefix("192.0.0.0/24"),   // IETF protocol assignments
	netip.MustParsePrefix("198.18.0.0/15"),  // benchmarking
	netip.MustParsePrefix("240.0.0.0/4"),    // reserved
	netip.MustParsePrefix("64:ff9b::/96"),   // NAT64 (embeds IPv4)
	netip.MustParsePrefix("64:ff9b:1::/48"), // local-use NAT64
	netip.MustParsePrefix("2002::/16"),      // 6to4 (embeds IPv4)
}

// isBlockedAddr reports whether ip is an address a webhook must not reach:
// loopback, RFC 1918 / ULA private, link-local (incl. cloud metadata
// 169.254.169.254), unspecified, multicast and other special ranges.
func isBlockedAddr(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsValid() || ip.IsLoopback() || ip.IsPrivate() || ip.IsUnspecified() ||
		ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsInterfaceLocalMulticast() || ip.IsMulticast() {
		return true
	}
	for _, p := range blockedPrefixes {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

// ValidateTargetURL checks a webhook target URL when it is registered or
// updated: http(s) only, a host is required, no embedded credentials, and
// (unless private targets are allowed) no literal internal IP or localhost
// name. Host names are re-checked against their resolved addresses at
// connection time, which also defeats DNS rebinding.
func ValidateTargetURL(raw string) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return fmt.Errorf("invalid URL")
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return fmt.Errorf("URL must start with https:// or http://")
	}
	if u.Host == "" || u.Hostname() == "" {
		return fmt.Errorf("URL must include a host")
	}
	if u.User != nil {
		return fmt.Errorf("URL must not contain credentials")
	}
	if allowPrivateTargets.Load() {
		return nil
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return ErrTargetNotAllowed
	}
	if ip, err := netip.ParseAddr(host); err == nil && isBlockedAddr(ip) {
		return ErrTargetNotAllowed
	}
	return nil
}

// dialControl runs after DNS resolution, right before each connect(2), so it
// sees the actual IP being dialled (including every address tried for a
// multi-record host name and the targets of any proxy).
func dialControl(_, address string, _ syscall.RawConn) error {
	if allowPrivateTargets.Load() {
		return nil
	}
	ap, err := netip.ParseAddrPort(address)
	if err != nil {
		return ErrTargetNotAllowed
	}
	if isBlockedAddr(ap.Addr()) {
		return ErrTargetNotAllowed
	}
	return nil
}

// newDeliveryClient returns the HTTP client used for webhook deliveries. It
// refuses internal addresses at connect time and does not follow redirects
// (a public receiver could otherwise bounce the request to an internal URL).
func newDeliveryClient(timeout time.Duration) *http.Client {
	dialer := &net.Dialer{
		Timeout:   timeout,
		KeepAlive: 30 * time.Second,
		Control:   dialControl,
	}
	transport := &http.Transport{
		Proxy: nil, // an environment proxy would bypass the per-IP guard
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			return dialer.DialContext(ctx, network, addr)
		},
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          20,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   timeout,
		ResponseHeaderTimeout: timeout,
	}
	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}
