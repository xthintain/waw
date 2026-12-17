package bdynd

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const oidPrefixSHA256 = "sha256:"

func WriteBlob(r Repo, data []byte) (string, error) {
	oid := objectID("blob", data)
	path, err := blobPath(r, oid)
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(r.Root, path)
	if err != nil {
		return "", err
	}
	if info, statErr := os.Lstat(path); statErr == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return "", fmt.Errorf("refusing to overwrite symbolic link %q", rel)
		}
		if info.IsDir() {
			return "", fmt.Errorf("object path %q is a directory", rel)
		}
		return oid, nil
	} else if !os.IsNotExist(statErr) {
		return "", statErr
	}
	if err := WriteFileNoFollow(r.Root, rel, data, 0o644); err != nil {
		return "", err
	}
	return oid, nil
}

func ReadBlob(r Repo, oid string) ([]byte, error) {
	path, err := blobPath(r, oid)
	if err != nil {
		return nil, err
	}
	rel, err := filepath.Rel(r.Root, path)
	if err != nil {
		return nil, err
	}
	return ReadFileNoFollow(r.Root, rel)
}

func WriteTree(r Repo, entries []IndexEntry) (string, error) {
	data, err := json.Marshal(entries)
	if err != nil {
		return "", err
	}
	oid := objectID("tree", data)
	path, err := objectPath(r, "trees", oid)
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(r.Root, path)
	if err != nil {
		return "", err
	}
	if err := WriteFileNoFollow(r.Root, rel, data, 0o644); err != nil {
		return "", err
	}
	return oid, nil
}

func ReadTree(r Repo, oid string) ([]IndexEntry, error) {
	path, err := objectPath(r, "trees", oid)
	if err != nil {
		return nil, err
	}
	rel, err := filepath.Rel(r.Root, path)
	if err != nil {
		return nil, err
	}
	data, err := ReadFileNoFollow(r.Root, rel)
	if err != nil {
		return nil, err
	}
	var entries []IndexEntry
	return entries, json.Unmarshal(data, &entries)
}

func WriteCommitObject(r Repo, c CommitObject) error {
	data, err := json.Marshal(c)
	if err != nil {
		return err
	}
	path, err := objectPath(r, "commits", c.OID)
	if err != nil {
		return err
	}
	rel, err := filepath.Rel(r.Root, path)
	if err != nil {
		return err
	}
	return WriteFileNoFollow(r.Root, rel, data, 0o644)
}

func ReadCommit(r Repo, oid string) (CommitObject, error) {
	path, err := objectPath(r, "commits", oid)
	if err != nil {
		return CommitObject{}, err
	}
	rel, err := filepath.Rel(r.Root, path)
	if err != nil {
		return CommitObject{}, err
	}
	data, err := ReadFileNoFollow(r.Root, rel)
	if err != nil {
		return CommitObject{}, err
	}
	var c CommitObject
	return c, json.Unmarshal(data, &c)
}

func objectID(kind string, data []byte) string {
	h := sha256.New()
	_, _ = fmt.Fprintf(h, "%s %d\x00", kind, len(data))
	_, _ = h.Write(data)
	return oidPrefixSHA256 + hex.EncodeToString(h.Sum(nil))
}

func blobPath(r Repo, oid string) (string, error) {
	return objectPath(r, "blobs", oid)
}

func objectPath(r Repo, kind, oid string) (string, error) {
	hash, err := oidHash(oid)
	if err != nil {
		return "", err
	}
	return filepath.Join(r.Dir, "objects", kind, "sha256", hash[:2], hash), nil
}

func oidHash(oid string) (string, error) {
	if !strings.HasPrefix(oid, oidPrefixSHA256) {
		return "", fmt.Errorf("unsupported oid %q", oid)
	}
	hash := strings.TrimPrefix(oid, oidPrefixSHA256)
	if len(hash) != sha256.Size*2 {
		return "", fmt.Errorf("invalid sha256 oid %q", oid)
	}
	if _, err := hex.DecodeString(hash); err != nil {
		return "", fmt.Errorf("invalid sha256 oid %q", oid)
	}
	return hash, nil
}
