package timeline

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

// Remote index files published next to the node blocks. They make a branch
// reconstructible on another machine without the local SQLite index:
//
//	timelines/b-<branchFile>.json   one branch: every node + its block hash
//	timelines/branches.json         all branch tips, for cheap listing
//	refs/heads/<branchFile>.json    the published tip (written last)
//
// Every file carries a checksum over its own canonical JSON so a torn or
// half-overwritten upload is detected instead of imported.
const (
	IndexSchema = 1

	// BranchesIndexName is the project-level tip list. Branch indexes are
	// prefixed with "b-" so a branch named "branches" cannot collide with it.
	BranchesIndexName = "branches.json"
	branchIndexPrefix = "b-"
)

// BranchIndexEntry is everything needed to rebuild one local `nodes` row.
type BranchIndexEntry struct {
	NodeID       string   `json:"nodeId"`
	ParentID     string   `json:"parentId,omitempty"`
	Branch       string   `json:"branch"`
	Seq          uint64   `json:"seq"`
	Message      string   `json:"message,omitempty"`
	Author       string   `json:"author,omitempty"`
	TimeMs       uint64   `json:"timeMs,omitempty"`
	GitSHA       string   `json:"gitSha,omitempty"`
	GitParentSHA string   `json:"gitParentSha,omitempty"`
	ManifestOID  string   `json:"manifestOid,omitempty"`
	Kind         string   `json:"kind,omitempty"`
	MergeSources []string `json:"mergeSources,omitempty"`
	BlockSHA256  string   `json:"blockSha256,omitempty"`
	BlockSize    int64    `json:"blockSize,omitempty"`
}

// BranchIndex is the per-branch node list. Ref is the remote ref name
// ("git/main"), Branch the local `nodes.branch` value ("main").
type BranchIndex struct {
	Schema      int                `json:"schema"`
	ProjectID   string             `json:"projectId,omitempty"`
	Ref         string             `json:"ref"`
	Branch      string             `json:"branch"`
	Tip         string             `json:"tip,omitempty"`
	UpdatedAtMs int64              `json:"updatedAtMs"`
	Nodes       []BranchIndexEntry `json:"nodes"`
	Checksum    string             `json:"checksum,omitempty"`
}

// BranchListEntry is one row of the project-level tip list.
type BranchListEntry struct {
	Ref         string `json:"ref"`
	Branch      string `json:"branch"`
	Tip         string `json:"tip,omitempty"`
	UpdatedAtMs int64  `json:"updatedAtMs,omitempty"`
	NodeCount   int    `json:"nodeCount"`
}

// BranchListIndex lists every remote branch of a project.
type BranchListIndex struct {
	Schema      int               `json:"schema"`
	ProjectID   string            `json:"projectId,omitempty"`
	UpdatedAtMs int64             `json:"updatedAtMs"`
	Branches    []BranchListEntry `json:"branches"`
	Checksum    string            `json:"checksum,omitempty"`
}

// RefFile is the published tip of one branch. Legacy refs have no schema or
// checksum and are accepted as-is.
type RefFile struct {
	Schema      int    `json:"schema,omitempty"`
	Ref         string `json:"ref,omitempty"`
	NodeID      string `json:"node_id"`
	UpdatedAtMs int64  `json:"updated_at_ms"`
	Checksum    string `json:"checksum,omitempty"`
}

