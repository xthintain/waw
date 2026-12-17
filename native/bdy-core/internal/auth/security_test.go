package auth

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"baiduyunStorage/internal/config"
)

func TestOAuthTransportErrorsRedactSecretAndURL(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	closedURL := server.URL
	server.Close()

	const (
		appKey    = "my-app-key"
		secretKey = "super-secret-client-key"
		refresh   = "super-secret-refresh-token"
	)
	o := OAuth{BaseURL: closedURL, HTTP: server.Client()}
	_, err := o.PollToken(context.Background(), appKey, secretKey, "device-code")
	if err == nil {
		t.Fatal("expected transport error")
	}
	got := err.Error()
	for _, leaked := range []string{secretKey, refresh, closedURL, "http://"} {
		if strings.Contains(got, leaked) {
			t.Fatalf("oauth error leaked %q: %s", leaked, got)
		}
	}
	if !strings.Contains(got, "oauth request failed") {
		t.Fatalf("missing operation context: %s", got)
	}

	cfg := config.Config{AppKey: appKey, SecretKey: secretKey, RefreshToken: refresh}
	_, err = o.Refresh(context.Background(), cfg)
	if err == nil {
		t.Fatal("expected refresh transport error")
	}
	got = err.Error()
	for _, leaked := range []string{secretKey, refresh, closedURL, "http://"} {
		if strings.Contains(got, leaked) {
			t.Fatalf("oauth refresh error leaked %q: %s", leaked, got)
		}
	}
}

func TestSanitizeOAuthErrorPreservesContextSentinels(t *testing.T) {
	if err := sanitizeOAuthError("op", context.Canceled); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel not preserved: %v", err)
	}
	if err := sanitizeOAuthError("op", context.DeadlineExceeded); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("deadline not preserved: %v", err)
	}
}
