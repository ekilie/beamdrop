package handlers

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/ekilie/beamdrop/pkg/db"
)

type ShareableLinkHandler struct {
	sharedDir string
}

func NewShareableLinkHandler(sharedDir string) *ShareableLinkHandler {
	return &ShareableLinkHandler{sharedDir: sharedDir}
}

// CreateShareableLinkRequest represents the request to create a shareable link
type CreateShareableLinkRequest struct {
	Path      string `json:"path"`
	Password  string `json:"password,omitempty"`
	ExpiresIn *int64 `json:"expiresIn,omitempty"` // Duration in seconds
}

// CreateShareableLinkResponse represents the response after creating a shareable link
type CreateShareableLinkResponse struct {
	Token       string     `json:"token"`
	URL         string     `json:"url"`
	DownloadURL string     `json:"downloadUrl"`
	Path        string     `json:"path"`
	ExpiresAt   *time.Time `json:"expiresAt,omitempty"`
	CreatedAt   time.Time  `json:"createdAt"`
}

// ShareableLinkInfo represents link information without sensitive data
type ShareableLinkInfo struct {
	ID          uint       `json:"id"`
	Path        string     `json:"path"`
	Token       string     `json:"token"`
	HasPassword bool       `json:"hasPassword"`
	ExpiresAt   *time.Time `json:"expiresAt,omitempty"`
	AccessCount int        `json:"accessCount"`
	CreatedAt   time.Time  `json:"createdAt"`
	IsDir       bool       `json:"isDir"`
}

// ValidateLinkRequest represents the request to validate a link with password
type ValidateLinkRequest struct {
	Password string `json:"password,omitempty"`
}

