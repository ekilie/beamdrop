package s3

import (
	"encoding/xml"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/ekilie/beamdrop/pkg/reqctx"
	"github.com/ekilie/beamdrop/pkg/sigv4"
	"github.com/ekilie/beamdrop/pkg/storage"
)

// apiError is an S3 error response.
type apiError struct {
	Code    string
	Message string
	Status  int

	// Optional extra elements echoed in the XML body.
	extra []xmlField
	// retryAfter sets a Retry-After header when > 0.
	retryAfter time.Duration
	// contentRange is set on InvalidRange (Content-Range: bytes */size).
	contentRange string
}

type xmlField struct {
	XMLName xml.Name
	Value   string `xml:",chardata"`
}

func (e *apiError) Error() string { return e.Code + ": " + e.Message }

func newError(code string, status int, msg string) *apiError {
	return &apiError{Code: code, Message: msg, Status: status}
}

func (e *apiError) with(name, value string) *apiError {
	c := *e
	c.extra = append(append([]xmlField(nil), e.extra...), xmlField{XMLName: xml.Name{Local: name}, Value: value})
	return &c
}

func (e *apiError) withMessage(msg string) *apiError {
	c := *e
	c.Message = msg
	return &c
}

// Common S3 errors.
var (
	errAccessDenied        = newError("AccessDenied", http.StatusForbidden, "Access Denied")
	errBadDigest           = newError("BadDigest", http.StatusBadRequest, "The Content-MD5 or checksum value that you specified did not match what the server received.")
	errBucketExists        = newError("BucketAlreadyOwnedByYou", http.StatusConflict, "Your previous request to create the named bucket succeeded and you already own it.")
	errBucketNotEmpty      = newError("BucketNotEmpty", http.StatusConflict, "The bucket you tried to delete is not empty")
	errEntityTooLarge      = newError("EntityTooLarge", http.StatusBadRequest, "Your proposed upload exceeds the maximum allowed object size.")
	errEntityTooSmall      = newError("EntityTooSmall", http.StatusBadRequest, "Your proposed upload is smaller than the minimum allowed object size.")
	errIncompleteBody      = newError("IncompleteBody", http.StatusBadRequest, "You did not provide the number of bytes specified by the Content-Length HTTP header.")
	errInternal            = newError("InternalError", http.StatusInternalServerError, "We encountered an internal error. Please try again.")
	errInvalidArgument     = newError("InvalidArgument", http.StatusBadRequest, "Invalid Argument")
	errInvalidBucketName   = newError("InvalidBucketName", http.StatusBadRequest, "The specified bucket is not valid.")
	errInvalidPart         = newError("InvalidPart", http.StatusBadRequest, "One or more of the specified parts could not be found.  The part may not have been uploaded, or the specified entity tag may not match the part's entity tag.")
	errInvalidPartOrder    = newError("InvalidPartOrder", http.StatusBadRequest, "The list of parts was not in ascending order. Parts must be ordered by part number.")
	errInvalidRange        = newError("InvalidRange", http.StatusRequestedRangeNotSatisfiable, "The requested range is not satisfiable")
	errInvalidRequest      = newError("InvalidRequest", http.StatusBadRequest, "Invalid Request")
	errInvalidStorageClass = newError("InvalidStorageClass", http.StatusBadRequest, "The storage class you specified is not valid")
	errKeyTooLong          = newError("KeyTooLongError", http.StatusBadRequest, "Your key is too long")
	errMalformedXML        = newError("MalformedXML", http.StatusBadRequest, "The XML you provided was not well-formed or did not validate against our published schema")
	errMetadataTooLarge    = newError("MetadataTooLarge", http.StatusBadRequest, "Your metadata headers exceed the maximum allowed metadata size.")
	errMethodNotAllowed    = newError("MethodNotAllowed", http.StatusMethodNotAllowed, "The specified method is not allowed against this resource.")
	errNoSuchBucket        = newError("NoSuchBucket", http.StatusNotFound, "The specified bucket does not exist")
	errNoSuchKey           = newError("NoSuchKey", http.StatusNotFound, "The specified key does not exist.")
	errNoSuchUpload        = newError("NoSuchUpload", http.StatusNotFound, "The specified upload does not exist. The upload ID may be invalid, or the upload may have been aborted or completed.")
	errNotImplemented      = newError("NotImplemented", http.StatusNotImplemented, "A header or query you provided implies functionality that is not implemented.")
	errPreconditionFailed  = newError("PreconditionFailed", http.StatusPreconditionFailed, "At least one of the pre-conditions you specified did not hold")
	errSlowDown            = newError("SlowDown", http.StatusServiceUnavailable, "Please reduce your request rate.")
	errStorageFull         = newError("StorageFull", http.StatusInsufficientStorage, "The server's storage quota has been reached.")
	errCopyToSelf          = newError("InvalidRequest", http.StatusBadRequest, "This copy request is illegal because it is trying to copy an object to itself without changing the object's metadata, storage class, website redirect location or encryption attributes.")
	errKeyConflict         = newError("InvalidRequest", http.StatusConflict, "The object key conflicts with an existing object: a key cannot be both an object and a prefix of another object's path on this server.")
	errMarkerHasContent    = newError("InvalidRequest", http.StatusBadRequest, "Keys ending in '/' can only hold empty objects on this server.")
	errInvalidKey          = newError("InvalidArgument", http.StatusBadRequest, "The specified key is not supported by this server.")
	errInvalidPartNumber   = newError("InvalidArgument", http.StatusBadRequest, "Part number must be an integer between 1 and 10000, inclusive")
	errBadChecksumAlgo     = newError("InvalidRequest", http.StatusBadRequest, "Checksum algorithm provided is unsupported. Please try again with any of the valid types: [CRC32, CRC32C, CRC64NVME, SHA1, SHA256]")
	errMissingLength       = newError("MissingContentLength", http.StatusLengthRequired, "You must provide the Content-Length HTTP header.")
	errInvalidVersionID    = newError("InvalidArgument", http.StatusBadRequest, "Invalid version id specified")
)

