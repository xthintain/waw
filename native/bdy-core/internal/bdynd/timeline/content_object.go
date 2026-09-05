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
	oid := ConversationObjectID(payload)
	if err := os.MkdirAll(s.Layout.ObjectsDir(), 0o755); err != nil {
		return ObjectRef{}, err
	}
	if err := os.WriteFile(s.Layout.ObjectPath(oid), payload, 0o644); err != nil {
		return ObjectRef{}, err
	}
	ref := ObjectRef{ObjectID: oid, Size: uint64(len(payload)), SHA256: HashBytes(payload)}
	if blockID != "" {
		if err := s.DB.RecordObject(ref, blockID); err != nil {
			return ObjectRef{}, err
		}
	}
	return ref, nil
}

// ReadContentObject loads one timeline content-addressed object and verifies
// its raw payload hash matches the object identifier.
func (s *Store) ReadContentObject(oid string) ([]byte, error) {
	data, err := os.ReadFile(s.Layout.ObjectPath(oid))
	if err != nil {
		return nil, err
	}
	if ConversationObjectID(data) != oid {
		return nil, fmt.Errorf("content object %s hash mismatch", oid)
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
	return data, nil
}
