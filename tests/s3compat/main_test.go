// Package s3compat is a black-box AWS S3 wire-compatibility suite for Beamdrop.
//
// By default TestMain builds the beam binary from the repository root, starts it
// on a free port with a temporary shared directory and database, creates an API
// key through POST /api/v1/keys and points an aws-sdk-go-v2 S3 client at it.
//
// To run against an already running server instead, set:
//
//	BEAMDROP_S3_ENDPOINT=http://127.0.0.1:8080
//	BEAMDROP_S3_ACCESS_KEY=...
//	BEAMDROP_S3_SECRET_KEY=...
//
// Optional: BEAMDROP_BIN=/path/to/beam skips the build step.
package s3compat

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	awshttp "github.com/aws/aws-sdk-go-v2/aws/transport/http"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
)

const region = "us-east-1"

// env holds what the tests need to reach the server under test.
var env struct {
	Endpoint  string
	AccessKey string
	SecretKey string

	// Set only when TestMain started the server itself.
	server *beamServer
}

// beamServer is a locally started beam process.
type beamServer struct {
	bin, sharedDir, dbPath, logPath string
	port                            int
	cmd                             *exec.Cmd
	logFile                         *os.File
}

func TestMain(m *testing.M) {
	os.Exit(run(m))
}

func run(m *testing.M) int {
	if ep := os.Getenv("BEAMDROP_S3_ENDPOINT"); ep != "" {
		env.Endpoint = strings.TrimRight(ep, "/")
		env.AccessKey = os.Getenv("BEAMDROP_S3_ACCESS_KEY")
		env.SecretKey = os.Getenv("BEAMDROP_S3_SECRET_KEY")
		if env.AccessKey == "" || env.SecretKey == "" {
			fmt.Fprintln(os.Stderr, "s3compat: BEAMDROP_S3_ENDPOINT set but BEAMDROP_S3_ACCESS_KEY / BEAMDROP_S3_SECRET_KEY missing")
			return 2
		}
		fmt.Fprintf(os.Stderr, "s3compat: using external server %s\n", env.Endpoint)
		return m.Run()
	}

	tmp, err := os.MkdirTemp("", "beamdrop-s3compat-")
	if err != nil {
		fmt.Fprintln(os.Stderr, "s3compat:", err)
		return 2
	}
	keep := os.Getenv("BEAMDROP_S3_KEEP_TMP") != ""
	defer func() {
		if !keep {
			os.RemoveAll(tmp)
		}
	}()

	bin := os.Getenv("BEAMDROP_BIN")
	if bin == "" {
		bin = filepath.Join(tmp, "beam")
		root, err := repoRoot()
		if err != nil {
			fmt.Fprintln(os.Stderr, "s3compat:", err)
			return 2
		}
		if err := ensureFrontendDist(root); err != nil {
			fmt.Fprintln(os.Stderr, "s3compat:", err)
			return 2
		}
		build := exec.Command("go", "build", "-o", bin, "./cmd/beam")
		build.Dir = root
		build.Stdout, build.Stderr = os.Stderr, os.Stderr
		fmt.Fprintf(os.Stderr, "s3compat: building beam from %s\n", root)
		if err := build.Run(); err != nil {
			fmt.Fprintln(os.Stderr, "s3compat: go build failed:", err)
			return 2
		}
	}

	port, err := freePort()
	if err != nil {
		fmt.Fprintln(os.Stderr, "s3compat:", err)
		return 2
	}
	srv := &beamServer{
		bin:       bin,
		sharedDir: filepath.Join(tmp, "shared"),
		dbPath:    filepath.Join(tmp, "db", "beamdrop.db"),
		logPath:   filepath.Join(tmp, "beam.log"),
		port:      port,
	}
	for _, d := range []string{srv.sharedDir, filepath.Dir(srv.dbPath)} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			fmt.Fprintln(os.Stderr, "s3compat:", err)
			return 2
		}
	}
	if err := srv.start(); err != nil {
		fmt.Fprintln(os.Stderr, "s3compat: starting beam:", err)
		srv.dumpLog()
		return 2
	}
	defer srv.stop()
	env.server = srv
	env.Endpoint = srv.endpoint()

	key, err := createAPIKey(env.Endpoint, keyRequest{Name: "s3compat-admin"})
	if err != nil {
		fmt.Fprintln(os.Stderr, "s3compat: creating API key:", err)
		srv.dumpLog()
		return 2
	}
	env.AccessKey, env.SecretKey = key.AccessKeyID, key.SecretKey
	fmt.Fprintf(os.Stderr, "s3compat: beam running at %s (shared dir %s, log %s)\n", env.Endpoint, srv.sharedDir, srv.logPath)

	code := m.Run()
	if code != 0 {
		fmt.Fprintf(os.Stderr, "s3compat: beam log: %s (set BEAMDROP_S3_KEEP_TMP=1 to keep it)\n", srv.logPath)
	}
	return code
}

