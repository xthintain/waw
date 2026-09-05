package main

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"time"

	"baiduyunStorage/internal/bdynd"
	"baiduyunStorage/internal/bdynd/timeline"
)

type restorePrepareParams struct {
	Root     string `json:"root"`
	CommitID string `json:"commitId"`
}

type restoreFinalizeParams struct {
	Root string `json:"root"`
	TxID string `json:"txId"`
}

type restorePrepared struct {
	Root           string
	CommitID       string
	Node           timeline.NodeMeta
	Tx             *bdynd.WorkingTreeRestoreTransaction
	PreviousHead   string
	PreviousLegacy string
}

func (c *core) prepareRestore(ctx context.Context, p restorePrepareParams) (map[string]interface{}, error) {
	r, err := c.ensureRepo(p.Root)
	if err != nil {
		return nil, err
	}
	if bdynd.LooksLikeWawMonorepo(r.Root) {
		return nil, fmt.Errorf("refusing to restore the running WAW monorepo in place; use an isolated worktree")
	}
	store, err := c.localStore(*r)
	if err != nil {
		return nil, err
	}
	if err := c.consumeGitEvents(ctx, *r, store); err != nil {
		return nil, err
	}
	node, err := restoreNodeMeta(store, p.CommitID)
	if err != nil {
		return nil, err
	}
	if node.ManifestOID == "" {
		return nil, fmt.Errorf("timeline node %q has no transactional manifest", p.CommitID)
	}
	store.Transfer = c.liveTransfer()
	tx, err := bdynd.PrepareWorkingTreeManifestRestore(ctx, *r, store, node.ManifestOID)
	if err != nil {
		return nil, err
	}
	conv, err := store.LoadConversationJSONEnsured(ctx, p.CommitID)
	if err != nil {
		_ = tx.Abort()
		return nil, err
	}
	previousHead, err := store.DB.Ref("HEAD")
	if err != nil {
		_ = tx.Abort()
		return nil, err
	}
	previousLegacy, _ := bdynd.HeadCommit(*r)
	txID := fmt.Sprintf("restore-%d", time.Now().UnixNano())
	c.restoreTx[txID] = &restorePrepared{
		Root: filepath.Clean(p.Root), CommitID: p.CommitID, Node: node, Tx: tx,
		PreviousHead: previousHead, PreviousLegacy: previousLegacy,
	}
	out := map[string]interface{}{"txId": txID, "commitId": p.CommitID}
	if len(conv) > 0 {
		out["conversation"] = json.RawMessage(conv)
	}
	return out, nil
}

func (c *core) commitRestore(ctx context.Context, p restoreFinalizeParams) (map[string]interface{}, error) {
	prepared, err := c.takeRestore(p.Root, p.TxID)
	if err != nil {
		return nil, err
	}
	defer delete(c.restoreTx, p.TxID)
	if err := prepared.Tx.Apply(); err != nil {
		return nil, err
	}
	r, err := c.ensureRepo(p.Root)
	if err != nil {
		_ = prepared.Tx.Rollback()
		return nil, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		_ = prepared.Tx.Rollback()
		return nil, err
	}
	restorePointers := func() {
		if prepared.Node.GitSHA == "" && prepared.PreviousLegacy != "" {
			_ = bdynd.UpdateHead(*r, prepared.PreviousLegacy)
		}
		if prepared.PreviousHead != "" {
			_ = store.UpdateRef(ctx, "HEAD", prepared.PreviousHead)
		}
	}
	if prepared.Node.GitSHA == "" {
		if err := bdynd.UpdateHead(*r, prepared.CommitID); err != nil {
			_ = prepared.Tx.Rollback()
			return nil, err
		}
	}
	if err := store.UpdateRef(ctx, "HEAD", prepared.CommitID); err != nil {
		restorePointers()
		_ = prepared.Tx.Rollback()
		return nil, err
	}
	if err := prepared.Tx.MarkCommitted(); err != nil {
		restorePointers()
		_ = prepared.Tx.Rollback()
		return nil, err
	}
	return map[string]interface{}{"commitId": prepared.CommitID}, nil
}

// recoverRestoreJournal resolves a durable native journal after a process
// interruption. Committed means conversation was durably written before files
// committed, so retain files and just remove temporary backup data. Other
// phases return the worktree to its pre-restore state.
func (c *core) recoverRestoreJournal(p statusParams) (map[string]interface{}, error) {
	r, err := c.ensureRepo(p.Root)
	if err != nil {
		return nil, err
	}
	phase, err := bdynd.PendingWorkingTreeRestorePhase(*r)
	if err != nil {
		return nil, err
	}
	switch phase {
	case bdynd.RestorePhaseNone:
		return map[string]interface{}{"phase": phase}, nil
	case bdynd.RestorePhaseCommitted:
		err = bdynd.FinalizeCommittedWorkingTreeRestore(*r)
	default:
		err = bdynd.RecoverPendingWorkingTreeRestore(*r)
	}
	if err != nil {
		return nil, err
	}
	return map[string]interface{}{"phase": phase}, nil
}

func (c *core) abortRestore(p restoreFinalizeParams) error {
	prepared, err := c.takeRestore(p.Root, p.TxID)
	if err != nil {
		return err
	}
	defer delete(c.restoreTx, p.TxID)
	return prepared.Tx.Abort()
}

func (c *core) takeRestore(root, txID string) (*restorePrepared, error) {
	prepared := c.restoreTx[txID]
	if prepared == nil || prepared.Root != filepath.Clean(root) {
		return nil, fmt.Errorf("restore transaction %q not found", txID)
	}
	return prepared, nil
}

func restoreNodeMeta(store *timeline.Store, id string) (timeline.NodeMeta, error) {
	nodes, err := store.ListAllNodes()
	if err != nil {
		return timeline.NodeMeta{}, err
	}
	for _, node := range nodes {
		if node.CommitID == id {
			return node, nil
		}
	}
	return timeline.NodeMeta{}, fmt.Errorf("timeline node %q not found", id)
}
