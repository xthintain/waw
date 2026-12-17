package timeline

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
)

// WriteContentObject stores opaque payload bytes in the timeline's
// content-addressed object area. blockID is optional: manifests are indexed by
// their owning node later, while the payload must be available before FlushNode.
func (s *Store) WriteContentObject(payload []byte, blockID string) (ObjectRef, error) {
	sum := HashBytes(payload)
	oid := "sha256:" + sum
	if err := ValidateObjectID(oid); err != nil {
		return ObjectRef{}, err
	}
	path := s.Layout.ObjectPath(oid)
	// Content-addressed objects are immutable: skip redundant disk rewrites when
	// the exact object already exists as a regular file with matching length.
	if info, err := os.Lstat(path); err == nil && info.Mode().IsRegular() && info.Size() == int64(len(payload)) && ensureNoSymlinkComponents(s.Layout.Root, path) == nil {
		// already stored
	} else {
		if err := writeObjectFileAtomic(s.Layout, path, payload, 0o644); err != nil {
			return ObjectRef{}, err
		}
	}
	ref := ObjectRef{ObjectID: oid, Size: uint64(len(payload)), SHA256: sum}
	if blockID != "" {
		if err := s.DB.RecordObject(ref, blockID); err != nil {
			return ObjectRef{}, err
		}
	}
	return ref, nil
}

// LocalObjectPath returns the existing local path for a content object, if any.
// It prefers the encoded name and falls back to the raw `sha256:<hex>` name
// written before LocalFileName existed, best-effort renaming that file to the
// encoded name. Invalid object ids and symlinked paths return "".
func (s *Store) LocalObjectPath(oid string) string {
	if ValidateObjectID(oid) != nil {
		return ""
	}
	path := s.Layout.ObjectPath(oid)
	if info, err := os.Lstat(path); err == nil {
		if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			return ""
		}
		if err := ensureNoSymlinkComponents(s.Layout.Root, path); err != nil {
			return ""
		}
		return path
	}
	legacy := s.Layout.LegacyObjectPath(oid)
	if legacy == "" || legacy == path || filepath.Dir(legacy) != s.Layout.ObjectsDir() {
		return ""
	}
	info, err := os.Lstat(legacy)
	if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return ""
	}
	if err := ensureNoSymlinkComponents(s.Layout.Root, legacy); err != nil {
		return ""
	}
	if err := ensureNoSymlinkComponents(s.Layout.Root, path); err != nil {
		return ""
	}
	if err := os.Rename(legacy, path); err != nil {
		// Rename can fail while the legacy file is open elsewhere; the caller
		// can still use it under its old name.
		return legacy
	}
	return path
}

// ReadContentObject loads one timeline content-addressed object and verifies
// its raw payload hash matches the object identifier.
//
// A store written on a POSIX host before LocalFileName existed names objects by
// their raw `sha256:<hex>` id; that file is still readable and, once verified,
// is migrated to the encoded name so the legacy layout drains naturally.
func (s *Store) ReadContentObject(oid string) ([]byte, error) {
	if err := ValidateObjectID(oid); err != nil {
		return nil, err
	}
	path := s.Layout.ObjectPath(oid)
	data, err := readObjectFileNoFollow(s.Layout, path)
	legacyPath := ""
	if os.IsNotExist(err) {
		legacy := s.Layout.LegacyObjectPath(oid)
		if legacy != "" && legacy != path && filepath.Dir(legacy) == s.Layout.ObjectsDir() {
			if legacyData, legacyErr := readObjectFileNoFollow(s.Layout, legacy); legacyErr == nil {
				data, err = legacyData, nil
				legacyPath = legacy
			}
		}
	}
	if err != nil {
		return nil, err
	}
	if ConversationObjectID(data) != oid {
		return nil, fmt.Errorf("content object %s hash mismatch", oid)
	}
	if legacyPath != "" {
		// Best-effort: the verified payload was already read, so a failed
		// rename only means the next read falls back to the legacy name again.
		if ensureNoSymlinkComponents(s.Layout.Root, path) == nil {
			if info, statErr := os.Lstat(path); os.IsNotExist(statErr) || (statErr == nil && info.Mode().IsRegular() && info.Mode()&os.ModeSymlink == 0) {
				_ = os.Rename(legacyPath, path)
			}
		}
	}
	return data, nil
}

// EnsureContentObject returns an already verified local content object or
// downloads it from the configured remote, verifies it, then publishes it
// atomically. Corrupt remote data never replaces a valid local object.
func (s *Store) EnsureContentObject(ctx context.Context, oid string) ([]byte, error) {
	if err := ValidateObjectID(oid); err != nil {
		return nil, err
	}
	data, err := s.ReadContentObject(oid)
	if err == nil {
		return data, nil
	}
	if !os.IsNotExist(err) {
		return nil, err
	}
	if s.Transfer == nil {
		return nil, fmt.Errorf("content object %s is not local and no remote transfer is configured", oid)
	}
	path := s.Layout.ObjectPath(oid)
	if err := ensureNoSymlinkComponents(s.Layout.Root, path); err != nil {
		return nil, err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	if err := ensureNoSymlinkComponents(s.Layout.Root, path); err != nil {
		return nil, err
	}
	if info, statErr := os.Lstat(path); statErr == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return nil, fmt.Errorf("refusing to overwrite symbolic link %q", path)
		}
		if info.IsDir() {
			return nil, fmt.Errorf("object path %q is a directory", path)
		}
	} else if !os.IsNotExist(statErr) {
		return nil, statErr
	}
	tmpFile, err := os.CreateTemp(dir, ".bdy-download-*")
	if err != nil {
		return nil, err
	}
	tmp := tmpFile.Name()
	if err := tmpFile.Close(); err != nil {
		_ = os.Remove(tmp)
		return nil, err
	}
	if err := os.Remove(tmp); err != nil {
		return nil, err
	}
	defer os.Remove(tmp)
	if err := s.Transfer.DownloadFile(ctx, s.Remote.ObjectPath(oid), tmp); err != nil {
		return nil, err
	}
	data, err = readObjectFileNoFollow(s.Layout, tmp)
	if err != nil {
		return nil, err
	}
	if ConversationObjectID(data) != oid {
		return nil, fmt.Errorf("downloaded content object %s hash mismatch", oid)
	}
	if err := ensureNoSymlinkComponents(s.Layout.Root, path); err != nil {
		return nil, err
	}
	if err := os.Rename(tmp, path); err != nil {
		return nil, err
	}
	_ = s.MarkRemoteObjectSynced(oid)
	return data, nil
}
