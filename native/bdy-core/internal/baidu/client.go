package baidu

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"baiduyunStorage/internal/config"
)

const (
	PanBaseURL = "https://pan.baidu.com"
	PCSBaseURL = "https://d.pcs.baidu.com"
	UserAgent  = "pan.baidu.com"
)

// sharedHTTPClient reuses pooled keep-alive connections across concurrent
// uploads and metadata calls. http.DefaultTransport caps MaxIdleConnsPerHost at
// 2, which forces repeated TCP/TLS handshakes as soon as uploads fan out.
var sharedHTTPClient = newSharedHTTPClient()

func newSharedHTTPClient() *http.Client {
	var tr *http.Transport
	if base, ok := http.DefaultTransport.(*http.Transport); ok && base != nil {
		tr = base.Clone()
	} else {
		tr = &http.Transport{}
	}
	tr.MaxIdleConns = 64
	tr.MaxIdleConnsPerHost = 16
	tr.MaxConnsPerHost = 32
	tr.IdleConnTimeout = 90 * time.Second
	tr.TLSHandshakeTimeout = 15 * time.Second
	tr.ResponseHeaderTimeout = 60 * time.Second
	tr.ForceAttemptHTTP2 = true
	return &http.Client{Transport: tr}
}

type Client struct {
	Config config.Config
	HTTP   *http.Client
	PanURL string
	PCSURL string
	// Log receives only safe upload metadata; callers must never attach tokens or bodies.
	Log func(ctx context.Context, phase string, fields map[string]any)
}

type ResponseError struct {
	Errno     int    `json:"errno"`
	ErrMsg    string `json:"errmsg"`
	ErrorCode int    `json:"error_code"`
	ErrorMsg  string `json:"error_msg"`
	// Baidu returns request_id as either a number or a string. It is diagnostic-only,
	// so RawMessage prevents its representation from hiding error_code/error_msg.
	Request json.RawMessage `json:"request_id"`
}

var ErrReadOnly = errors.New("baidu client is read-only")

// APIError preserves the small, non-secret diagnostic fields Baidu returns.
// It intentionally excludes URLs and response bodies because they can contain
// access tokens or arbitrary upstream data.
type APIError struct {
	Code       int
	Kind       string
	Message    string
	RequestID  string
	HTTPStatus int
}

func (e *APIError) Error() string {
	parts := []string{"baidu " + e.Kind + " " + fmt.Sprint(e.Code)}
	if e.Message != "" {
		parts = append(parts, e.Message)
	}
	if e.HTTPStatus > 0 {
		parts = append(parts, fmt.Sprintf("http_status=%d", e.HTTPStatus))
	}
	if e.RequestID != "" {
		parts = append(parts, "request_id="+e.RequestID)
	}
	return strings.Join(parts, ": ")
}

// IsNotFound reports whether the provider rejected a path because it does not
// exist. Baidu answers a missing path with errno -9 in an HTTP 200 body, so the
// status code alone cannot distinguish it from a real failure.
func IsNotFound(err error) bool {
	var apiErr *APIError
	if !errors.As(err, &apiErr) {
		return false
	}
	return apiErr.Code == -9 || apiErr.HTTPStatus == 404
}

var (
	sensitiveDiagnosticPattern = regexp.MustCompile(`(?i)\b(access[_-]?token|refresh[_-]?token|authorization|password|secret|app[_-]?key|secret[_-]?key)\s*[:=]\s*[^\s,;]+`)
	urlDiagnosticPattern       = regexp.MustCompile(`https?://[^\s]+`)
	pathDiagnosticPattern      = regexp.MustCompile(`(?:^|[\s"'=])/(?:[^\s"'?]+/?)*`)
)

func safeDiagnostic(value string) string {
	value = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, strings.TrimSpace(value))
	value = sensitiveDiagnosticPattern.ReplaceAllString(value, "$1=[REDACTED]")
	value = urlDiagnosticPattern.ReplaceAllString(value, "[URL_REDACTED]")
	value = pathDiagnosticPattern.ReplaceAllStringFunc(value, func(match string) string {
		prefix := ""
		if len(match) > 0 && match[0] != '/' {
			prefix = match[:1]
		}
		return prefix + "[PATH_REDACTED]"
	})
	const maxRunes = 160
	out := []rune(value)
	if len(out) > maxRunes {
		return string(out[:maxRunes]) + "…"
	}
	return string(out)
}

func apiRequestID(raw json.RawMessage) string {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return safeDiagnostic(text)
	}
	var number json.Number
	if json.Unmarshal(raw, &number) == nil {
		return safeDiagnostic(number.String())
	}
	return ""
}

