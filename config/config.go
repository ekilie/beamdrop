package config

import (
	"log"
	"os"
	"path/filepath"
	"time"
)

const (
	PORT = 7777

	ConfigDirName = ".beamdrop"

	// MaxUploadSize defines the default maximum upload file size (5GB).
	// It can be overridden with -max-upload-size or BEAMDROP_MAX_UPLOAD_SIZE.
	MaxUploadSize int64 = 5000 * 1024 * 1024

	// MultipartFormMaxMemory is how much of a multipart body is buffered in
	// RAM while parsing; larger parts spill to temporary files on disk. It is
	// not an upload size limit (see MaxUploadSize). Keeping it small stops a
	// handful of concurrent uploads from exhausting server memory.
	MultipartFormMaxMemory int64 = 32 << 20 // 32 MiB
)

// These are set via -ldflags at build time
var (
	VERSION   = "0.0.1"
	Commit    = "unknown"
	BuildDate = "unknown"
)

var (
	DBName = "beamdrop.db"
	DBPath string
	// AllowedMIMETypes defines the allowed MIME types for uploads
	// Empty list means all types are allowed
	AllowedMIMETypes = []string{
		// Images
		"image/jpeg", "image/png", "image/gif", "image/webp", "image/svg+xml", "image/bmp",
		// Documents
		"application/pdf", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		"application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
		"application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
		"text/plain", "text/csv", "text/html", "text/css", "text/javascript",
		// Archives
		"application/zip", "application/x-rar-compressed", "application/x-7z-compressed",
		"application/x-tar", "application/gzip",
		// Audio
		"audio/mpeg", "audio/wav", "audio/ogg", "audio/mp4", "audio/webm", "audio/flac",
		// Video
		"video/mp4", "video/mpeg", "video/webm", "video/ogg", "video/x-msvideo", "video/quicktime",
		// Code
		"application/json", "application/xml", "application/javascript",
		// Other
		"application/octet-stream",
	}
)

type Config struct {
	PORT int
}

type Flags struct {
	SharedDir          string
	QR                 bool
	Port               int
	Help               bool
	Password           string
	TLSCert            string
	TLSKey             string
	AllowedOrigins     string        // Comma-separated list of allowed CORS origins
	APIAuth            bool          // Enable API key authentication for S3-like API
	LogLevel           string        // "debug", "info", "warn", "error" (default "info")
	RateLimit          int           // General rate limit in requests/min (0 = disabled)
	ShutdownTimeout    time.Duration // Graceful shutdown timeout (default 30s)
	DBPath             string        // Path to database file (default: <sharedDir>/.beamdrop/beamdrop.db)
	MaxStorage         int64         // Maximum total storage in bytes (0 = unlimited)
	MaxUploadSize      int64         // Default maximum upload size in bytes (0 = use default)
	TrustedProxies     string        // Comma-separated list of trusted proxy IPs/CIDRs
	JWTSecret          string        // Explicit JWT signing secret (min 32 bytes; empty = auto-generate and persist)
	DisableCSP         bool          // Skip setting Content-Security-Policy header
	DisableCSRF        bool          // Skip CSRF token validation
	DisableSystemStats bool          // Hide server disk/memory/CPU stats from the usage dashboard
	// WebhookAllowPrivate permits webhook targets on loopback/private/link-local
	// addresses (blocked by default to prevent SSRF).
	WebhookAllowPrivate bool
}

func GetConfig() Config {
	return Config{
		PORT: PORT,
	}
}

// InitDataDir sets DBPath to <sharedDir>/.beamdrop/beamdrop.db and ensures
// the directory exists. Must be called after flags are parsed.
func InitDataDir(sharedDir string) {
	dataDir := filepath.Join(sharedDir, ConfigDirName)
	if err := os.MkdirAll(dataDir, 0755); err != nil {
		log.Fatalf("failed to create data directory %s: %v", dataDir, err)
	}
	DBPath = filepath.Join(dataDir, DBName)
}

// CreateTrashBin creates the trash bin directory if it doesn't exist
// inside the sharedDir
func CreateTrashBin(sharedDir string) error {
	trashBinDir := filepath.Join(sharedDir, ".beamdrop_trash")
	if err := os.MkdirAll(trashBinDir, 0755); err != nil {
		return err
	}
	return nil
}
