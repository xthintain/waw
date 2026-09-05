package baidu

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"baiduyunStorage/internal/config"
)

func TestDoJSONRecognizesBaiduErrorCodeResponse(t *testing.T) {
	payload := map[string]any{
		"error_code": 31023,
		"error_msg":  "param error",
		"request_id": 123,
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	var decoded ResponseError
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.ErrorCode != 31023 || decoded.ErrorMsg != "param error" {
		t.Fatalf("ResponseError decode mismatch: %+v", decoded)
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("content-type", "application/json")
		_ = json.NewEncoder(w).Encode(payload)
	}))
	defer server.Close()

	client := Client{Config: config.Config{AccessToken: "test-token"}, HTTP: server.Client(), PanURL: server.URL}
	var out map[string]any
	if err := client.postForm(context.Background(), server.URL, url.Values{}, url.Values{}, &out); err == nil {
		t.Fatal("expected error_code response to be treated as an error")
	}
}

func TestDoJSONPreservesSafeErrnoDiagnosticsWithoutToken(t *testing.T) {
	payload := map[string]any{
		"errno":      -9,
		"errmsg":     "application has no file permission\n",
		"request_id": "req-123",
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("content-type", "application/json")
		_ = json.NewEncoder(w).Encode(payload)
	}))
	defer server.Close()

	const token = "secret-access-token"
	client := Client{Config: config.Config{AccessToken: token}, HTTP: server.Client(), PanURL: server.URL}
	var out map[string]any
	err := client.postForm(context.Background(), server.URL, url.Values{}, url.Values{}, &out)
	if err == nil {
		t.Fatal("expected errno response to be treated as an error")
	}
	got := err.Error()
	for _, want := range []string{"baidu errno -9", "application has no file permission", "request_id=req-123"} {
		if !strings.Contains(got, want) {
			t.Fatalf("error=%q missing %q", got, want)
		}
	}
	if strings.Contains(got, token) || strings.Contains(got, "\n") {
		t.Fatalf("unsafe diagnostic error=%q", got)
	}
}

func TestDoJSONRedactsSensitiveErrmsgDetails(t *testing.T) {
	const token = "secret-access-token"
	payload := map[string]any{
		"errno":      -9,
		"errmsg":     "permission denied at /apps/private?access_token=" + token + " secret_key=hidden",
		"request_id": "req-privacy",
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(payload)
	}))
	defer server.Close()
	client := Client{Config: config.Config{AccessToken: token}, HTTP: server.Client(), PanURL: server.URL}
	var out map[string]any
	err := client.postForm(context.Background(), server.URL, url.Values{}, url.Values{}, &out)
	if err == nil {
		t.Fatal("expected errno response")
	}
	got := err.Error()
	for _, forbidden := range []string{token, "/apps/private", "hidden"} {
		if strings.Contains(got, forbidden) {
			t.Fatalf("error leaks %q: %q", forbidden, got)
		}
	}
	for _, want := range []string{"[PATH_REDACTED]", "access_token=[REDACTED]", "secret_key=[REDACTED]", "request_id=req-privacy"} {
		if !strings.Contains(got, want) {
			t.Fatalf("error=%q missing %q", got, want)
		}
	}
}
