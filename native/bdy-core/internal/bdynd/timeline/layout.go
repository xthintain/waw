package timeline

import (
	"fmt"
	"path/filepath"
	"strings"
)

const (
	DirRefs        = "refs"
	DirTimelines   = "timelines"
	DirCheckpoints = "checkpoints"
	DirArchives    = "archives"
	DirPending     = "pending"
	DirObjects     = "objects"
	DirCache       = "cache"
)

// Layout describes local working directories under the timeline root. The
// timeline root lives inside the repository, for example
// <repo>/.bdynd/timeline.
type Layout struct {
	Root string
}

func NewLayout(root string) Layout {
	return Layout{Root: root}
}

func (l Layout) RefsDir() string        { return filepath.Join(l.Root, DirRefs) }
func (l Layout) TimelinesDir() string   { return filepath.Join(l.Root, DirTimelines) }
func (l Layout) CheckpointsDir() string { return filepath.Join(l.Root, DirCheckpoints) }
func (l Layout) ArchivesDir() string    { return filepath.Join(l.Root, DirArchives) }
func (l Layout) PendingDir() string     { return filepath.Join(l.Root, DirPending) }
func (l Layout) ObjectsDir() string     { return filepath.Join(l.Root, DirObjects) }
func (l Layout) CacheDir() string       { return filepath.Join(l.Root, DirCache) }

func (l Layout) AuditDir() string { return filepath.Join(l.Root, legacyAuditDirName) }

func (l Layout) Dirs() []string {
	return []string{
		l.RefsDir(),
		l.TimelinesDir(),
		l.CheckpointsDir(),
		l.ArchivesDir(),
		l.PendingDir(),
		l.ObjectsDir(),
		l.CacheDir(),
	}
}

// LocalFileName maps an object or block ID onto a filesystem-safe file name.
//
// IDs are protocol values: content objects are `sha256:<hex>`, node blocks are
// `node-sha256:<hex>` / `node-git:<sha>`, and branch-derived block IDs can
// contain `/`. Windows cannot create a file name containing `:` (it becomes an
// NTFS alternate data stream, so the write lands on the base file and a later
// rename fails) and a separator would silently create a directory. Encoding
// only changes the local name — ObjectID/NodeID and every remote path stay
// unchanged. IDs without those characters are returned byte-identical, so
// existing POSIX `.bdynd` directories keep resolving (readers also fall back to
// the legacy name; see Layout.LegacyObjectPath and Store.findLocalBlock).
func LocalFileName(id string) string {
	return strings.NewReplacer(":", "_", "/", "_", "\\", "_").Replace(id)
}

// ObjectPath returns the local payload path for a content-addressed object id.
func (l Layout) ObjectPath(oid string) string {
	return filepath.Join(l.ObjectsDir(), LocalFileName(oid))
}

// LegacyObjectPath is the pre-encoding object path. It exists only so a store
// written before LocalFileName was introduced can still be read and migrated.
func (l Layout) LegacyObjectPath(oid string) string {
	if ValidateObjectID(oid) != nil {
		return ""
	}
	return filepath.Join(l.ObjectsDir(), oid)
}

// RemoteLayout describes the remote (Baidu Netdisk) layout for one project.
// Remote paths are slash-separated cloud paths.
type RemoteLayout struct {
	Root string
}

func NewRemoteLayout(root string) RemoteLayout {
	return RemoteLayout{Root: strings.TrimRight(root, "/")}
}

func (r RemoteLayout) RefsDir() string      { return r.Root + "/refs" }
func (r RemoteLayout) TimelinesDir() string { return r.Root + "/timelines" }
func (r RemoteLayout) CheckpointsDir() string {
	return r.Root + "/checkpoints"
}
func (r RemoteLayout) ArchivesDir() string { return r.Root + "/archives" }

func (r RemoteLayout) RefPath(branch string) string {
	return fmt.Sprintf("%s/heads/%s.json", r.RefsDir(), BranchFileName(branch))
}

func (r RemoteLayout) TimelinePath(branch string) string {
	return fmt.Sprintf("%s/%s%s.json", r.TimelinesDir(), branchIndexPrefix, BranchFileName(branch))
}

// BranchesListPath is the project-level branch tip list.
func (r RemoteLayout) BranchesListPath() string {
	return fmt.Sprintf("%s/%s", r.TimelinesDir(), BranchesIndexName)
}

// ProjectPath is the remote project identity file.
func (r RemoteLayout) ProjectPath() string {
	return r.Root + "/project.json"
}

func (r RemoteLayout) ArchivePackPath(id string) string {
	return fmt.Sprintf("%s/%s.pack.zst", r.ArchivesDir(), remoteFileName(id))
}

// NodeBlockPath is where a node's standalone block lives on the remote.
func (r RemoteLayout) NodeBlockPath(nodeID string) string {
	return fmt.Sprintf("%s/%s.block", r.ArchivesDir(), remoteFileName("node-"+nodeID))
}

func (r RemoteLayout) ArchiveIndexPath(id string) string {
	return fmt.Sprintf("%s/%s.index.json", r.ArchivesDir(), remoteFileName(id))
}

func (r RemoteLayout) CheckpointPackPath(id string) string {
	return fmt.Sprintf("%s/%s.pack.zst", r.CheckpointsDir(), remoteFileName(id))
}
