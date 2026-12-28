package sigv4

import (
	"bufio"
	"bytes"
	"crypto/hmac"
	"crypto/md5"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"hash"
	"io"
	"net/http"
	"strconv"
	"strings"
)

const (
	// maxLineLen bounds aws-chunked chunk-header and trailer lines.
	maxLineLen = 4096
	// maxTrailers bounds the number of trailer lines.
	maxTrailers = 16
)

type checksumState struct {
	h        hash.Hash
	expected string // base64 from the header ("" if none)
	trailer  bool   // announced in x-amz-trailer
	got      string // base64 from the trailer
	gotSeen  bool
}

// BodyReader yields the decoded request payload and verifies it while
// streaming. Data is returned before a chunk's signature or the final
// digest is verified, so callers MUST discard everything they wrote if Read
// returns any error other than io.EOF. All such errors are *Error.
type BodyReader struct {
	src      io.ReadCloser
	br       *bufio.Reader
	chunked  bool
	trailer  bool // trailer-carrying streaming mode
	signed   bool // chunk signatures present
	verify   bool // chunk signatures can be verified (have signing key)
	inChunk  bool
	remain   int64
	decoded  int64
	declared int64 // x-amz-decoded-content-length (streaming) or Content-Length; -1 unknown
	done     bool
	err      error

	sha         hash.Hash // plain hex sha256 payload
	expectedSHA []byte

	md5         hash.Hash
	expectedMD5 []byte

	sums  map[string]*checksumState
	order []string

	// chunk signature chain
	key      []byte
	amzDate  string
	scope    string
	prevSig  string
	chunkSig string
	chunkSHA hash.Hash

	results map[string]string
}

// Body returns a reader for the decoded payload of r, as authenticated by res
// (from Verify). res may be nil when authentication is disabled; the payload
// hash then comes from the x-amz-content-sha256 header and chunk signatures
// are parsed but not verified. lookup is accepted for interface stability and
// is currently unused (the signing key is carried in res).
func Body(r *http.Request, res *Result, lookup CredentialLookup) (*BodyReader, error) {
	_ = lookup
	src := r.Body
	if src == nil {
		src = http.NoBody
	}
	ph := ""
	if res != nil {
		ph = res.PayloadHash
	} else {
		ph = r.Header.Get("X-Amz-Content-Sha256")
	}
	if ph == "" {
		ph = UnsignedPayload
	}

	b := &BodyReader{src: src, declared: r.ContentLength, sums: map[string]*checksumState{}}
	if r.ContentLength < 0 {
		b.declared = -1
	}

	switch ph {
	case UnsignedPayload:
	case StreamingPayload, StreamingPayloadTrailer, StreamingUnsignedPayloadTrailer:
		b.chunked = true
		b.br = bufio.NewReaderSize(src, 32*1024)
		b.trailer = ph != StreamingPayload
		b.signed = ph != StreamingUnsignedPayloadTrailer
		b.declared = -1
		if v := r.Header.Get("X-Amz-Decoded-Content-Length"); v != "" {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil || n < 0 {
				return nil, newErr(CodeInvalidArgument, http.StatusBadRequest, "Invalid x-amz-decoded-content-length")
			}
			b.declared = n
		}
		if b.signed && res != nil && res.signingKey != nil {
			b.verify = true
			b.key = res.signingKey
			b.amzDate = res.amzDate
			b.scope = res.scope
			b.prevSig = res.Signature
			b.chunkSHA = sha256.New()
		}
	default:
		if !isHex(ph, 64) {
			return nil, newErr(CodeInvalidArgument, http.StatusBadRequest,
				"x-amz-content-sha256 must be UNSIGNED-PAYLOAD, a STREAMING-* value, or a valid sha256 value.")
		}
		exp, _ := hex.DecodeString(ph)
		b.sha = sha256.New()
		b.expectedSHA = exp
	}

	if v := r.Header.Get("Content-MD5"); v != "" {
		d, err := base64.StdEncoding.DecodeString(strings.TrimSpace(v))
		if err != nil || len(d) != md5.Size {
			return nil, newErr(CodeInvalidDigest, http.StatusBadRequest, "The Content-MD5 you specified was invalid.")
		}
		b.md5 = md5.New()
		b.expectedMD5 = d
	}

	add := func(algo string) *checksumState {
		if s, ok := b.sums[algo]; ok {
			return s
		}
		s := &checksumState{h: NewChecksumHash(algo)}
		b.sums[algo] = s
		b.order = append(b.order, algo)
		return s
	}
	for _, algo := range ChecksumAlgorithms {
		v := r.Header.Get("X-Amz-Checksum-" + algo)
		if v == "" {
			continue
		}
		if !validChecksumValue(algo, v) {
			return nil, newErr(CodeInvalidRequest, http.StatusBadRequest,
				"Value for x-amz-checksum-%s header is invalid.", algo)
		}
		add(algo).expected = strings.TrimSpace(v)
	}
	for _, h := range []string{"X-Amz-Checksum-Algorithm", "X-Amz-Sdk-Checksum-Algorithm"} {
		if v := strings.ToLower(strings.TrimSpace(r.Header.Get(h))); v != "" {
			if NewChecksumHash(v) == nil {
				return nil, newErr(CodeInvalidRequest, http.StatusBadRequest,
					"Checksum algorithm provided is unsupported. Please try again with any of the valid types: [CRC32, CRC32C, CRC64NVME, SHA1, SHA256]")
			}
			add(v)
		}
	}
	if v := r.Header.Get("X-Amz-Trailer"); v != "" {
		if !b.trailer {
			return nil, newErr(CodeInvalidRequest, http.StatusBadRequest,
				"The x-amz-trailer header requires a STREAMING-*-TRAILER x-amz-content-sha256 value.")
		}
		for _, name := range strings.Split(v, ",") {
			name = strings.ToLower(strings.TrimSpace(name))
			if name == "" {
				continue
			}
			algo, ok := strings.CutPrefix(name, "x-amz-checksum-")
			if !ok || NewChecksumHash(algo) == nil {
				return nil, newErr(CodeInvalidRequest, http.StatusBadRequest,
					"The value specified in the x-amz-trailer header is not supported")
			}
			add(algo).trailer = true
		}
	}
	return b, nil
}

