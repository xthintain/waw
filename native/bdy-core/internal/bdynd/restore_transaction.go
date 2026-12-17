package bdynd

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"baiduyunStorage/internal/bdynd/timeline"
)

const restoreJournalFileName = "restore-transaction.json"

const (
	RestorePhaseNone      = "none"
	RestorePhasePrepared  = "prepared"
	RestorePhaseApplied   = "applied"
	RestorePhaseCommitted = "committed"
)

// WorkingTreeRestoreTransaction stages a verified manifest restore without
// touching the worktree. Its state is journaled below .bdynd so a later
// process can either roll an unfinished transaction back or finalize one whose
// files/refs have already committed.
type WorkingTreeRestoreTransaction struct {
	repo     Repo
	manifest SnapshotManifest
	stage    string
	backup   string
	moved    []string
	applied  []string
	phase    string
	closed   bool
}

type restoreJournal struct {
	Phase   string   `json:"phase"`
	Stage   string   `json:"stage"`
	Backup  string   `json:"backup,omitempty"`
	Moved   []string `json:"moved,omitempty"`
	Applied []string `json:"applied,omitempty"`
}

func (r Repo) restoreJournalPath() string { return filepath.Join(r.Dir, restoreJournalFileName) }

func (r Repo) restoreJournalRelPath() string { return DirName + "/" + restoreJournalFileName }

func (r Repo) readRestoreJournalFile() ([]byte, error) {
	return ReadFileNoFollow(r.Root, r.restoreJournalRelPath())
}

func parseRestoreJournal(r Repo, data []byte) (restoreJournal, error) {
	var journal restoreJournal
	if err := json.Unmarshal(data, &journal); err != nil {
		return restoreJournal{}, fmt.Errorf("read restore journal: %w", err)
	}
	return validateRestoreJournal(r, journal)
}

func quarantineRestoreJournal(r Repo, cause error) error {
	path := r.restoreJournalPath()
	dest := path + ".invalid"
	_ = os.Remove(dest)
	if err := os.Rename(path, dest); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("%w (quarantine failed: %v)", cause, err)
	}
	return fmt.Errorf("%w; invalid journal quarantined", cause)
}

func sameCleanPath(a, b string) bool {
	ca, cb := filepath.Clean(a), filepath.Clean(b)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(ca, cb)
	}
	return ca == cb
}

// validateRestoreTempDir confines a journaled staging/backup directory to a
// freshly created sibling of the project root with the expected prefix. The
// directory itself must not be a symbolic link.
func validateRestoreTempDir(r Repo, raw, prefix string) (string, error) {
	if raw == "" {
		return "", fmt.Errorf("empty temporary directory")
	}
	var candidate string
	if !filepath.IsAbs(raw) {
		// Accept .bdynd/<prefixed-name> relative journals (both historical
		// schemas) but resolve them strictly below the repository metadata
		// directory so a forged journal cannot point anywhere else.
		clean, err := normalizeRestoreRelPath(runtime.GOOS, raw)
		if err != nil {
			return "", fmt.Errorf("must be an absolute path or inside %s: %w", DirName, err)
		}
		parts := strings.Split(clean, "/")
		if len(parts) != 2 || parts[0] != DirName {
			return "", fmt.Errorf("must be directly inside %s", DirName)
		}
		base := parts[1]
		if !strings.HasPrefix(base, prefix) || len(base) == len(prefix) {
			return "", fmt.Errorf("unexpected temporary directory prefix %q", base)
		}
		if err := EnsureNoSymlinkComponents(r.Root, clean); err != nil {
			return "", err
		}
		candidate = filepath.Join(r.Root, filepath.FromSlash(clean))
	} else {
		clean := filepath.Clean(raw)
		if !sameCleanPath(clean, raw) {
			return "", fmt.Errorf("path is not clean")
		}
		rootParent := filepath.Dir(filepath.Clean(r.Root))
		if !sameCleanPath(filepath.Dir(clean), rootParent) {
			return "", fmt.Errorf("must be a sibling of the project root")
		}
		if sameCleanPath(clean, filepath.Clean(r.Root)) {
			return "", fmt.Errorf("must not be the project root")
		}
		base := filepath.Base(clean)
		if !strings.HasPrefix(base, prefix) || len(base) == len(prefix) {
			return "", fmt.Errorf("unexpected temporary directory prefix %q", base)
		}
		candidate = clean
	}
	info, err := os.Lstat(candidate)
	if err != nil {
		if os.IsNotExist(err) {
			return candidate, nil
		}
		return "", err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return "", fmt.Errorf("must not be a symbolic link")
	}
	if !info.IsDir() {
		return "", fmt.Errorf("must be a directory")
	}
	return candidate, nil
}

