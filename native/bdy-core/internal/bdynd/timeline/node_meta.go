package timeline

import "encoding/json"

// NodeMetaPath is an internal NodeBlock metadata path carrying the fields the
// block header has no room for: the commit message and the node kind. Like the
// git anchor it is an OpAttr, so worktree replay ignores it.
//
// Without this, a node block on the netdisk could not be turned back into a
// timeline row: `message` lived only in the local SQLite index, which is why a
// pull on another machine produced unnamed nodes.
const NodeMetaPath = ".bdynd/meta/node"

type nodeMetaPayload struct {
	Message string `json:"message,omitempty"`
	Kind    string `json:"kind,omitempty"`
	// MergeSources travels in the node block so a merge edge survives a pull
	// on another machine; the local SQLite index alone would lose it.
	MergeSources []string `json:"mergeSources,omitempty"`
}

func nodeMetaOp(n NodeMeta) (DeltaOp, bool) {
	if n.Message == "" && n.Kind == "" && len(n.MergeSources) == 0 {
		return DeltaOp{}, false
	}
	payload, err := json.Marshal(nodeMetaPayload{Message: n.Message, Kind: n.Kind, MergeSources: n.MergeSources})
	if err != nil {
		return DeltaOp{}, false
	}
	return DeltaOp{Op: OpAttr, Path: NodeMetaPath, ObjectID: string(payload)}, true
}

// NodeMetaFromOps recovers everything a NodeBlock can describe about its node.
// Header fields (id/parent/branch/seq/author/time) are decoded separately by
// the caller; here we add the git anchor and the node metadata op.
//
// A block written before the node meta op existed returns only the anchor
// fields, with an empty Message and Kind — callers treat that as a legacy node.
func NodeMetaFromOps(ops []DeltaOp) (NodeMeta, error) {
	out, err := GitAnchorFromOps(ops)
	if err != nil {
		return NodeMeta{}, err
	}
	for _, op := range ops {
		if op.Op != OpAttr || op.Path != NodeMetaPath || op.ObjectID == "" {
			continue
		}
		var meta nodeMetaPayload
		if err := json.Unmarshal([]byte(op.ObjectID), &meta); err != nil {
			return out, err
		}
		out.Message = meta.Message
		out.Kind = meta.Kind
		out.MergeSources = append([]string(nil), meta.MergeSources...)
		break
	}
	return out, nil
}
