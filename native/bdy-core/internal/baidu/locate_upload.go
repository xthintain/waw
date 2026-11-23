package baidu

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	// locateUploadAppID is fixed by the provider for the PCS file API.
	locateUploadAppID = "250528"
	// locateUploadVersion is fixed at 2.0 by the provider.
	locateUploadVersion = "2.0"
	// Re-locate this long before the provider's expiry so a request can never
	// cross the boundary with a host that just stopped being valid.
	locateRefreshMargin = 10 * time.Second
)

// locateUploadResponse is the address lookup that must precede chunked upload.
// `servers` (plural) is the documented field; `host` is a single-host fallback.
type locateUploadResponse struct {
	Expire  int64  `json:"expire"`
	Host    string `json:"host"`
	Servers []struct {
		Server string `json:"server"`
	} `json:"servers"`
}

type locatedUploadServer struct {
	server  string
	expires time.Time
}

// locatedUploadServers caches the located host per upload session. The session
// is scoped by uploadid, so different uploads never share an address.
var locatedUploadServers sync.Map // map[string]locatedUploadServer

// uploadServer returns the host the provider assigned to this upload session.
//
// Baidu requires every multipart and single-step upload request to use the
// domain returned by `locateupload`; the default PCS host is a control-plane
// address. Chunks sent elsewhere are not visible to the session, so the final
// `create` is rejected with errno 31355 (parameter error) even though every
// part upload returned errno 0.
func (c Client) uploadServer(ctx context.Context, remotePath, uploadID string) (string, error) {
	if cached, ok := locatedUploadServers.Load(uploadID); ok {
		entry := cached.(locatedUploadServer)
		if entry.server != "" && time.Now().Before(entry.expires) {
			return entry.server, nil
		}
		locatedUploadServers.Delete(uploadID)
	}
	q := url.Values{}
	q.Set("method", "locateupload")
	q.Set("appid", locateUploadAppID)
	q.Set("upload_version", locateUploadVersion)
	q.Set("path", remotePath)
	q.Set("uploadid", uploadID)
	c.logUpload(ctx, "upload.locate.start", map[string]any{"remotePath": remotePath})
	var out locateUploadResponse
	if err := c.getJSON(ctx, c.pcs()+"/rest/2.0/pcs/file", q, &out); err != nil {
		c.logUpload(ctx, "upload.locate.fail", map[string]any{"remotePath": remotePath, "error": err})
		return "", err
	}
	var server string
	for _, candidate := range out.Servers {
		if trimmed := strings.TrimSpace(candidate.Server); trimmed != "" {
			server = strings.TrimRight(trimmed, "/")
			break
		}
	}
	if server == "" {
		server = strings.TrimRight(strings.TrimSpace(out.Host), "/")
	}
	if server == "" {
		err := fmt.Errorf("baidu locateupload returned no upload server")
		c.logUpload(ctx, "upload.locate.fail", map[string]any{"remotePath": remotePath, "error": err})
		return "", err
	}
	ttl := time.Duration(out.Expire) * time.Second
	switch {
	case ttl <= 0:
		ttl = time.Minute
	case ttl > locateRefreshMargin:
		ttl -= locateRefreshMargin
	default:
		ttl /= 2
	}
	locatedUploadServers.Store(uploadID, locatedUploadServer{server: server, expires: time.Now().Add(ttl)})
	c.logUpload(ctx, "upload.locate.done", map[string]any{"remotePath": remotePath, "expireSeconds": out.Expire})
	return server, nil
}

// staleUploadSession reports whether an upload must start over with a fresh
// precreate: the provider rejected the session parameters (31355) or cannot
// find the parts that were uploaded for it (31363). Retrying the same uploadid
// can never succeed, so persisted progress has to be discarded first.
func staleUploadSession(err error) bool {
	var apiErr *APIError
	if !errors.As(err, &apiErr) {
		return false
	}
	return apiErr.Kind == "errno" && (apiErr.Code == 31355 || apiErr.Code == 31363)
}
