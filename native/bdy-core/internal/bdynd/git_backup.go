package bdynd

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"

	"baiduyunStorage/internal/bdynd/timeline"
)

const backupOnceBlockID = "backup-once"

// CaptureLocalBranchTipUnion stores the filtered file union of every local
// branch tip once. Historical commits are not snapshotted.
func CaptureLocalBranchTipUnion(ctx context.Context, r Repo, store *timeline.Store) (timeline.ObjectRef, []timeline.ObjectRef, error) {
	if store == nil {
		return timeline.ObjectRef{}, nil, fmt.Errorf("timeline store is required")
	}
	tips, err := localBranchTips(r.Root)
	if err != nil {
		return timeline.ObjectRef{}, nil, err
	}
	if len(tips) == 0 {
		return timeline.ObjectRef{}, nil, fmt.Errorf("no local branches to back up")
	}
	files := map[string]SnapshotFileEntry{}
	refByOID := map[string]timeline.ObjectRef{}
	for _, tip := range tips {
		manRef, refs, err := CaptureGitCommitManifest(ctx, r, store, tip.SHA)
		if err != nil {
			return timeline.ObjectRef{}, nil, fmt.Errorf("capture tip %s: %w", tip.Name, err)
		}
		payload, err := store.ReadContentObject(manRef.ObjectID)
		if err != nil {
			return timeline.ObjectRef{}, nil, err
		}
		var man SnapshotManifest
		if err := json.Unmarshal(payload, &man); err != nil {
			return timeline.ObjectRef{}, nil, err
		}
		for _, file := range man.Files {
			key := tip.Name + "/" + file.Path
			files[key] = SnapshotFileEntry{
				Path: key, OID: file.OID, SHA256: file.SHA256, Size: file.Size, Mode: file.Mode,
			}
		}
		for _, ref := range refs {
			refByOID[ref.ObjectID] = ref
		}
	}
	union := SnapshotManifest{Version: 1}
	for _, file := range files {
		union.Files = append(union.Files, file)
	}
	sort.Slice(union.Files, func(i, j int) bool { return union.Files[i].Path < union.Files[j].Path })
	payload, err := json.Marshal(union)
	if err != nil {
		return timeline.ObjectRef{}, nil, err
	}
	unionRef, err := store.WriteContentObject(payload, backupOnceBlockID)
	if err != nil {
		return timeline.ObjectRef{}, nil, err
	}
	out := make([]timeline.ObjectRef, 0, len(refByOID)+1)
	for _, ref := range refByOID {
		if err := store.DB.RecordObject(ref, backupOnceBlockID); err != nil {
			return timeline.ObjectRef{}, nil, err
		}
		out = append(out, ref)
	}
	if err := store.DB.RecordObject(unionRef, backupOnceBlockID); err != nil {
		return timeline.ObjectRef{}, nil, err
	}
	return unionRef, append(out, unionRef), nil
}