func repoRoot() (string, error) {
	wd, err := os.Getwd()
	if err != nil {
		return "", err
	}
	// tests/s3compat -> repo root
	root := filepath.Clean(filepath.Join(wd, "..", ".."))
	if _, err := os.Stat(filepath.Join(root, "cmd", "beam")); err != nil {
		return "", fmt.Errorf("cannot locate repo root from %s: %w", wd, err)
	}
	return root, nil
}

// ensureFrontendDist writes a placeholder static/frontend/dist/index.html when the
// web UI has not been built (the directory is gitignored). The binary embeds it,
// but the S3 gateway never serves it.
func ensureFrontendDist(root string) error {
	dist := filepath.Join(root, "static", "frontend", "dist")
	if _, err := os.Stat(filepath.Join(dist, "index.html")); err == nil {
		return nil
	}
	fmt.Fprintf(os.Stderr, "s3compat: %s missing; writing a placeholder (run `make build-ui` for the real UI)\n", dist)
	if err := os.MkdirAll(dist, 0o755); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dist, "index.html"),
		[]byte("<!doctype html><title>beamdrop</title><p>UI not built (s3compat placeholder)</p>\n"), 0o644)
}

func freePort() (int, error) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port, nil
}

func (s *beamServer) endpoint() string { return fmt.Sprintf("http://127.0.0.1:%d", s.port) }

