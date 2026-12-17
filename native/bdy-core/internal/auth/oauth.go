package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"baiduyunStorage/internal/config"
)

const DefaultBaseURL = "https://openapi.baidu.com"

var (
	oauthURLPattern       = regexp.MustCompile(`(?i)https?://[^\s"'<>]+`)
	oauthSecretPattern    = regexp.MustCompile(`(?i)\b(client[_-]?secret|refresh[_-]?token|access[_-]?token|secret|token)\b["']?\s*[:=]\s*["']?[^\s,;&"'}]+`)
	oauthControlRuneCheck = regexp.MustCompile(`[\x00-\x1f\x7f]`)
)

// sanitizeOAuthError strips the request URL and credential query parameters
// (client_secret / refresh_token) that net/http attaches to *url.Error.
func sanitizeOAuthError(op string, err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.Canceled) {
		return fmt.Errorf("%s: %w", op, context.Canceled)
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return fmt.Errorf("%s: %w", op, context.DeadlineExceeded)
	}
	msg := oauthControlRuneCheck.ReplaceAllString(strings.TrimSpace(err.Error()), "")
	msg = oauthSecretPattern.ReplaceAllString(msg, "$1=[REDACTED]")
	msg = oauthURLPattern.ReplaceAllString(msg, "[URL_REDACTED]")
	if out := []rune(msg); len(out) > 160 {
		msg = string(out[:160]) + "…"
	}
	return fmt.Errorf("%s: %s", op, msg)
}

type OAuth struct {
	BaseURL string
	HTTP    *http.Client
}

type DeviceCode struct {
	DeviceCode      string `json:"device_code"`
	UserCode        string `json:"user_code"`
	VerificationURL string `json:"verification_url"`
	QRCodeURL       string `json:"qrcode_url"`
	ExpiresIn       int    `json:"expires_in"`
	Interval        int    `json:"interval"`
}

type Token struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	ExpiresIn    int    `json:"expires_in"`
	Scope        string `json:"scope"`
	Error        string `json:"error"`
	Description  string `json:"error_description"`
}

func New() OAuth {
	return OAuth{BaseURL: DefaultBaseURL, HTTP: http.DefaultClient}
}

func (o OAuth) RequestDeviceCode(ctx context.Context, appKey string) (DeviceCode, error) {
	q := url.Values{}
	q.Set("response_type", "device_code")
	q.Set("client_id", appKey)
	q.Set("scope", "basic,netdisk")
	var out DeviceCode
	err := o.getJSON(ctx, "/oauth/2.0/device/code", q, &out)
	if err != nil {
		return DeviceCode{}, err
	}
	if out.DeviceCode == "" {
		return DeviceCode{}, errors.New("device_code missing from response")
	}
	if out.Interval <= 0 {
		out.Interval = 5
	}
	return out, nil
}

func (o OAuth) PollToken(ctx context.Context, appKey, secretKey, deviceCode string) (Token, error) {
	q := url.Values{}
	q.Set("grant_type", "device_token")
	q.Set("code", deviceCode)
	q.Set("client_id", appKey)
	q.Set("client_secret", secretKey)
	return o.token(ctx, q)
}

func (o OAuth) Refresh(ctx context.Context, cfg config.Config) (config.Config, error) {
	if cfg.RefreshToken == "" {
		return cfg, errors.New("not logged in: missing refresh token")
	}
	q := url.Values{}
	q.Set("grant_type", "refresh_token")
	q.Set("refresh_token", cfg.RefreshToken)
	q.Set("client_id", cfg.AppKey)
	q.Set("client_secret", cfg.SecretKey)
	tok, err := o.token(ctx, q)
	if err != nil {
		return cfg, err
	}
	cfg.AccessToken = tok.AccessToken
	cfg.RefreshToken = tok.RefreshToken
	cfg.ExpiresAt = time.Now().Add(config.ClampTokenTTL(tok.ExpiresIn))
	if cfg.IsTemporaryReadOnly() {
		if cfg.ExpiresAt.After(cfg.TemporaryExpiresAt) {
			cfg.ExpiresAt = cfg.TemporaryExpiresAt
		}
		return cfg, config.SaveTemporary(cfg)
	}
	return cfg, config.Save(cfg)
}

// EnsureToken returns the active token config. A valid token is used directly,
// so token-only environments (env var or imported token) do not need app
// credentials. When no valid token exists but app credentials are configured,
// it attempts an automatic refresh.
func EnsureToken(ctx context.Context) (config.Config, error) {
	cfg, err := config.LoadActive()
	if err != nil {
		return cfg, err
	}
	if cfg.HasToken() {
		return cfg, nil
	}
	if !cfg.HasApp() {
		return cfg, errors.New("not logged in or token expired; provide BDY_ACCESS_TOKEN or import a token from your SDK")
	}
	return New().Refresh(ctx, cfg)
}

func (o OAuth) token(ctx context.Context, q url.Values) (Token, error) {
	var tok Token
	if err := o.getJSON(ctx, "/oauth/2.0/token", q, &tok); err != nil {
		return Token{}, err
	}
	if tok.Error != "" {
		return Token{}, fmt.Errorf("oauth error %s: %s", tok.Error, tok.Description)
	}
	if tok.AccessToken == "" || tok.RefreshToken == "" {
		return Token{}, errors.New("token response missing access_token or refresh_token")
	}
	if tok.ExpiresIn <= 0 {
		tok.ExpiresIn = 2592000
	}
	return tok, nil
}

func (o OAuth) getJSON(ctx context.Context, path string, q url.Values, out any) error {
	base := o.BaseURL
	if base == "" {
		base = DefaultBaseURL
	}
	u := base + path + "?" + q.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return sanitizeOAuthError("oauth request build failed", err)
	}
	req.Header.Set("User-Agent", "pan.baidu.com")
	c := o.HTTP
	if c == nil {
		c = http.DefaultClient
	}
	resp, err := c.Do(req)
	if err != nil {
		return sanitizeOAuthError("oauth request failed", err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return err
	}
	if len(data) > 0 {
		if err := json.Unmarshal(data, out); err != nil && resp.StatusCode >= 200 && resp.StatusCode < 300 {
			return err
		}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if tok, ok := out.(*Token); ok && tok.Error != "" {
			return nil
		}
		return fmt.Errorf("oauth http status %d", resp.StatusCode)
	}
	return nil
}
