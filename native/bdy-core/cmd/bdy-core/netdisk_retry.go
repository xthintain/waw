package main

import (
	"context"
	"os"
	"strconv"
	"time"

	"baiduyunStorage/internal/bdynd/timeline"
)

// Background retry for snapshots whose upload failed.
//
// The queue records NextRetryMs, but until now nothing consumed it: a failed
// upload only retried when another snapshot (or a manual flush) happened to
// come along. A project left alone after a transient provider error therefore
// stayed unsynced forever.
//
// The scheduler is wired only by main(), never by newCore(), so unit tests are
// deterministic and never spawn goroutines.

func retryIntervalFromEnv() time.Duration {
	raw := os.Getenv("BDY_SYNC_RETRY_MS")
	if raw == "" {
		return 30 * time.Second
	}
	ms, err := strconv.Atoi(raw)
	if err != nil || ms <= 0 {
		return 0
	}
	return time.Duration(ms) * time.Millisecond
}

func (c *core) startSyncRetry(every time.Duration, stop <-chan struct{}) {
	if every <= 0 {
		return
	}
	c.retryEvery = every
	go func() {
		ticker := time.NewTicker(every)
		defer ticker.Stop()
		for {
			select {
			case <-stop:
				return
			case <-ticker.C:
				c.retryDueFlushes(context.Background())
			}
		}
	}()
}

// retryDueFlushes flushes every open repository that has a pending item whose
// backoff has elapsed. A missing transfer (no credentials) is a no-op; the
// next auth poll triggers its own flush.
func (c *core) retryDueFlushes(ctx context.Context) {
	if c.liveTransfer() == nil {
		return
	}
	roots := c.openRoots()
	now := time.Now().UnixMilli()
	for _, root := range roots {
		if !c.hasDuePending(root, now) {
			continue
		}
		if _, err := c.flushNetdisk(ctx, root); err != nil {
			timeline.DefaultJSONLogger("sync").Log(ctx, timeline.LogEvent{
				Level: timeline.LevelWarn, Op: "sync.retry", Message: sanitizeErrorText(err.Error()),
			})
		}
	}
}

func (c *core) openRoots() []string {
	unlock := c.lockRepos()
	defer unlock()
	roots := make([]string, 0, len(c.repos))
	for root := range c.repos {
		roots = append(roots, root)
	}
	return roots
}

func (c *core) hasDuePending(root string, nowMs int64) bool {
	unlock := c.lockRepos()
	repo, ok := c.getRepoLocked(root)
	unlock()
	if !ok {
		return false
	}
	store, err := c.localStore(*repo)
	if err != nil {
		return false
	}
	wait, err := store.LoadSyncWait()
	if err != nil {
		return false
	}
	for _, item := range wait.Pending {
		if item.NextRetryMs == 0 || item.NextRetryMs <= nowMs {
			return true
		}
	}
	return false
}