func (s *beamServer) start() error {
	lf, err := os.OpenFile(s.logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	s.logFile = lf
	s.cmd = exec.Command(s.bin,
		"-dir", s.sharedDir,
		"-db-path", s.dbPath,
		"-port", fmt.Sprint(s.port),
		"-rate-limit", "0", // the suite issues thousands of requests
		"-log-level", "warn",
	)
	// Make sure no BEAMDROP_* from the caller's environment changes the setup.
	s.cmd.Env = filterEnv(os.Environ(), "BEAMDROP_")
	s.cmd.Stdout, s.cmd.Stderr = lf, lf
	if err := s.cmd.Start(); err != nil {
		return err
	}
	return waitReady(s.endpoint(), 30*time.Second)
}

func (s *beamServer) stop() {
	if s.cmd == nil || s.cmd.Process == nil {
		return
	}
	_ = s.cmd.Process.Signal(os.Interrupt)
	done := make(chan struct{})
	go func() { _ = s.cmd.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		_ = s.cmd.Process.Kill()
		<-done
	}
	s.cmd = nil
	if s.logFile != nil {
		s.logFile.Close()
	}
}

// restart stops and starts the server on the same port, dir and database.
func (s *beamServer) restart() error {
	s.stop()
	// Wait for the port to be released.
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		l, err := net.Listen("tcp", fmt.Sprintf(":%d", s.port))
		if err == nil {
			l.Close()
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	return s.start()
}

func (s *beamServer) dumpLog() {
	b, err := os.ReadFile(s.logPath)
	if err != nil {
		return
	}
	if len(b) > 4000 {
		b = b[len(b)-4000:]
	}
	fmt.Fprintf(os.Stderr, "---- beam log (tail) ----\n%s\n-------------------------\n", b)
}

func filterEnv(in []string, prefix string) []string {
	out := in[:0:0]
	for _, kv := range in {
		if !strings.HasPrefix(kv, prefix) {
			out = append(out, kv)
		}
	}
	return out
}

func waitReady(endpoint string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	var last error
	for time.Now().Before(deadline) {
		resp, err := http.Get(endpoint + "/health/ready")
		if err == nil {
			io.Copy(io.Discard, resp.Body)
			resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return nil
			}
			last = fmt.Errorf("/health/ready returned %d", resp.StatusCode)
		} else {
			last = err
		}
		time.Sleep(200 * time.Millisecond)
	}
	return fmt.Errorf("server not ready after %s: %v", timeout, last)
}

// ---- API keys -------------------------------------------------------------

type keyRequest struct {
	Name        string `json:"name"`
	Permissions string `json:"permissions,omitempty"` // "read", "write", "read,write"
	BucketScope string `json:"bucketScope,omitempty"`
}

type keyResponse struct {
	AccessKeyID string `json:"accessKeyId"`
	SecretKey   string `json:"secretKey"`
	Permissions string `json:"permissions"`
	BucketScope string `json:"bucketScope"`
}

// createAPIKey uses the existing JSON management API. With no -p password set the
// session middleware lets it through, and the CSRF middleware exempts requests
// without a session cookie, so a plain JSON POST is enough.
func createAPIKey(endpoint string, req keyRequest) (*keyResponse, error) {
	body, _ := json.Marshal(req)
	resp, err := http.Post(endpoint+"/api/v1/keys", "application/json", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusCreated && resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("POST /api/v1/keys: %d %s", resp.StatusCode, b)
	}
	var k keyResponse
	if err := json.Unmarshal(b, &k); err != nil {
		return nil, fmt.Errorf("decode key response %q: %w", b, err)
	}
	if k.AccessKeyID == "" || k.SecretKey == "" {
		return nil, fmt.Errorf("key response missing credentials: %s", b)
	}
	return &k, nil
}

// mustCreateKey creates an extra key or skips the test when the management API
// is not reachable (e.g. an external server protected by a password).
func mustCreateKey(t *testing.T, req keyRequest) *keyResponse {
	t.Helper()
	if req.Name == "" {
		req.Name = "s3compat-" + randHex(4)
	}
	k, err := createAPIKey(env.Endpoint, req)
	if err != nil {
		if env.server == nil {
			t.Skipf("cannot create extra API keys on external server: %v", err)
		}
		t.Fatalf("create API key: %v", err)
	}
	return k
}

// ---- clients --------------------------------------------------------------

var httpClient = &http.Client{Timeout: 2 * time.Minute}

func newClientWith(t testing.TB, accessKey, secretKey string, optFns ...func(*s3.Options)) *s3.Client {
	t.Helper()
	cfg, err := config.LoadDefaultConfig(context.Background(),
		config.WithRegion(region),
		config.WithCredentialsProvider(credentials.NewStaticCredentialsProvider(accessKey, secretKey, "")),
		config.WithHTTPClient(httpClient),
		// Fail fast and surface the first server answer instead of retrying.
		config.WithRetryMaxAttempts(1),
	)
	if err != nil {
		t.Fatalf("load aws config: %v", err)
	}
	return s3.NewFromConfig(cfg, append([]func(*s3.Options){func(o *s3.Options) {
		o.BaseEndpoint = aws.String(env.Endpoint)
		o.UsePathStyle = true
		// Checksum behaviour is intentionally left at SDK defaults
		// (RequestChecksumCalculation/ResponseChecksumValidation = WhenSupported).
	}}, optFns...)...)
}

var (
	adminOnce   sync.Once
	adminClient *s3.Client
)

// client returns the admin (read,write, unscoped) client.
func client(t testing.TB) *s3.Client {
	t.Helper()
	adminOnce.Do(func() { adminClient = newClientWith(t, env.AccessKey, env.SecretKey) })
	return adminClient
}

func ctx(t testing.TB) context.Context {
	c, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	t.Cleanup(cancel)
	return c
}

// ---- buckets --------------------------------------------------------------

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// bucketName returns a unique, valid bucket name derived from the test name.
func bucketName(t testing.TB) string {
	var sb strings.Builder
	for _, r := range strings.ToLower(t.Name()) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			sb.WriteRune(r)
		default:
			sb.WriteByte('-')
		}
	}
	base := strings.Trim(strings.Join(strings.FieldsFunc(sb.String(), func(r rune) bool { return r == '-' }), "-"), "-")
	base = strings.TrimPrefix(base, "test")
	base = strings.Trim(base, "-")
	suffix := randHex(4)
	max := 63 - len("bd--") - len(suffix)
	if len(base) > max {
		base = strings.Trim(base[:max], "-")
	}
	if base == "" {
		return "bd-" + suffix
	}
	return "bd-" + base + "-" + suffix
}