// toAPIError maps storage / sigv4 / gateway errors to S3 errors. Unknown
// errors become InternalError (and are logged by the caller).
func toAPIError(err error) (*apiError, bool) {
	var ae *apiError
	if errors.As(err, &ae) {
		return ae, true
	}
	var se *sigv4.Error
	if errors.As(err, &se) {
		var mbe *http.MaxBytesError
		if errors.As(se, &mbe) {
			return errEntityTooLarge, true
		}
		if se.Code == sigv4.CodeInternalError {
			return nil, false
		}
		out := &apiError{Code: se.Code, Message: se.Message, Status: se.Status}
		if out.Status == 0 {
			out.Status = http.StatusBadRequest
		}
		if se.Code == sigv4.CodeSignatureDoesNotMatch {
			if se.StringToSign != "" {
				out = out.with("StringToSign", se.StringToSign)
			}
			if se.CanonicalRequest != "" {
				out = out.with("CanonicalRequest", se.CanonicalRequest)
			}
		}
		return out, true
	}
	switch {
	case errors.Is(err, storage.ErrBucketNotFound):
		return errNoSuchBucket, true
	case errors.Is(err, storage.ErrObjectNotFound):
		return errNoSuchKey, true
	case errors.Is(err, storage.ErrInvalidBucketName):
		return errInvalidBucketName, true
	case errors.Is(err, storage.ErrBucketNotEmpty):
		return errBucketNotEmpty, true
	case errors.Is(err, storage.ErrBucketExists):
		return errBucketExists, true
	case errors.Is(err, storage.ErrKeyTooLong):
		return errKeyTooLong, true
	case errors.Is(err, storage.ErrInvalidKey), errors.Is(err, storage.ErrPathEscape):
		return errInvalidKey, true
	case errors.Is(err, storage.ErrKeyConflict):
		return errKeyConflict, true
	case errors.Is(err, storage.ErrMarkerHasContent):
		return errMarkerHasContent, true
	case errors.Is(err, storage.ErrCopyToSelf):
		return errCopyToSelf, true
	case errors.Is(err, storage.ErrBadDigest):
		return errBadDigest, true
	case errors.Is(err, storage.ErrInvalidChecksumAlgorithm):
		return errBadChecksumAlgo, true
	case errors.Is(err, storage.ErrNoSuchUpload):
		return errNoSuchUpload, true
	case errors.Is(err, storage.ErrInvalidPart):
		return errInvalidPart, true
	case errors.Is(err, storage.ErrInvalidPartOrder):
		return errInvalidPartOrder, true
	case errors.Is(err, storage.ErrEntityTooSmall):
		return errEntityTooSmall, true
	case errors.Is(err, storage.ErrInvalidPartNumber):
		return errInvalidPartNumber, true
	case errors.Is(err, storage.ErrInvalidRange):
		return errInvalidRange, true
	case errors.Is(err, storage.ErrLockTimeout), errors.Is(err, storage.ErrDeadlock):
		return errSlowDown.withMessage("The object is busy; please retry."), true
	}
	return nil, false
}

// errorResponse is the S3 XML error body.
type errorResponse struct {
	XMLName   xml.Name `xml:"Error"`
	Code      string   `xml:"Code"`
	Message   string   `xml:"Message"`
	Extra     []xmlField
	Resource  string `xml:"Resource,omitempty"`
	RequestID string `xml:"RequestId"`
	HostID    string `xml:"HostId,omitempty"`
}

// writeError writes err as an S3 XML error. Internal errors are logged and
// reported as InternalError without their text.
func writeError(w http.ResponseWriter, r *http.Request, err error) {
	ae, ok := toAPIError(err)
	if !ok {
		slog.Error("s3: internal error", "method", r.Method, "path", r.URL.Path,
			"request_id", reqctx.GetRequestID(r.Context()), "error", err)
		ae = errInternal
	} else if ae.Status >= 500 {
		slog.Debug("s3: request failed", "code", ae.Code, "path", r.URL.Path, "error", err)
	}
	h := w.Header()
	if ae.retryAfter > 0 {
		h.Set("Retry-After", strconv.Itoa(int(ae.retryAfter.Seconds()+0.999)))
	}
	if ae.contentRange != "" {
		h.Set("Content-Range", ae.contentRange)
	}
	// Never let object headers set earlier leak into an error response.
	h.Del("ETag")
	h.Del("Last-Modified")
	h.Del("Content-Length")
	if r.Method == http.MethodHead {
		w.WriteHeader(ae.Status)
		return
	}
	body := errorResponse{
		Code:      ae.Code,
		Message:   ae.Message,
		Extra:     ae.extra,
		Resource:  r.URL.Path,
		RequestID: reqctx.GetRequestID(r.Context()),
		HostID:    h.Get("X-Amz-Id-2"),
	}
	writeXML(w, ae.Status, body)
}