// Create handles POST requests to create a new shareable link
func (h *ShareableLinkHandler) Create(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		sendJSONError(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	var req CreateShareableLinkRequest
	if err := decodeJSONBody(w, r, &req, maxJSONBodyBytes); err != nil {
		sendJSONError(w, "Invalid request body", http.StatusBadRequest)
		return
	}

	if req.Path == "" {
		sendJSONError(w, "Path is required", http.StatusBadRequest)
		return
	}

	// Confine the path to the shared directory and refuse internal state:
	// a share link is served publicly, so "../../etc" or ".beamdrop" here
	// would expose arbitrary host files or the JWT secret / database.
	if IsSensitiveRequestPath(req.Path) {
		sendJSONError(w, "Operation on system files is not allowed", http.StatusForbidden)
		return
	}
	fullPath, err := ResolvePath(h.sharedDir, req.Path)
	if err != nil || IsSensitivePath(h.sharedDir, fullPath) {
		sendJSONError(w, "Invalid path", http.StatusBadRequest)
		return
	}
	if _, err := os.Stat(fullPath); os.IsNotExist(err) {
		sendJSONError(w, "Path does not exist", http.StatusNotFound)
		return
	}

	var expiresIn *time.Duration
	if req.ExpiresIn != nil && *req.ExpiresIn > 0 {
		duration := time.Duration(*req.ExpiresIn) * time.Second
		expiresIn = &duration
	}

	link, err := db.CreateShareableLink(req.Path, req.Password, expiresIn)
	if err != nil {
		slog.Error("Failed to create shareable link", "error", err)
		sendJSONError(w, "Failed to create shareable link", http.StatusInternalServerError)
		return
	}

	// Construct the shareable URL and download URL
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	shareURL := fmt.Sprintf("%s://%s/share/%s", scheme, r.Host, link.Token)
	downloadURL := fmt.Sprintf("%s://%s/api/shares/download/%s", scheme, r.Host, link.Token)

	response := CreateShareableLinkResponse{
		Token:       link.Token,
		URL:         shareURL,
		DownloadURL: downloadURL,
		Path:        link.Path,
		ExpiresAt:   link.ExpiresAt,
		CreatedAt:   link.CreatedAt,
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	json.NewEncoder(w).Encode(response)
	slog.Info("Shareable link created", "path", req.Path)
}

// List handles GET requests to list all shareable links
func (h *ShareableLinkHandler) List(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		sendJSONError(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	links, err := db.ListShareableLinks()
	if err != nil {
		slog.Error("Failed to list shareable links", "error", err)
		sendJSONError(w, "Failed to retrieve shareable links", http.StatusInternalServerError)
		return
	}

	// Convert to response format (hide sensitive data)
	var response []ShareableLinkInfo
	for _, link := range links {
		isDir := false
		if fullPath, err := ResolvePath(h.sharedDir, link.Path); err == nil {
			info, statErr := os.Stat(fullPath)
			isDir = statErr == nil && info.IsDir()
		}
		response = append(response, ShareableLinkInfo{
			ID:          link.ID,
			Path:        link.Path,
			Token:       link.Token,
			HasPassword: link.PasswordHash != "",
			ExpiresAt:   link.ExpiresAt,
			AccessCount: link.AccessCount,
			CreatedAt:   link.CreatedAt,
			IsDir:       isDir,
		})
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(response)
}

// Delete handles DELETE requests to remove a shareable link
func (h *ShareableLinkHandler) Delete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		sendJSONError(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	token := r.URL.Query().Get("token")
	if token == "" {
		sendJSONError(w, "Token is required", http.StatusBadRequest)
		return
	}

	if err := db.DeleteShareableLink(token); err != nil {
		slog.Error("Failed to delete shareable link", "error", err)
		sendJSONError(w, "Shareable link not found", http.StatusNotFound)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	json.NewEncoder(w).Encode(map[string]string{"message": "Shareable link deleted successfully"})
	slog.Info("Shareable link deleted", "token", token)
}

// Access handles GET requests to access a file/folder via shareable link (public API endpoint)
func (h *ShareableLinkHandler) Access(w http.ResponseWriter, r *http.Request) {
	// Extract token from URL path: /api/shares/access/<token>
	token := strings.TrimPrefix(r.URL.Path, "/api/shares/access/")
	if token == "" {
		sendJSONError(w, "Invalid share URL", http.StatusBadRequest)
		return
	}

	// Get the shareable link
	link, err := db.GetShareableLinkByToken(token)
	if err != nil {
		slog.Error("Error accessing shareable link", "error", err)
		sendJSONError(w, "Invalid or expired link", http.StatusNotFound)
		return
	}
	if link == nil {
		sendJSONError(w, "Link not found", http.StatusNotFound)
		return
	}

	// Handle password-protected links
	if link.PasswordHash != "" {
		var password string

		// Accept password via header or POST body only (not query string to avoid logging)
		password = r.Header.Get("X-Share-Password")

		if password == "" && r.Method == http.MethodPost {
			var req ValidateLinkRequest
			if err := decodeJSONBody(w, r, &req, maxJSONBodyBytes); err == nil {
				password = req.Password
			}
		}

		if password == "" {
			// Return info that password is required
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			json.NewEncoder(w).Encode(map[string]any{
				"requiresPassword": true,
				"path":             link.Path,
			})
			return
		}

		if !db.ValidateLinkPassword(link, password) {
			sendJSONError(w, "Invalid password", http.StatusUnauthorized)
			return
		}
	}

	// Increment access count
	if err := db.IncrementAccessCount(token); err != nil {
		slog.Error("Failed to increment access count", "error", err)
	}

	// Serve the file or directory
	basePath, err := ResolvePath(h.sharedDir, link.Path)
	if err == nil && IsSensitivePath(h.sharedDir, basePath) {
		err = errPathTraversal
	}
	if err != nil {
		slog.Error("Invalid share path", "path", link.Path, "error", err)
		sendJSONError(w, "File or folder not found", http.StatusNotFound)
		return
	}

	// Allow downloading a specific entry inside a shared directory.
	requestedPath := link.Path
	fullPath := basePath
	if fileParam := strings.TrimSpace(r.URL.Query().Get("file")); fileParam != "" {
		childPath, err := ResolvePath(h.sharedDir, fileParam)
		if err != nil || !isPathWithin(basePath, childPath) || IsSensitivePath(h.sharedDir, childPath) {
			slog.Warn("Refusing out-of-share file path", "path", fileParam)
			sendJSONError(w, "Invalid file path", http.StatusBadRequest)
			return
		}
		requestedPath = fileParam
		fullPath = childPath
	}

	fileInfo, err := os.Stat(fullPath)
	if err != nil {
		slog.Error("Failed to stat path", "error", err)
		sendJSONError(w, "File or folder not found", http.StatusNotFound)
		return
	}

	if fileInfo.IsDir() {
		// Download the whole directory as a ZIP archive.
		if r.URL.Query().Get("mode") == "download" {
			n, err := streamDirectoryAsZIP(w, fullPath, requestedPath)
			if err != nil {
				slog.Error("Failed to stream shared directory as ZIP", "path", requestedPath, "error", err)
				sendJSONError(w, "Failed to create ZIP", http.StatusInternalServerError)
				return
			}
			recordDownloadMetrics(n)
			slog.Info("Shared directory downloaded as ZIP", "token", token, "path", requestedPath)
			return
		}

		// For directories, return file listing
		files, err := os.ReadDir(fullPath)
		if err != nil {
			slog.Error("Failed to read directory", "error", err)
			sendJSONError(w, "Failed to read directory", http.StatusInternalServerError)
			return
		}

		var fileList []File
		for _, f := range files {
			if IsSensitiveName(f.Name()) {
				continue
			}
			info, err := f.Info()
			if err != nil {
				continue
			}
			fileList = append(fileList, File{
				Name:    info.Name(),
				IsDir:   info.IsDir(),
				Size:    FormatFileSize(info.Size()),
				ModTime: FormatModTime(info.ModTime().Format(time.RFC3339)),
				Path:    filepath.Join(link.Path, info.Name()),
			})
		}

		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"path":  link.Path,
			"files": fileList,
			"isDir": true,
		})
	} else {
		mode := r.URL.Query().Get("mode")

		switch mode {
		case "download":
			// Force download with attachment header
			serveUserFile(w, r, fullPath, true)
		case "inline":
			// Serve file inline for preview embedding (sandboxed: uploaded
			// HTML/SVG must not run script in the application origin).
			serveUserFile(w, r, fullPath, false)
		default:
			// Default: return file metadata as JSON for the preview page
			contentType := detectContentType(fullPath)
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(map[string]any{
				"path":        requestedPath,
				"name":        filepath.Base(requestedPath),
				"size":        FormatFileSize(fileInfo.Size()),
				"sizeBytes":   fileInfo.Size(),
				"contentType": contentType,
				"isDir":       false,
				"isFile":      true,
			})
		}
	}

	slog.Info("Shareable link accessed", "token", token, "path", link.Path)
}

// DownloadRaw serves the raw file data as a download for a shareable link token
func (h *ShareableLinkHandler) DownloadRaw(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		sendJSONError(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}

	// Extract token from URL path: /api/shares/download/<token>
	token := strings.TrimPrefix(r.URL.Path, "/api/shares/download/")
	if token == "" {
		sendJSONError(w, "Missing token", http.StatusBadRequest)
		return
	}

	// Get the shareable link
	link, err := db.GetShareableLinkByToken(token)
	if err != nil {
		slog.Error("Error accessing shareable link", "error", err)
		sendJSONError(w, "Invalid or expired link", http.StatusNotFound)
		return
	}
	if link == nil {
		sendJSONError(w, "Link not found", http.StatusNotFound)
		return
	}

	// Handle password-protected links
	if link.PasswordHash != "" {
		password := r.Header.Get("X-Share-Password")
		if password == "" {
			password = r.URL.Query().Get("pwd")
		}
		if password == "" {
			sendJSONError(w, "Password required", http.StatusUnauthorized)
			return
		}
		if !db.ValidateLinkPassword(link, password) {
			sendJSONError(w, "Invalid password", http.StatusUnauthorized)
			return
		}
	}

	// Resolve the full path (confined to the shared directory)
	fullPath, err := ResolvePath(h.sharedDir, link.Path)
	if err != nil || IsSensitivePath(h.sharedDir, fullPath) {
		slog.Warn("Refusing share download outside the shared directory", "token", token)
		sendJSONError(w, "File not found", http.StatusNotFound)
		return
	}

	fileInfo, err := os.Stat(fullPath)
	if err != nil {
		slog.Error("Failed to stat path", "error", err)
		sendJSONError(w, "File not found", http.StatusNotFound)
		return
	}
	if fileInfo.IsDir() {
		// Increment access count
		if err := db.IncrementAccessCount(token); err != nil {
			slog.Error("Failed to increment access count", "error", err)
		}

		n, err := streamDirectoryAsZIP(w, fullPath, link.Path)
		if err != nil {
			slog.Error("Failed to stream shared directory as ZIP", "path", link.Path, "error", err)
			return
		}
		recordDownloadMetrics(n)

		slog.Info("Shareable link downloaded as ZIP", "token", token, "path", link.Path)
		return
	}

	// Increment access count
	if err := db.IncrementAccessCount(token); err != nil {
		slog.Error("Failed to increment access count", "error", err)
	}

	// Serve the file as a download
	serveUserFile(w, r, fullPath, true)

	slog.Info("Shareable link downloaded", "token", token, "path", link.Path)
}

// detectContentType determines the MIME type of a file based on extension
func detectContentType(filePath string) string {
	ext := strings.ToLower(filepath.Ext(filePath))
	switch ext {
	// Images
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".png":
		return "image/png"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".svg":
		return "image/svg+xml"
	case ".bmp":
		return "image/bmp"
	case ".ico":
		return "image/x-icon"
	// Videos
	case ".mp4":
		return "video/mp4"
	case ".webm":
		return "video/webm"
	case ".ogg", ".ogv":
		return "video/ogg"
	case ".mov":
		return "video/quicktime"
	// Audio
	case ".mp3":
		return "audio/mpeg"
	case ".wav":
		return "audio/wav"
	case ".flac":
		return "audio/flac"
	case ".aac":
		return "audio/aac"
	case ".oga":
		return "audio/ogg"
	// Documents
	case ".pdf":
		return "application/pdf"
	// Text
	case ".txt":
		return "text/plain"
	case ".html", ".htm":
		return "text/html"
	case ".css":
		return "text/css"
	case ".js":
		return "text/javascript"
	case ".json":
		return "application/json"
	case ".xml":
		return "text/xml"
	case ".md":
		return "text/markdown"
	default:
		return "application/octet-stream"
	}
}
