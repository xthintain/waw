package timeline

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
	"time"
)

// BlockMeta is the data-layer metadata for one timeline block. The byte-level
// layout of the block is defined by the block format contract, not here.
type BlockMeta struct {
	ID         string
	Kind       Kind
	State      BlockState
	Size       int64
	SHA256     string
	RemotePath string
	CreatedAt  time.Time
}

func NewBlockMeta(id string, kind Kind) BlockMeta {
	return BlockMeta{ID: id, Kind: kind, State: StatePending, CreatedAt: time.Now().UTC()}
}

// BlockID builds a stable human-readable block id for archive/segment/checkpoint
// blocks. Node ids are content-addressed by the commit hash instead.
func BlockID(kind Kind, project string, from, to uint64) string {
	safeProject := sanitizeBlockProject(project)
	switch kind {
	case KindArchive:
		return fmt.Sprintf("archive-%s-%06d-%06d", safeProject, from, to)
	case KindSegment:
		return fmt.Sprintf("segment-%s-%06d-%06d", safeProject, from, to)
	case KindCheckpoint:
		return fmt.Sprintf("checkpoint-%s-%06d", safeProject, from)
	default:
		return ""
	}
}

// sanitizeBlockProject folds separators / dot-dot / control characters in a
// branch-derived block id component so BlockID output always passes
// ValidateBlockID (branch names like git/main are common).
func sanitizeBlockProject(project string) string {
	var b strings.Builder
	for _, r := range project {
		switch {
		case r == '/' || r == '\\' || r == 0 || r < 0x20 || r == 0x7f:
			b.WriteByte('_')
		default:
			b.WriteRune(r)
		}
	}
	out := b.String()
	out = strings.ReplaceAll(out, "..", "__")
	if out == "" {
		return "unknown"
	}
	return out
}

// HashBytes returns the lowercase hex SHA-256 of data, used as the strong
// block/object content identifier.
func HashBytes(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