// BranchFileName maps a branch/ref name onto one flat, provider-safe file name.
//
// Remote storage has no directory-per-branch: a ref like "git/main" used to
// produce refs/heads/git/main.json, whose parent directory was never created,
// so every externally imported Git commit failed to publish its ref. Encoding
// the whole name into the single last path element fixes local and remote
// paths at once.
func BranchFileName(branch string) string {
	if branch == "" {
		return "default"
	}
	var b strings.Builder
	for i := 0; i < len(branch); i++ {
		c := branch[i]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9',
			c == '.', c == '_', c == '-':
			b.WriteByte(c)
		default:
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	name := b.String()
	if len(name) > 160 {
		return "h-" + HashBytes([]byte(branch))[:16]
	}
	return name
}

// DecodeBranchFileName reverses BranchFileName for legacy ref files that do
// not carry their own ref name.
func DecodeBranchFileName(name string) string {
	var b strings.Builder
	for i := 0; i < len(name); i++ {
		if name[i] == '%' && i+2 < len(name) {
			if value, err := strconv.ParseUint(name[i+1:i+3], 16, 8); err == nil {
				b.WriteByte(byte(value))
				i += 2
				continue
			}
		}
		b.WriteByte(name[i])
	}
	return b.String()
}

// BranchNameOfRef maps a remote ref name to the `nodes.branch` value it
// stores: Git-backed refs are published as "git/<local branch>", while native
// snapshot/fork branches use their own name.
func BranchNameOfRef(ref string) string {
	return strings.TrimPrefix(ref, "git/")
}

func indexChecksum(v any) (string, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	return "sha256:" + HashBytes(raw), nil
}

// MarshalBranchIndex returns the canonical JSON with a fresh checksum.
func MarshalBranchIndex(idx BranchIndex) ([]byte, error) {
	idx.Schema = IndexSchema
	idx.Checksum = ""
	sum, err := indexChecksum(idx)
	if err != nil {
		return nil, err
	}
	idx.Checksum = sum
	return json.Marshal(idx)
}

// ParseBranchIndex decodes a remote index and verifies its checksum.
func ParseBranchIndex(data []byte) (BranchIndex, error) {
	var idx BranchIndex
	if err := json.Unmarshal(data, &idx); err != nil {
		return BranchIndex{}, fmt.Errorf("decode branch index: %w", err)
	}
	if idx.Schema > IndexSchema {
		return BranchIndex{}, fmt.Errorf("branch index schema %d is newer than supported %d", idx.Schema, IndexSchema)
	}
	if idx.Checksum != "" {
		stored := idx.Checksum
		idx.Checksum = ""
		want, err := indexChecksum(idx)
		if err != nil {
			return BranchIndex{}, err
		}
		if stored != want {
			return BranchIndex{}, fmt.Errorf("branch index checksum mismatch")
		}
		idx.Checksum = stored
	}
	if idx.Tip != "" {
		if err := ValidateBlockID("node-" + idx.Tip); err != nil {
			return BranchIndex{}, fmt.Errorf("branch index invalid tip: %w", err)
		}
	}
	for i := range idx.Nodes {
		if idx.Nodes[i].NodeID == "" {
			return BranchIndex{}, fmt.Errorf("branch index entry %d missing nodeId", i)
		}
		if err := ValidateBlockID("node-" + idx.Nodes[i].NodeID); err != nil {
			return BranchIndex{}, fmt.Errorf("branch index entry %d invalid nodeId: %w", i, err)
		}
	}
	return idx, nil
}

// MarshalBranchList returns the canonical JSON with a fresh checksum.
func MarshalBranchList(idx BranchListIndex) ([]byte, error) {
	idx.Schema = IndexSchema
	idx.Checksum = ""
	sum, err := indexChecksum(idx)
	if err != nil {
		return nil, err
	}
	idx.Checksum = sum
	return json.Marshal(idx)
}

// ParseBranchList decodes the project-level tip list.
func ParseBranchList(data []byte) (BranchListIndex, error) {
	var idx BranchListIndex
	if err := json.Unmarshal(data, &idx); err != nil {
		return BranchListIndex{}, fmt.Errorf("decode branch list: %w", err)
	}
	if idx.Schema > IndexSchema {
		return BranchListIndex{}, fmt.Errorf("branch list schema %d is newer than supported %d", idx.Schema, IndexSchema)
	}
	if idx.Checksum != "" {
		stored := idx.Checksum
		idx.Checksum = ""
		want, err := indexChecksum(idx)
		if err != nil {
			return BranchListIndex{}, err
		}
		if stored != want {
			return BranchListIndex{}, fmt.Errorf("branch list checksum mismatch")
		}
		idx.Checksum = stored
	}
	return idx, nil
}

// MarshalRefFile returns the ref JSON with a fresh checksum.
func MarshalRefFile(ref RefFile) ([]byte, error) {
	ref.Schema = IndexSchema
	ref.Checksum = ""
	sum, err := indexChecksum(ref)
	if err != nil {
		return nil, err
	}
	ref.Checksum = sum
	return json.Marshal(ref)
}

// ParseRefFile decodes a ref, accepting legacy files without schema/checksum.
func ParseRefFile(data []byte) (RefFile, error) {
	var ref RefFile
	if err := json.Unmarshal(data, &ref); err != nil {
		return RefFile{}, fmt.Errorf("decode ref: %w", err)
	}
	if ref.Schema > IndexSchema {
		return RefFile{}, fmt.Errorf("ref schema %d is newer than supported %d", ref.Schema, IndexSchema)
	}
	if ref.Checksum != "" {
		stored := ref.Checksum
		ref.Checksum = ""
		want, err := indexChecksum(ref)
		if err != nil {
			return RefFile{}, err
		}
		if stored != want {
			return RefFile{}, fmt.Errorf("ref checksum mismatch")
		}
		ref.Checksum = stored
	}
	return ref, nil
}
