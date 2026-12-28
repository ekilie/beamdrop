package auth

import (
	"bytes"
	"os"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func TestMain(m *testing.M) {
	// Production always calls InitJWTSecret; tests use a fixed key.
	jwtSecret = bytes.Repeat([]byte("k"), 32)
	os.Exit(m.Run())
}

func signedClaims(t *testing.T, method jwt.SigningMethod, key any, claims jwt.Claims) string {
	t.Helper()
	s, err := jwt.NewWithClaims(method, claims).SignedString(key)
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	return s
}

func validClaims(id string) *Claims {
	return &Claims{RegisteredClaims: jwt.RegisteredClaims{
		ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
		IssuedAt:  jwt.NewNumericDate(time.Now()),
		Issuer:    tokenIssuer,
		ID:        id,
	}}
}

func TestValidateToken_RejectsAlgNone(t *testing.T) {
	ps := &PasswordService{enabled: true}
	tok := signedClaims(t, jwt.SigningMethodNone, jwt.UnsafeAllowNoneSignatureType, validClaims("none-jti"))
	if ps.ValidateToken(tok) {
		t.Fatal("alg=none token must be rejected")
	}
}

func TestValidateToken_RejectsOtherHMACAlg(t *testing.T) {
	ps := &PasswordService{enabled: true}
	// Same key, but HS512 instead of the HS256 we issue.
	tok := signedClaims(t, jwt.SigningMethodHS512, jwtSecret, validClaims("hs512-jti"))
	if ps.ValidateToken(tok) {
		t.Fatal("token signed with an unexpected algorithm must be rejected")
	}
}

func TestValidateToken_RequiresIssuerAndExpiry(t *testing.T) {
	ps := &PasswordService{enabled: true}

	noIss := validClaims("no-iss")
	noIss.Issuer = ""
	if ps.ValidateToken(signedClaims(t, jwt.SigningMethodHS256, jwtSecret, noIss)) {
		t.Fatal("token without our issuer must be rejected")
	}

	noExp := validClaims("no-exp")
	noExp.ExpiresAt = nil
	if ps.ValidateToken(signedClaims(t, jwt.SigningMethodHS256, jwtSecret, noExp)) {
		t.Fatal("token without expiry must be rejected")
	}

	if !ps.ValidateToken(signedClaims(t, jwt.SigningMethodHS256, jwtSecret, validClaims("ok"))) {
		t.Fatal("well-formed HS256 token should validate")
	}
}

func TestRevokeToken_IgnoresForgedSignature(t *testing.T) {
	ps := &PasswordService{enabled: true}
	victim, err := ps.GenerateToken()
	if err != nil {
		t.Fatal(err)
	}
	victimClaims := &Claims{}
	if _, _, err := jwt.NewParser().ParseUnverified(victim, victimClaims); err != nil {
		t.Fatal(err)
	}

	// An attacker who learned the JTI forges a token with a wrong key.
	forged := signedClaims(t, jwt.SigningMethodHS256, []byte("attacker-key-attacker-key-attack"), validClaims(victimClaims.ID))
	RevokeToken(forged)

	if !ps.ValidateToken(victim) {
		t.Fatal("a forged token must not be able to revoke a legitimate session")
	}

	// A correctly signed (even expired) token can still be revoked.
	RevokeToken(victim)
	if ps.ValidateToken(victim) {
		t.Fatal("revoked token should no longer validate")
	}
}

func TestGenerateToken_FailsWithoutSecret(t *testing.T) {
	saved := jwtSecret
	jwtSecret = nil
	defer func() { jwtSecret = saved }()

	ps := &PasswordService{enabled: true}
	if _, err := ps.GenerateToken(); err == nil {
		t.Fatal("GenerateToken must fail closed when no secret is configured")
	}
}
