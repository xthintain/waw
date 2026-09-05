package timeline

import (
	"encoding/json"
)

// GitAnchorPath is an internal NodeBlock metadata path. OpAttr records are
// deliberately ignored by worktree replay, so this never becomes a project
// file during restore.
const GitAnchorPath = ".bdynd/meta/git-anchor"

type gitAnchor struct {
	SHA           string `json:"sha,omitempty"`
	ParentSHA     string `json:"parentSha,omitempty"`
	ManifestOID   string `json:"manifestOid,omitempty"`
	FormatVersion uint64 `json:"formatVersion,omitempty"`
}

func gitAnchorOp(n NodeMeta) (DeltaOp, bool) {
	if n.GitSHA == "" && n.GitParentSHA == "" && n.ManifestOID == "" && n.FormatVersion == 0 {
		return DeltaOp{}, false
	}
	payload, err := json.Marshal(gitAnchor{
		SHA:           n.GitSHA,
		ParentSHA:     n.GitParentSHA,
		ManifestOID:   n.ManifestOID,
		FormatVersion: n.FormatVersion,
	})
	if err != nil {
		return DeltaOp{}, false
	}
	return DeltaOp{Op: OpAttr, Path: GitAnchorPath, ObjectID: string(payload)}, true
}

// GitAnchorFromOps recovers Git anchor metadata from a NodeBlock delta. Legacy
// blocks have no reserved OpAttr and therefore return an empty NodeMeta.
func GitAnchorFromOps(ops []DeltaOp) (NodeMeta, error) {
	for _, op := range ops {
		if op.Op != OpAttr || op.Path != GitAnchorPath || op.ObjectID == "" {
			continue
		}
		var anchor gitAnchor
		if err := json.Unmarshal([]byte(op.ObjectID), &anchor); err != nil {
			return NodeMeta{}, err
		}
		return NodeMeta{
			GitSHA:        anchor.SHA,
			GitParentSHA:  anchor.ParentSHA,
			ManifestOID:   anchor.ManifestOID,
			FormatVersion: anchor.FormatVersion,
		}, nil
	}
	return NodeMeta{}, nil
}
