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
	path := s.Layout.ObjectPath(oid)
	// Content-addressed objects are immutable: skip redundant disk rewrites when
	// the exact object already exists on disk with matching length.
	if info, err := os.Stat(path); err != nil || info.IsDir() || info.Size() != int64(len(payload)) {
		if err := os.MkdirAll(s.Layout.ObjectsDir(), 0o755); err != nil {
			return ObjectRef{}, err
		}
		if err := os.WriteFile(path, payload, 0o644); err != nil {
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
// encoded name. It returns "" when no local object exists.
func (s *Store) LocalObjectPath(oid string) string {
	path := s.Layout.ObjectPath(oid)
	if _, err := os.Stat(path); err == nil {
		return path
	}
	legacy := s.Layout.LegacyObjectPath(oid)
	if legacy == path {
		return ""
	}
	if _, err := os.Stat(legacy); err != nil {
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
	path := s.Layout.ObjectPath(oid)
	data, err := os.ReadFile(path)
	legacyPath := ""
	if os.IsNotExist(err) {
		legacyPath = s.Layout.LegacyObjectPath(oid)
		if legacyPath != path {
			if legacy, legacyErr := os.ReadFile(legacyPath); legacyErr == nil {
				data, err = legacy, nil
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
		_ = os.Rename(legacyPath, path)
	}
	return data, nil
}

// EnsureContentObject returns an already verified local content object or
// downloads it from the configured remote, verifies it, then publishes it
// atomically. Corrupt remote data never replaces a valid local object.
func (s *Store) EnsureContentObject(ctx context.Context, oid string) ([]byte, error) {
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
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	tmp := path + ".bdy-download"
	defer os.Remove(tmp)
	if err := s.Transfer.DownloadFile(ctx, s.Remote.ObjectPath(oid), tmp); err != nil {
		return nil, err
	}
	data, err = os.ReadFile(tmp)
	if err != nil {
		return nil, err
	}
	if ConversationObjectID(data) != oid {
		return nil, fmt.Errorf("downloaded content object %s hash mismatch", oid)
	}
	if err := os.Rename(tmp, path); err != nil {
		return nil, err
	}
	_ = s.MarkRemoteObjectSynced(oid)
	return data, nil
}