func validChecksumValue(algo, v string) bool {
	d, err := base64.StdEncoding.DecodeString(strings.TrimSpace(v))
	return err == nil && len(d) == checksumSize(algo)
}

// DecodedLength returns the decoded payload length if known (from
// x-amz-decoded-content-length for aws-chunked bodies, else Content-Length), or -1.
func (b *BodyReader) DecodedLength() int64 { return b.declared }

// Checksums returns the computed checksums (algorithm -> base64) for every
// algorithm that was requested via x-amz-checksum-* headers, x-amz-trailer or
// x-amz-(sdk-)checksum-algorithm. It is nil until the body was read to EOF
// successfully.
func (b *BodyReader) Checksums() map[string]string { return b.results }

// Close closes the underlying request body.
func (b *BodyReader) Close() error { return b.src.Close() }

func incomplete(cause error) *Error {
	return &Error{Code: CodeIncompleteBody, Status: http.StatusBadRequest,
		Message: "You did not provide the number of bytes specified by the Content-Length HTTP header.", cause: cause}
}

func malformedChunk(msg string) *Error {
	return newErr(CodeIncompleteBody, http.StatusBadRequest, "Malformed aws-chunked encoding: %s", msg)
}

func badChunkSig() *Error {
	return newErr(CodeSignatureDoesNotMatch, http.StatusForbidden,
		"The request signature we calculated does not match the signature you provided. Check your key and signing method.")
}

// Read implements io.Reader.
func (b *BodyReader) Read(p []byte) (int, error) {
	if b.err != nil {
		return 0, b.err
	}
	if b.done {
		return 0, io.EOF
	}
	if len(p) == 0 {
		return 0, nil
	}
	var n int
	var err error
	if b.chunked {
		n, err = b.readChunked(p)
	} else {
		n, err = b.src.Read(p)
		b.consume(p[:n])
		if err == io.EOF {
			err = b.finish()
		} else if err != nil {
			err = incomplete(err)
		}
	}
	if err == nil && b.declared >= 0 && b.decoded > b.declared {
		err = incomplete(nil)
	}
	if err != nil && err != io.EOF {
		b.err = err
	}
	return n, err
}

