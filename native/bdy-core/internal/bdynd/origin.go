package bdynd

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"baiduyunStorage/internal/bdynd/timeline"
)

const (
	OriginFreshInit     = "fresh_init"
	OriginGitImport     = "git_import"
	OriginAgentResume   = "agent_resume"
	originStateFileName = "origin.json"
)

// OriginState is durable mount metadata under .bdynd/.
type OriginState struct {
	Version           int    `json:"version"`
	Origin            string `json:"origin"`
	BackupOnce        bool   `json:"backupOnce"`
	BackupManifestOid string `json:"backupManifestOid,omitempty"`
	BackupAtMs        int64  `json:"backupAtMs,omitempty"`
}

func originStatePath(r Repo) string {
	return filepath.Join(r.Dir, originStateFileName)
}

func HasGit(root string) bool {
	info, err := os.Stat(filepath.Join(root, ".git"))
	return err == nil && (info.IsDir() || info.Mode().IsRegular())
}

// ProbeOrigin classifies a project root from disk. A damaged timeline index is
// a hard error and must not fall back to git_import.
func ProbeOrigin(root string) (string, error) {
	sqlite := filepath.Join(root, DirName, "timeline", "index.sqlite")
	if _, err := os.Stat(sqlite); err == nil {
		db, err := timeline.OpenDB(sqlite)
		if err != nil {
			return "", fmt.Errorf("engineering-tree index is damaged; refusing to treat the project as a plain Git import: %w", err)
		}
		defer db.Close()
		count, err := db.NodeCount()
		if err != nil {
			return "", fmt.Errorf("engineering-tree index is damaged; refusing to treat the project as a plain Git import: %w", err)
		}
		if count > 0 {
			return OriginAgentResume, nil
		}
	} else if err != nil && !os.IsNotExist(err) {
		return "", fmt.Errorf("engineering-tree index is damaged; refusing to treat the project as a plain Git import: %w", err)
	}

	if st, err := ReadOriginState(Repo{Root: root, Dir: filepath.Join(root, DirName)}); err == nil && st.Origin == OriginAgentResume {
		return OriginAgentResume, nil
	}
	if HasGit(root) {
		return OriginGitImport, nil
	}
	return OriginFreshInit, nil
}

func ReadOriginState(r Repo) (OriginState, error) {
	data, err := os.ReadFile(originStatePath(r))
	if err != nil {
		return OriginState{}, err
	}
	var st OriginState
	if err := json.Unmarshal(data, &st); err != nil {
		return OriginState{}, err
	}
	return st, nil
}

func WriteOriginState(r Repo, st OriginState) error {
	if st.Version == 0 {
		st.Version = 1
	}
	if err := os.MkdirAll(r.Dir, 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(originStatePath(r), append(data, '\n'), 0o644)
}