func validateRestoreJournal(r Repo, journal restoreJournal) (restoreJournal, error) {
	switch journal.Phase {
	case RestorePhasePrepared, RestorePhaseApplied, RestorePhaseCommitted:
	default:
		return restoreJournal{}, fmt.Errorf("invalid restore journal phase %q", journal.Phase)
	}
	stage, err := validateRestoreTempDir(r, journal.Stage, ".bdynd-restore-stage-")
	if err != nil {
		return restoreJournal{}, fmt.Errorf("invalid restore journal stage: %w", err)
	}
	journal.Stage = stage
	if journal.Backup != "" {
		backup, err := validateRestoreTempDir(r, journal.Backup, ".bdynd-restore-backup-")
		if err != nil {
			return restoreJournal{}, fmt.Errorf("invalid restore journal backup: %w", err)
		}
		journal.Backup = backup
	}
	moved := make([]string, 0, len(journal.Moved))
	for _, rel := range journal.Moved {
		clean, err := ValidateRestorePathForHost(rel, IgnoreMatcher{})
		if err != nil {
			return restoreJournal{}, fmt.Errorf("invalid restore journal moved path %q: %w", rel, err)
		}
		moved = append(moved, clean)
	}
	journal.Moved = moved
	applied := make([]string, 0, len(journal.Applied))
	for _, rel := range journal.Applied {
		clean, err := ValidateRestorePathForHost(rel, IgnoreMatcher{})
		if err != nil {
			return restoreJournal{}, fmt.Errorf("invalid restore journal applied path %q: %w", rel, err)
		}
		applied = append(applied, clean)
	}
	journal.Applied = applied
	return journal, nil
}

// PendingWorkingTreeRestorePhase reports the durable state of an interrupted
// restore. Missing journal is RestorePhaseNone.
func PendingWorkingTreeRestorePhase(r Repo) (string, error) {
	data, err := r.readRestoreJournalFile()
	if os.IsNotExist(err) {
		return RestorePhaseNone, nil
	}
	if err != nil {
		return RestorePhaseNone, err
	}
	journal, err := parseRestoreJournal(r, data)
	if err != nil {
		return RestorePhaseNone, quarantineRestoreJournal(r, err)
	}
	return journal.Phase, nil
}

// RecoverPendingWorkingTreeRestore rolls an unfinished native restore back to
// the pre-restore worktree. A committed transaction is intentionally retained:
// its agent-side saga must decide to finalize it, not silently undo already
// committed files/refs.
func RecoverPendingWorkingTreeRestore(r Repo) error {
	data, err := r.readRestoreJournalFile()
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	journal, err := parseRestoreJournal(r, data)
	if err != nil {
		return quarantineRestoreJournal(r, err)
	}
	if journal.Phase == RestorePhaseCommitted {
		return nil
	}
	tx := &WorkingTreeRestoreTransaction{
		repo: r, stage: journal.Stage, backup: journal.Backup,
		moved: journal.Moved, applied: journal.Applied, phase: journal.Phase,
	}
	return tx.Rollback()
}