func (b *BodyReader) consume(p []byte) {
	if len(p) == 0 {
		return
	}
	b.decoded += int64(len(p))
	if b.sha != nil {
		b.sha.Write(p)
	}
	if b.md5 != nil {
		b.md5.Write(p)
	}
	for _, s := range b.sums {
		s.h.Write(p)
	}
}

func (b *BodyReader) readChunked(p []byte) (int, error) {
	for b.remain == 0 {
		if b.inChunk {
			if err := b.endChunk(); err != nil {
				return 0, err
			}
		}
		final, err := b.startChunk()
		if err != nil {
			return 0, err
		}
		if final {
			if err := b.readTrailers(); err != nil {
				return 0, err
			}
			return 0, b.finish()
		}
	}
	if int64(len(p)) > b.remain {
		p = p[:b.remain]
	}
	n, err := b.br.Read(p)
	b.remain -= int64(n)
	b.consume(p[:n])
	if b.chunkSHA != nil {
		b.chunkSHA.Write(p[:n])
	}
	if err != nil {
		if b.remain == 0 && err == io.EOF {
			// The chunk's trailing CRLF is still missing; report on the next call.
			return n, nil
		}
		return n, incomplete(err)
	}
	return n, nil
}

// readLine reads a line terminated by "\n" (an optional preceding "\r" is
// stripped), refusing lines longer than maxLineLen. A clean EOF before any
// byte returns io.EOF.
func (b *BodyReader) readLine() (string, error) {
	var buf []byte
	for {
		c, err := b.br.ReadByte()
		if err != nil {
			if err == io.EOF && len(buf) == 0 {
				return "", io.EOF
			}
			return "", incomplete(err)
		}
		if c == '\n' {
			return string(bytes.TrimSuffix(buf, []byte{'\r'})), nil
		}
		if len(buf) >= maxLineLen {
			return "", malformedChunk("line too long")
		}
		buf = append(buf, c)
	}
}

// startChunk parses "<hex-size>[;chunk-signature=<sig>]". It reports whether
// this is the final (zero-length) chunk, whose signature is verified here.
func (b *BodyReader) startChunk() (bool, error) {
	line, err := b.readLine()
	if err != nil {
		if err == io.EOF {
			return false, incomplete(io.ErrUnexpectedEOF)
		}
		return false, err
	}
	sizeStr, ext, _ := strings.Cut(line, ";")
	sizeStr = strings.TrimSpace(sizeStr)
	if sizeStr == "" || len(sizeStr) > 16 {
		return false, malformedChunk("invalid chunk size")
	}
	size, perr := strconv.ParseInt(sizeStr, 16, 64)
	if perr != nil || size < 0 {
		return false, malformedChunk("invalid chunk size")
	}
	sig := ""
	for ext != "" {
		var e string
		e, ext, _ = strings.Cut(ext, ";")
		k, v, _ := strings.Cut(e, "=")
		if strings.TrimSpace(k) == "chunk-signature" {
			sig = strings.TrimSpace(v)
		}
	}
	if b.signed && !isHex(sig, 64) {
		return false, badChunkSig()
	}
	if b.declared >= 0 && size > b.declared-b.decoded {
		return false, incomplete(nil)
	}
	b.chunkSig = strings.ToLower(sig)
	if b.chunkSHA != nil {
		b.chunkSHA.Reset()
	}
	if size == 0 {
		if err := b.checkChunkSig(); err != nil {
			return false, err
		}
		return true, nil
	}
	b.remain = size
	b.inChunk = true
	return false, nil
}

// endChunk consumes the CRLF after chunk data and verifies the chunk signature.
func (b *BodyReader) endChunk() error {
	b.inChunk = false
	c1, err := b.br.ReadByte()
	if err != nil {
		return incomplete(err)
	}
	if c1 == '\r' {
		c1, err = b.br.ReadByte()
		if err != nil {
			return incomplete(err)
		}
	}
	if c1 != '\n' {
		return malformedChunk("missing CRLF after chunk data")
	}
	return b.checkChunkSig()
}

