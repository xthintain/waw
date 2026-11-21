package timeline

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"strings"
	"unicode"
)

// ConversationPath is the reserved worktree path for the session snapshot
// bound to a node. It is a normal DeltaOp upsert target — not a new table.
// Restore writes this file back and agent-service hydrates chat from the blob.
const ConversationPath = ".waw/conversation.json"

// ConversationOp builds the delta that binds a content-addressed conversation
// object to a node. The object lives in layout.objects + the objects table.
func ConversationOp(oid string) DeltaOp {
	return DeltaOp{Op: OpUpsert, Path: ConversationPath, ObjectID: oid}
}

// ConversationOIDFromOps returns the conversation object id recorded on a node
// block, or empty if this node has no bound transcript.
func ConversationOIDFromOps(ops []DeltaOp) string {
	for _, op := range ops {
		if op.Op == OpUpsert && op.Path == ConversationPath && op.ObjectID != "" {
			return op.ObjectID
		}
	}
	return ""
}

// ConversationObjectID hashes the opaque JSON payload the same way other
// timeline objects are addressed (sha256:hex).
func ConversationObjectID(payload []byte) string {
	sum := sha256.Sum256(payload)
	return "sha256:" + hex.EncodeToString(sum[:])
}

// LoadConversationJSONEnsured loads a node conversation, fetching a missing
// node block or conversation object from the configured remote before checking
// the content-addressed payload. A node without a conversation returns nil.
func (s *Store) LoadConversationJSONEnsured(ctx context.Context, nodeID string) ([]byte, error) {
	blockID, err := s.DB.NodeBlockID(nodeID)
	if err != nil || blockID == "" {
		return nil, err
	}
	blockPath := s.findLocalBlock(blockID)
	if blockPath == "" {
		blockPath, err = s.DownloadBlock(ctx, blockID)
		if err != nil {
			return nil, err
		}
	}
	data, err := os.ReadFile(blockPath)
	if err != nil {
		return nil, err
	}
	_, ops, _, err := decodeNodeBlock(data)
	if err != nil {
		return nil, err
	}
	oid := ConversationOIDFromOps(ops)
	if oid == "" {
		return nil, nil
	}
	return s.EnsureContentObject(ctx, oid)
}

// LatestNode returns the node with the greatest TimestampMs (ties: higher Seq,
// then CommitID). Nil if the slice is empty.
func LatestNode(nodes []NodeMeta) *NodeMeta {
	var best *NodeMeta
	for i := range nodes {
		n := &nodes[i]
		if best == nil {
			best = n
			continue
		}
		if n.TimestampMs > best.TimestampMs {
			best = n
			continue
		}
		if n.TimestampMs == best.TimestampMs {
			if n.Seq > best.Seq || (n.Seq == best.Seq && n.CommitID > best.CommitID) {
				best = n
			}
		}
	}
	return best
}

// LatestNativeNode is LatestNode over native/legacy snapshots only. Git pointer
// nodes follow the Git DAG and must not force engineering-tree forks.
func LatestNativeNode(nodes []NodeMeta) *NodeMeta {
	filtered := make([]NodeMeta, 0, len(nodes))
	for _, n := range nodes {
		if n.IsNative() {
			filtered = append(filtered, n)
		}
	}
	return LatestNode(filtered)
}

// LatestNativeNodeOnBranch returns the newest native snapshot recorded on one
// branch, or nil when that branch has none. Git pointer nodes do not count.
func (s *Store) LatestNativeNodeOnBranch(branch string) (*NodeMeta, error) {
	if branch == "" {
		return nil, nil
	}
	nodes, err := s.ListAllNodes()
	if err != nil {
		return nil, err
	}
	filtered := make([]NodeMeta, 0, len(nodes))
	for _, n := range nodes {
		if n.IsNative() && n.Branch == branch {
			filtered = append(filtered, n)
		}
	}
	return LatestNode(filtered), nil
}

// MustFork reports whether a native snapshot whose parent is `parent` must open
// a new branch. Git pointer parents never fork. Native parents fork when they
// are not the latest native node.
func MustFork(parent *NodeMeta, latestNative *NodeMeta) bool {
	if parent == nil || parent.IsGitCommit() {
		return false
	}
	if latestNative == nil {
		return false
	}
	return parent.CommitID != latestNative.CommitID
}

// ForkBranchName derives a refs name for a new branch from the commit message.
func ForkBranchName(message string, parentID string) string {
	slug := slugBranch(message)
	short := parentID
	if i := strings.LastIndex(parentID, ":"); i >= 0 && i+1 < len(parentID) {
		short = parentID[i+1:]
	}
	if len(short) > 8 {
		short = short[:8]
	}
	if slug == "" {
		slug = "fork"
	}
	return fmt.Sprintf("%s-%s", slug, short)
}

func slugBranch(s string) string {
	s = strings.TrimSpace(strings.ToLower(s))
	var b strings.Builder
	lastDash := false
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
			lastDash = false
			continue
		}
		if !lastDash && b.Len() > 0 {
			b.WriteByte('-')
			lastDash = true
		}
	}
	out := strings.Trim(b.String(), "-")
	if len(out) > 24 {
		out = out[:24]
		out = strings.Trim(out, "-")
	}
	return out
}
