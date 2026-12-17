package bdynd

import (
	"encoding/json"
	"errors"
	"strings"
	"time"
)

type CommitOptions struct {
	Message string
}

type LogOptions struct {
	Limit int
}

type CommitObject struct {
	OID       string       `json:"oid"`
	Tree      string       `json:"tree"`
	Parent    string       `json:"parent,omitempty"`
	Message   string       `json:"message"`
	Time      time.Time    `json:"time"`
	Entries   []IndexEntry `json:"entries"`
	Committer string       `json:"committer,omitempty"`
}

func CommitChanges(r Repo, opts CommitOptions) (CommitObject, error) {
	return Commit(r, opts)
}

func Commit(r Repo, opts CommitOptions) (CommitObject, error) {
	msg := strings.TrimSpace(opts.Message)
	if msg == "" {
		return CommitObject{}, errors.New("commit message is required")
	}
	idx, err := LoadIndex(r)
	if err != nil {
		return CommitObject{}, err
	}
	entries := sortedIndexEntries(idx)
	tree, err := WriteTree(r, entries)
	if err != nil {
		return CommitObject{}, err
	}
	parent, _ := HeadCommit(r)
	c := CommitObject{Tree: tree, Parent: parent, Message: msg, Time: time.Now().UTC(), Entries: entries}
	data, err := json.Marshal(c)
	if err != nil {
		return CommitObject{}, err
	}
	c.OID = objectID("commit", data)
	if err := WriteCommitObject(r, c); err != nil {
		return CommitObject{}, err
	}
	if err := UpdateHead(r, c.OID); err != nil {
		return CommitObject{}, err
	}
	if err := appendHeadLog(r, parent, c.OID, msg); err != nil {
		return CommitObject{}, err
	}
	return c, nil
}

func HeadCommit(r Repo) (string, error) {
	ref, err := headRef(r)
	if err != nil {
		return "", err
	}
	data, err := readRepoMetadata(r, ref)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(data)), nil
}

func UpdateHead(r Repo, oid string) error {
	ref, err := headRef(r)
	if err != nil {
		return err
	}
	return writeRepoMetadata(r, ref, []byte(oid+"\n"), 0o644)
}

func Log(r Repo, opts LogOptions) ([]CommitObject, error) {
	var out []CommitObject
	oid, err := HeadCommit(r)
	if err != nil || oid == "" {
		return out, nil
	}
	for oid != "" {
		c, err := ReadCommit(r, oid)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
		if opts.Limit > 0 && len(out) >= opts.Limit {
			break
		}
		oid = c.Parent
	}
	return out, nil
}

func headRef(r Repo) (string, error) {
	data, err := readRepoMetadata(r, "HEAD")
	if err != nil {
		return "", err
	}
	raw := strings.TrimSpace(string(data))
	if !strings.HasPrefix(raw, "ref: ") {
		return "", errors.New("detached HEAD is not implemented")
	}
	ref := strings.TrimSpace(strings.TrimPrefix(raw, "ref: "))
	if err := validateHeadRefPath(ref); err != nil {
		return "", err
	}
	return ref, nil
}

func appendHeadLog(r Repo, oldOID, newOID, message string) error {
	existing, err := readRepoMetadataOptional(r, "logs/HEAD")
	if err != nil {
		return err
	}
	line := time.Now().UTC().Format(time.RFC3339Nano) + " " + oldOID + " " + newOID + " " + message + "\n"
	return writeRepoMetadata(r, "logs/HEAD", append(existing, []byte(line)...), 0o644)
}