func (b *BodyReader) checkChunkSig() error {
	if !b.verify {
		return nil
	}
	sts := "AWS4-HMAC-SHA256-PAYLOAD\n" + b.amzDate + "\n" + b.scope + "\n" + b.prevSig + "\n" +
		EmptySHA256 + "\n" + hex.EncodeToString(b.chunkSHA.Sum(nil))
	want := hex.EncodeToString(hmacSHA256(b.key, []byte(sts)))
	if !hmac.Equal([]byte(want), []byte(b.chunkSig)) {
		return badChunkSig()
	}
	b.prevSig = want
	return nil
}

// readTrailers reads trailer lines after the final chunk up to the empty
// line (or EOF) and verifies the trailer signature when applicable.
func (b *BodyReader) readTrailers() error {
	var canon strings.Builder
	trailerSig := ""
	count := 0
	for {
		line, err := b.readLine()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		if line == "" {
			break
		}
		count++
		if count > maxTrailers {
			return malformedChunk("too many trailers")
		}
		if !b.trailer {
			return newErr(CodeInvalidRequest, http.StatusBadRequest,
				"Trailers are not allowed for x-amz-content-sha256 %s", StreamingPayload)
		}
		name, value, ok := strings.Cut(line, ":")
		if !ok {
			return malformedChunk("malformed trailer")
		}
		name = strings.ToLower(strings.TrimSpace(name))
		value = strings.TrimSpace(value)
		if name == "x-amz-trailer-signature" {
			if trailerSig != "" {
				return malformedChunk("repeated trailer signature")
			}
			trailerSig = strings.ToLower(value)
			continue
		}
		if trailerSig != "" {
			return malformedChunk("trailer after trailer signature")
		}
		canon.WriteString(name + ":" + value + "\n")
		algo, isSum := strings.CutPrefix(name, "x-amz-checksum-")
		s := b.sums[algo]
		if !isSum || s == nil || !s.trailer {
			return newErr(CodeInvalidRequest, http.StatusBadRequest,
				"The trailer %q was not declared in the x-amz-trailer header", name)
		}
		if s.gotSeen {
			return malformedChunk("repeated trailer")
		}
		if !validChecksumValue(algo, value) {
			return newErr(CodeInvalidRequest, http.StatusBadRequest,
				"Value for x-amz-checksum-%s trailing header is invalid.", algo)
		}
		s.got, s.gotSeen = value, true
	}
	for _, algo := range b.order {
		if s := b.sums[algo]; s.trailer && !s.gotSeen {
			return newErr(CodeInvalidRequest, http.StatusBadRequest,
				"The trailer x-amz-checksum-%s declared in x-amz-trailer was not sent", algo)
		}
	}
	if b.trailer && b.signed {
		if !isHex(trailerSig, 64) {
			return badChunkSig()
		}
		if b.verify {
			sts := "AWS4-HMAC-SHA256-TRAILER\n" + b.amzDate + "\n" + b.scope + "\n" + b.prevSig + "\n" +
				sha256Hex([]byte(canon.String()))
			want := hex.EncodeToString(hmacSHA256(b.key, []byte(sts)))
			if !hmac.Equal([]byte(want), []byte(trailerSig)) {
				return badChunkSig()
			}
		}
	}
	return nil
}

// finish runs end-of-body checks and returns io.EOF on success.
func (b *BodyReader) finish() error {
	if b.declared >= 0 && b.decoded != b.declared {
		return incomplete(nil)
	}
	if b.sha != nil && !bytes.Equal(b.sha.Sum(nil), b.expectedSHA) {
		return newErr(CodeXAmzContentSHA256Mismatch, http.StatusBadRequest,
			"The provided 'x-amz-content-sha256' header does not match what was computed.")
	}
	if b.md5 != nil && !bytes.Equal(b.md5.Sum(nil), b.expectedMD5) {
		return newErr(CodeBadDigest, http.StatusBadRequest, "The Content-MD5 you specified did not match what we received.")
	}
	results := make(map[string]string, len(b.sums))
	for _, algo := range b.order {
		s := b.sums[algo]
		got := base64.StdEncoding.EncodeToString(s.h.Sum(nil))
		for _, want := range []string{s.expected, s.got} {
			if want != "" && want != got {
				return newErr(CodeBadDigest, http.StatusBadRequest,
					"The %s you specified did not match the calculated checksum.", strings.ToUpper(algo))
			}
		}
		results[algo] = got
	}
	b.results = results
	b.done = true
	return io.EOF
}

var _ io.ReadCloser = (*BodyReader)(nil)