func NewClient(cfg config.Config) Client {
	return Client{Config: cfg, HTTP: sharedHTTPClient, PanURL: PanBaseURL, PCSURL: PCSBaseURL}
}

func (c Client) logUpload(ctx context.Context, phase string, fields map[string]any) {
	if c.Log == nil {
		return
	}
	// Callers may pass a typed error so the logger can retain the safe provider
	// diagnostics without ever seeing a URL, response body, or credential.
	if err, ok := fields["error"].(error); ok {
		fields["error"] = err.Error()
		var apiErr *APIError
		if errors.As(err, &apiErr) {
			fields["errorKind"] = apiErr.Kind
			fields["errorCode"] = fmt.Sprintf("%d", apiErr.Code)
			fields["providerRequestId"] = apiErr.RequestID
			fields["httpStatus"] = apiErr.HTTPStatus
		}
	}
	c.Log(ctx, phase, fields)
}

func (c Client) ensureWritable() error {
	if c.Config.ReadOnly {
		return ErrReadOnly
	}
	return nil
}

func (c Client) httpClient() *http.Client {
	if c.HTTP != nil {
		return c.HTTP
	}
	return sharedHTTPClient
}

func sanitizeTransportError(op string, err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.Canceled) {
		return fmt.Errorf("%s: %w", op, context.Canceled)
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return fmt.Errorf("%s: %w", op, context.DeadlineExceeded)
	}
	return fmt.Errorf("%s: %s", op, safeDiagnostic(err.Error()))
}

func (c Client) getJSON(ctx context.Context, rawURL string, q url.Values, out any) error {
	q.Set("access_token", c.Config.AccessToken)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL+"?"+q.Encode(), nil)
	if err != nil {
		return sanitizeTransportError("baidu request build failed", err)
	}
	req.Header.Set("User-Agent", UserAgent)
	return c.doJSON(req, out)
}

func (c Client) postForm(ctx context.Context, rawURL string, q url.Values, form url.Values, out any) error {
	q.Set("access_token", c.Config.AccessToken)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, rawURL+"?"+q.Encode(), strings.NewReader(form.Encode()))
	if err != nil {
		return sanitizeTransportError("baidu request build failed", err)
	}
	req.Header.Set("User-Agent", UserAgent)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	return c.doJSON(req, out)
}

func (c Client) postMultipartFile(ctx context.Context, rawURL string, q url.Values, fieldName, filePath string, out any) error {
	f, err := os.Open(filePath)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	return c.postMultipartReader(ctx, rawURL, q, fieldName, filepath.Base(filePath), f, info.Size(), out)
}

func (c Client) postMultipartReader(ctx context.Context, rawURL string, q url.Values, fieldName, fileName string, src io.Reader, size int64, out any) error {
	q.Set("access_token", c.Config.AccessToken)
	var head bytes.Buffer
	writer := multipart.NewWriter(&head)
	if _, err := writer.CreateFormFile(fieldName, fileName); err != nil {
		return err
	}
	footer := "\r\n--" + writer.Boundary() + "--\r\n"
	body := io.MultiReader(bytes.NewReader(head.Bytes()), src, strings.NewReader(footer))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, rawURL+"?"+q.Encode(), body)
	if err != nil {
		return sanitizeTransportError("baidu request build failed", err)
	}
	req.ContentLength = int64(head.Len()) + size + int64(len(footer))
	req.Header.Set("User-Agent", UserAgent)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	return c.doJSON(req, out)
}

func (c Client) doJSON(req *http.Request, out any) error {
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return sanitizeTransportError("baidu http request failed", err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return err
	}
	var apiErr ResponseError
	_ = json.Unmarshal(data, &apiErr)
	if apiErr.Errno != 0 {
		return &APIError{Code: apiErr.Errno, Kind: "errno", Message: safeDiagnostic(apiErr.ErrMsg), RequestID: apiRequestID(apiErr.Request), HTTPStatus: resp.StatusCode}
	}
	if apiErr.ErrorCode != 0 {
		return &APIError{Code: apiErr.ErrorCode, Kind: "error_code", Message: safeDiagnostic(apiErr.ErrorMsg), RequestID: apiRequestID(apiErr.Request), HTTPStatus: resp.StatusCode}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		// Do not append arbitrary upstream response bodies to error strings: they
		// are later emitted by retry logs and can bypass field-level redaction.
		return &APIError{Code: resp.StatusCode, Kind: "http_status", Message: "upstream HTTP request failed", RequestID: apiRequestID(apiErr.Request), HTTPStatus: resp.StatusCode}
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(data, out); err != nil {
		return err
	}
	return nil
}