// FinalizeCommittedWorkingTreeRestore removes the durable files for a restore
// whose file/ref commit already succeeded. It rejects noncommitted journals.
func FinalizeCommittedWorkingTreeRestore(r Repo) error {
	data, err := r.readRestoreJournalFile()
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	journal, err := parseRestoreJournal(r, data)
	if err != nil {
		return quarantineRestoreJournal(r, err)
	}
	if journal.Phase != RestorePhaseCommitted {
		return fmt.Errorf("cannot finalize restore journal in phase %q", journal.Phase)
	}
	if err := os.RemoveAll(journal.Stage); err != nil {
		return err
	}
	if journal.Backup != "" {
		if err := os.RemoveAll(journal.Backup); err != nil {
			return err
		}
	}
	if err := os.Remove(r.restoreJournalPath()); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

// PrepareWorkingTreeManifestRestore downloads and verifies every manifest
// object into a sibling staging directory. The repository worktree and refs
// are unchanged until Apply is called.
func PrepareWorkingTreeManifestRestore(ctx context.Context, r Repo, store *timeline.Store, manifestOID string) (*WorkingTreeRestoreTransaction, error) {
	if store == nil || manifestOID == "" {
		return nil, fmt.Errorf("timeline store and manifest oid are required")
	}
	if err := RecoverPendingWorkingTreeRestore(r); err != nil {
		return nil, fmt.Errorf("recover interrupted restore: %w", err)
	}
	phase, err := PendingWorkingTreeRestorePhase(r)
	if err != nil {
		return nil, err
	}
	if phase == RestorePhaseCommitted {
		return nil, fmt.Errorf("committed restore requires finalize before preparing another restore")
	}
	if _, err := store.EnsureContentObject(ctx, manifestOID); err != nil {
		return nil, fmt.Errorf("download manifest: %w", err)
	}
	manifest, err := ReadSnapshotManifest(store, manifestOID)
	if err != nil {
		return nil, err
	}
	ignore, err := LoadIgnore(r)
	if err != nil {
		return nil, err
	}
	for i := range manifest.Files {
		clean, err := ValidateRestorePathForHost(manifest.Files[i].Path, ignore)
		if err != nil {
			return nil, fmt.Errorf("unsafe restore path %q: %w", manifest.Files[i].Path, err)
		}
		manifest.Files[i].Path = clean
	}
	stage, err := os.MkdirTemp(filepath.Dir(r.Root), ".bdynd-restore-stage-")
	if err != nil {
		return nil, err
	}
	tx := &WorkingTreeRestoreTransaction{repo: r, manifest: manifest, stage: stage, phase: RestorePhasePrepared}
	if err := tx.saveJournal(); err != nil {
		_ = tx.Abort()
		return nil, err
	}
	for _, entry := range manifest.Files {
		data, err := store.EnsureContentObject(ctx, entry.OID)
		if err != nil {
			_ = tx.Abort()
			return nil, fmt.Errorf("download %s: %w", entry.Path, err)
		}
		sum := sha256.Sum256(data)
		if int64(len(data)) != entry.Size || hex.EncodeToString(sum[:]) != entry.SHA256 {
			_ = tx.Abort()
			return nil, fmt.Errorf("snapshot object integrity mismatch for %s", entry.Path)
		}
		path := filepath.Join(stage, filepath.FromSlash(entry.Path))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			_ = tx.Abort()
			return nil, err
		}
		if err := os.WriteFile(path, data, os.FileMode(entry.Mode)&0o777); err != nil {
			_ = tx.Abort()
			return nil, err
		}
	}
	return tx, nil
}

