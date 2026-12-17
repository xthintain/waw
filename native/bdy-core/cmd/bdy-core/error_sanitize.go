package main

import (
	"regexp"
	"strings"
)

const (
	defaultRepoCacheLimit  = 32
	defaultStoreCacheLimit = 32
)

var (
	errorURLPattern       = regexp.MustCompile(`(?i)https?://[^\s"'<>]+`)
	errorSecretPattern    = regexp.MustCompile(`(?i)\b(access[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?key|app[_-]?key|authorization|password|secret|token)\b["']?\s*[:=]\s*["']?[^\s,;&"'}]+`)
	errorBearerPattern    = regexp.MustCompile(`(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+`)
	errorControlRuneCheck = regexp.MustCompile(`[\x00-\x1f\x7f]`)
)

// sanitizeErrorText strips URLs, query strings and credential fields before an
// error is returned over RPC or written to stderr. Baidu/auth errors can embed
// the full request URL (access_token / client_secret), so every fail path uses
// this shared formatter instead of emitting err.Error() verbatim.
func sanitizeErrorText(s string) string {
	s = errorControlRuneCheck.ReplaceAllString(strings.TrimSpace(s), "")
	s = errorBearerPattern.ReplaceAllString(s, "Bearer [REDACTED]")
	s = errorSecretPattern.ReplaceAllString(s, "$1=[REDACTED]")
	s = errorURLPattern.ReplaceAllString(s, "[URL_REDACTED]")
	const maxRunes = 400
	if out := []rune(s); len(out) > maxRunes {
		return string(out[:maxRunes]) + "…"
	}
	return s
}