// newBucket creates a unique bucket and registers cleanup that empties and deletes it.
func newBucket(t *testing.T) string {
	t.Helper()
	name := bucketName(t)
	_, err := client(t).CreateBucket(ctx(t), &s3.CreateBucketInput{Bucket: aws.String(name)})
	if err != nil {
		t.Fatalf("CreateBucket(%s): %s", name, describeErr(err))
	}
	t.Cleanup(func() { destroyBucket(name) })
	return name
}

// destroyBucket is best-effort cleanup.
func destroyBucket(name string) {
	c := adminClient
	if c == nil {
		return
	}
	cx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	if ups, err := c.ListMultipartUploads(cx, &s3.ListMultipartUploadsInput{Bucket: aws.String(name)}); err == nil {
		for _, u := range ups.Uploads {
			_, _ = c.AbortMultipartUpload(cx, &s3.AbortMultipartUploadInput{Bucket: aws.String(name), Key: u.Key, UploadId: u.UploadId})
		}
	}
	p := s3.NewListObjectsV2Paginator(c, &s3.ListObjectsV2Input{Bucket: aws.String(name)})
	for p.HasMorePages() {
		page, err := p.NextPage(cx)
		if err != nil {
			break
		}
		if len(page.Contents) == 0 {
			break
		}
		ids := make([]types.ObjectIdentifier, 0, len(page.Contents))
		for _, o := range page.Contents {
			ids = append(ids, types.ObjectIdentifier{Key: o.Key})
		}
		if _, err := c.DeleteObjects(cx, &s3.DeleteObjectsInput{Bucket: aws.String(name), Delete: &types.Delete{Objects: ids, Quiet: aws.Bool(true)}}); err != nil {
			for _, id := range ids {
				_, _ = c.DeleteObject(cx, &s3.DeleteObjectInput{Bucket: aws.String(name), Key: id.Key})
			}
		}
	}
	_, _ = c.DeleteBucket(cx, &s3.DeleteBucketInput{Bucket: aws.String(name)})
}

// ---- assertions -----------------------------------------------------------

// describeErr renders SDK errors with code and HTTP status.
func describeErr(err error) string {
	if err == nil {
		return "<nil>"
	}
	code, status := errCode(err), errStatus(err)
	return fmt.Sprintf("code=%q status=%d: %v", code, status, err)
}

func errCode(err error) string {
	var ae smithy.APIError
	if errors.As(err, &ae) {
		return ae.ErrorCode()
	}
	return ""
}

func errStatus(err error) int {
	var re *awshttp.ResponseError
	if errors.As(err, &re) {
		return re.HTTPStatusCode()
	}
	return 0
}

// requireErr asserts err is an S3 error with the given code (if non-empty) and HTTP status (if non-zero).
func requireErr(t testing.TB, err error, status int, codes ...string) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error (status %d, code %v), got success", status, codes)
	}
	if status != 0 && errStatus(err) != status {
		t.Fatalf("expected HTTP %d (code %v), got %s", status, codes, describeErr(err))
	}
	if len(codes) == 0 {
		return
	}
	got := errCode(err)
	for _, c := range codes {
		if got == c {
			return
		}
	}
	t.Fatalf("expected error code %v, got %s", codes, describeErr(err))
}

func requireNoErr(t testing.TB, err error, what string) {
	t.Helper()
	if err != nil {
		t.Fatalf("%s: %s", what, describeErr(err))
	}
}

func eq[T comparable](t testing.TB, what string, got, want T) {
	t.Helper()
	if got != want {
		t.Fatalf("%s: got %v, want %v", what, got, want)
	}
}

func str(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func i64(p *int64) int64 {
	if p == nil {
		return -1
	}
	return *p
}

// putString uploads a small object and fails the test on error.
func putString(t testing.TB, bucket, key, body string) *s3.PutObjectOutput {
	t.Helper()
	out, err := client(t).PutObject(ctx(t), &s3.PutObjectInput{
		Bucket: aws.String(bucket), Key: aws.String(key), Body: strings.NewReader(body),
	})
	requireNoErr(t, err, fmt.Sprintf("PutObject(%s/%s)", bucket, key))
	return out
}

func getString(t testing.TB, bucket, key string) string {
	t.Helper()
	out, err := client(t).GetObject(ctx(t), &s3.GetObjectInput{Bucket: aws.String(bucket), Key: aws.String(key)})
	requireNoErr(t, err, fmt.Sprintf("GetObject(%s/%s)", bucket, key))
	defer out.Body.Close()
	b, err := io.ReadAll(out.Body)
	requireNoErr(t, err, "read body")
	return string(b)
}