// Apply moves managed worktree files to a private backup and moves staged
// files into place. It retains the backup until the caller marks/finishes its
// matching metadata commit.
func (tx *WorkingTreeRestoreTransaction) Apply() error {
	if tx == nil || tx.closed {
		return fmt.Errorf("restore transaction is closed")
	}
	if tx.phase == RestorePhaseApplied || tx.phase == RestorePhaseCommitted {
		return nil
	}
	ignore, err := LoadIgnore(tx.repo)
	if err != nil {
		return err
	}
	for i := range tx.manifest.Files {
		clean, err := ValidateRestorePathForHost(tx.manifest.Files[i].Path, ignore)
		if err != nil {
			return fmt.Errorf("unsafe restore path %q: %w", tx.manifest.Files[i].Path, err)
		}
		tx.manifest.Files[i].Path = clean
	}
	current, err := snapshotRegularFiles(tx.repo.Root, ignore)
	if err != nil {
		return err
	}
	wanted := make(map[string]struct{}, len(tx.manifest.Files))
	for _, entry := range tx.manifest.Files {
		wanted[entry.Path] = struct{}{}
	}
	backup, err := os.MkdirTemp(filepath.Dir(tx.repo.Root), ".bdynd-restore-backup-")
	if err != nil {
		return err
	}
	tx.backup = backup
	if err := tx.saveJournal(); err != nil {
		return err
	}
	for rel := range current {
		if _, keep := wanted[rel]; keep {
			continue
		}
		tx.moved = append(tx.moved, rel)
		if err := tx.saveJournal(); err != nil {
			return err
		}
		if err := moveToBackup(tx.repo.Root, tx.backup, rel); err != nil {
			_ = tx.Rollback()
			return err
		}
	}
	for _, entry := range tx.manifest.Files {
		if _, exists := current[entry.Path]; exists {
			tx.moved = append(tx.moved, entry.Path)
			if err := tx.saveJournal(); err != nil {
				return err
			}
			if err := moveToBackup(tx.repo.Root, tx.backup, entry.Path); err != nil {
				_ = tx.Rollback()
				return err
			}
		}
		if err := EnsureNoSymlinkComponents(tx.repo.Root, entry.Path); err != nil {
			_ = tx.Rollback()
			return err
		}
		dest := filepath.Join(tx.repo.Root, filepath.FromSlash(entry.Path))
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			_ = tx.Rollback()
			return err
		}
		if err := EnsureNoSymlinkComponents(tx.repo.Root, entry.Path); err != nil {
			_ = tx.Rollback()
			return err
		}
		tx.applied = append(tx.applied, entry.Path)
		if err := tx.saveJournal(); err != nil {
			return err
		}
		if err := os.Rename(filepath.Join(tx.stage, filepath.FromSlash(entry.Path)), dest); err != nil {
			_ = tx.Rollback()
			return err
		}
	}
	tx.phase = RestorePhaseApplied
	return tx.saveJournal()
}

// MarkCommitted records that file/checkout metadata updates succeeded. The
// journal remains until the agent-side saga acknowledges and calls Finalize.
func (tx *WorkingTreeRestoreTransaction) MarkCommitted() error {
	if tx == nil || tx.closed || tx.phase != RestorePhaseApplied {
		return fmt.Errorf("restore transaction is not applied")
	}
	tx.phase = RestorePhaseCommitted
	return tx.saveJournal()
}

// Finalize removes backup/stage after the cross-process saga has acknowledged
// a committed transaction.
func (tx *WorkingTreeRestoreTransaction) Finalize() error {
	if tx == nil || tx.closed || tx.phase != RestorePhaseCommitted {
		return fmt.Errorf("restore transaction is not committed")
	}
	tx.closed = true
	return FinalizeCommittedWorkingTreeRestore(tx.repo)
}

