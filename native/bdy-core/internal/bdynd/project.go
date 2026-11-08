package bdynd

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"time"

	"baiduyunStorage/internal/bdynd/timeline"
)

// Remote project identity. Each project root on the netdisk carries one
// project.json; the stable projectId — not the directory name — is what local
// repositories bind to. Renaming a local folder or having two projects with the
// same basename therefore cannot silently merge their histories.
const (
	RemoteProjectFile   = "project.json"
	RemoteProjectSchema = 1
)

type RemoteProject struct {
	Schema        int    `json:"schema"`
	ProjectID     string `json:"projectId"`
	Name          string `json:"name"`
	CreatedAtMs   int64  `json:"createdAtMs"`
	DefaultBranch string `json:"defaultBranch,omitempty"`
	MinReader     int    `json:"minReader,omitempty"`
}

// NewRemoteProject mints a project identity (RFC 4122 version 4 UUID).
func NewRemoteProject(name, defaultBranch string) (RemoteProject, error) {
	if defaultBranch == "" {
		defaultBranch = DefaultBranch
	}
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return RemoteProject{}, err
	}
	raw[6] = (raw[6] & 0x0f) | 0x40
	raw[8] = (raw[8] & 0x3f) | 0x80
	hexed := hex.EncodeToString(raw[:])
	uuid := fmt.Sprintf("%s-%s-%s-%s-%s", hexed[0:8], hexed[8:12], hexed[12:16], hexed[16:20], hexed[20:32])
	return RemoteProject{
		Schema:        RemoteProjectSchema,
		ProjectID:     uuid,
		Name:          name,
		CreatedAtMs:   time.Now().UnixMilli(),
		DefaultBranch: defaultBranch,
		MinReader:     timeline.IndexSchema,
	}, nil
}

func remoteProjectPath(remoteRoot string) string {
	return strings.TrimRight(remoteRoot, "/") + "/" + RemoteProjectFile
}

// ReadRemoteProject returns the remote identity and whether it exists.
func ReadRemoteProject(ctx context.Context, xfer timeline.RemoteTransfer, remoteRoot string) (RemoteProject, bool, error) {
	if xfer == nil {
		return RemoteProject{}, false, fmt.Errorf("no remote transfer configured")
	}
	path := remoteProjectPath(remoteRoot)
	exists, err := xfer.Exists(ctx, path)
	if err != nil {
		return RemoteProject{}, false, err
	}
	if !exists {
		return RemoteProject{}, false, nil
	}
	tmp, err := os.CreateTemp("", "bdy-project-*.json")
	if err != nil {
		return RemoteProject{}, false, err
	}
	name := tmp.Name()
	_ = tmp.Close()
	defer os.Remove(name)
	if err := xfer.DownloadFile(ctx, path, name); err != nil {
		return RemoteProject{}, false, err
	}
	data, err := os.ReadFile(name)
	if err != nil {
		return RemoteProject{}, false, err
	}
	var project RemoteProject
	if err := json.Unmarshal(data, &project); err != nil {
		return RemoteProject{}, false, fmt.Errorf("remote project.json is unreadable: %w", err)
	}
	if project.ProjectID == "" {
		return RemoteProject{}, false, fmt.Errorf("remote project.json has no projectId")
	}
	if project.Schema > RemoteProjectSchema {
		return RemoteProject{}, false, fmt.Errorf("remote project schema %d is newer than supported %d", project.Schema, RemoteProjectSchema)
	}
	return project, true, nil
}

// WriteRemoteProject publishes the identity file (create-once semantics are
// enforced by the caller, not here).
func WriteRemoteProject(ctx context.Context, xfer timeline.RemoteTransfer, remoteRoot string, project RemoteProject) error {
	if xfer == nil {
		return fmt.Errorf("no remote transfer configured")
	}
	project.Schema = RemoteProjectSchema
	if project.MinReader == 0 {
		project.MinReader = timeline.IndexSchema
	}
	data, err := json.MarshalIndent(project, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp("", "bdy-project-*.json")
	if err != nil {
		return err
	}
	name := tmp.Name()
	defer os.Remove(name)
	if _, err := tmp.Write(append(data, '\n')); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return xfer.UploadFile(ctx, name, remoteProjectPath(remoteRoot))
}

// RemoteRepoHasData reports whether the remote root already holds timeline
// data. An existing repository without project.json is legacy data and must be
// bound explicitly rather than adopted silently.
func RemoteRepoHasData(ctx context.Context, xfer timeline.RemoteTransfer, remoteRoot string) (bool, error) {
	if xfer == nil {
		return false, nil
	}
	root := strings.TrimRight(remoteRoot, "/")
	for _, dir := range []string{"/archives", "/refs/heads", "/timelines"} {
		files, err := xfer.ListFiles(ctx, root+dir)
		if err != nil {
			continue
		}
		for _, path := range files {
			if strings.HasPrefix(path, root+dir+"/") {
				return true, nil
			}
		}
	}
	return false, nil
}
