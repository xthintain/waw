package bdynd

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"time"

	"baiduyunStorage/internal/bdynd/timeline"
)

func rootLogID(root string) string {
	sum := sha256.Sum256([]byte(root))
	return hex.EncodeToString(sum[:])[:12]
}

// MountResult is the local outcome of opening a project as an engineering tree.
type MountResult struct {
	Origin            string
	BackupOnce        bool
	BackupManifestOID string
	ObjectIDs         []string
	Imported          int
	AlreadyBackedUp   bool
}

// MountEngineeringTree applies origin strategy: fresh git init, git log import,
// or resume. File backup runs at most once per project.
func MountEngineeringTree(ctx context.Context, r Repo, store *timeline.Store) (MountResult, error) {
	if store == nil {
		return MountResult{}, fmt.Errorf("timeline store is required")
	}
	origin, err := ProbeOrigin(r.Root)
	if err != nil {
		return failMount(ctx, store, r.Root, MountResult{}, err)
	}
	prev, _ := ReadOriginState(r)
	out := MountResult{Origin: origin, BackupOnce: prev.BackupOnce, BackupManifestOID: prev.BackupManifestOid}

	switch origin {
	case OriginFreshInit:
		if !HasGit(r.Root) {
			if err := EnsureInitialGitCommit(r.Root, r); err != nil {
				return failMount(ctx, store, r.Root, out, err)
			}
		}
		n, err := ImportLocalGitHistory(ctx, r, store)
		if err != nil {
			return failMount(ctx, store, r.Root, out, err)
		}
		out.Imported = n
	case OriginGitImport, OriginAgentResume:
		n, err := ImportLocalGitHistory(ctx, r, store)
		if err != nil {
			return failMount(ctx, store, r.Root, out, err)
		}
		out.Imported = n
	default:
		return failMount(ctx, store, r.Root, out, fmt.Errorf("unknown engineering-tree origin %q", origin))
	}

	if _, err := MaterializeTimelineRootManifests(ctx, r, store); err != nil {
		return failMount(ctx, store, r.Root, out, err)
	}

	if err := EnsureBranchWorktrees(r); err != nil {
		return failMount(ctx, store, r.Root, out, err)
	}

	shouldBackup := !prev.BackupOnce
	if shouldBackup {
		ref, refs, err := CaptureLocalBranchTipUnion(ctx, r, store)
		if err != nil {
			return failMount(ctx, store, r.Root, out, err)
		}
		oids := make([]string, 0, len(refs))
		for _, item := range refs {
			oids = append(oids, item.ObjectID)
		}
		out.BackupOnce = true
		out.BackupManifestOID = ref.ObjectID
		out.ObjectIDs = oids
		prev.BackupOnce = true
		prev.BackupManifestOid = ref.ObjectID
		prev.BackupAtMs = time.Now().UnixMilli()
	} else {
		out.AlreadyBackedUp = prev.BackupOnce
	}

	if prev.Origin == "" {
		prev.Origin = origin
	}
	if err := WriteOriginState(r, prev); err != nil {
		return failMount(ctx, store, r.Root, out, err)
	}
	out.Origin = prev.Origin
	out.BackupOnce = prev.BackupOnce
	out.BackupManifestOID = prev.BackupManifestOid
	logMount(ctx, store, r.Root, timeline.LevelInfo, "tree.mount.done", "engineering tree mounted", out, false)
	return out, nil
}

func failMount(ctx context.Context, store *timeline.Store, root string, out MountResult, err error) (MountResult, error) {
	logMount(ctx, store, root, timeline.LevelError, "tree.mount.fail", "engineering tree mount failed", out, true)
	return out, err
}

func logMount(ctx context.Context, store *timeline.Store, root string, level timeline.LogLevel, op, message string, out MountResult, failed bool) {
	if store == nil || store.Log == nil {
		return
	}
	backupOnce := out.BackupOnce
	fields := timeline.SafeLogFields{
		RootID:     rootLogID(root),
		Origin:     out.Origin,
		Imported:   out.Imported,
		BackupOnce: &backupOnce,
	}
	if failed {
		fields.ErrorKind = "mount"
	}
	store.Log.Log(ctx, timeline.LogEvent{Level: level, Op: op, Message: message, Fields: fields})
}