// Rollback restores all originals and removes every already-applied staged
// file. It is used when a later ref/checkout update fails or a new process
// detects a durable unfinished restore journal.
func (tx *WorkingTreeRestoreTransaction) Rollback() error {
	if tx == nil || tx.closed {
		return nil
	}
	phase := tx.phase
	if phase == "" {
		phase = RestorePhasePrepared
	}
	journal, err := validateRestoreJournal(tx.repo, restoreJournal{
		Phase: phase, Stage: tx.stage, Backup: tx.backup, Moved: tx.moved, Applied: tx.applied,
	})
	if err != nil {
		return fmt.Errorf("refuse to roll back unsafe restore journal: %w", err)
	}
	tx.stage, tx.backup = journal.Stage, journal.Backup
	tx.moved, tx.applied = journal.Moved, journal.Applied
	var firstErr error
	for i := len(tx.applied) - 1; i >= 0; i-- {
		rel := tx.applied[i]
		if err := EnsureNoSymlinkComponents(tx.repo.Root, rel); err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		if err := os.Remove(filepath.Join(tx.repo.Root, filepath.FromSlash(rel))); err != nil && !os.IsNotExist(err) && firstErr == nil {
			firstErr = err
		}
	}
	for i := len(tx.moved) - 1; i >= 0; i-- {
		rel := tx.moved[i]
		if err := EnsureNoSymlinkComponents(tx.repo.Root, rel); err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		if tx.backup == "" {
			if firstErr == nil {
				firstErr = fmt.Errorf("restore journal has moved paths but no backup directory")
			}
			continue
		}
		if err := EnsureNoSymlinkComponents(tx.backup, rel); err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		dest := filepath.Join(tx.repo.Root, filepath.FromSlash(rel))
		backupPath := filepath.Join(tx.backup, filepath.FromSlash(rel))
		info, err := os.Lstat(backupPath)
		if os.IsNotExist(err) {
			continue
		} else if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			if firstErr == nil {
				firstErr = fmt.Errorf("refusing non-regular restore backup %q", rel)
			}
			continue
		}
		if err := os.Remove(dest); err != nil && !os.IsNotExist(err) && firstErr == nil {
			firstErr = err
		}
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil && firstErr == nil {
			firstErr = err
		}
		if err := EnsureNoSymlinkComponents(tx.repo.Root, rel); err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		if err := os.Rename(backupPath, dest); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	tx.closed = true
	if err := os.RemoveAll(tx.stage); err != nil && firstErr == nil {
		firstErr = err
	}
	if tx.backup != "" {
		if err := os.RemoveAll(tx.backup); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if err := os.Remove(tx.repo.restoreJournalPath()); err != nil && !os.IsNotExist(err) && firstErr == nil {
		firstErr = err
	}
	return firstErr
}

// Commit remains a standalone compatibility convenience: apply, mark, finish.
func (tx *WorkingTreeRestoreTransaction) Commit() error {
	if err := tx.Apply(); err != nil {
		return err
	}
	if err := tx.MarkCommitted(); err != nil {
		return err
	}
	return tx.Finalize()
}

// Abort discards prepared data before Apply, or rolls back after Apply. It must
// not be used after MarkCommitted; a committed transaction is finalized by the
// agent saga, not silently undone.
func (tx *WorkingTreeRestoreTransaction) Abort() error {
	if tx == nil || tx.closed {
		return nil
	}
	if tx.phase == RestorePhaseCommitted {
		return fmt.Errorf("cannot abort committed restore transaction")
	}
	if tx.phase == RestorePhaseApplied || tx.backup != "" {
		return tx.Rollback()
	}
	if tx.stage != "" {
		if _, err := validateRestoreTempDir(tx.repo, tx.stage, ".bdynd-restore-stage-"); err != nil {
			tx.closed = true
			return err
		}
	}
	tx.closed = true
	stageErr := os.RemoveAll(tx.stage)
	journalErr := os.Remove(tx.repo.restoreJournalPath())
	if stageErr != nil {
		return stageErr
	}
	if journalErr != nil && !os.IsNotExist(journalErr) {
		return journalErr
	}
	return nil
}

func (tx *WorkingTreeRestoreTransaction) saveJournal() error {
	journal := restoreJournal{Phase: tx.phase, Stage: tx.stage, Backup: tx.backup, Moved: tx.moved, Applied: tx.applied}
	data, err := json.Marshal(journal)
	if err != nil {
		return err
	}
	return WriteFileNoFollow(tx.repo.Root, tx.repo.restoreJournalRelPath(), append(data, '\n'), 0o600)
}
