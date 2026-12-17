package main

import (
	"baiduyunStorage/internal/bdynd"
	"baiduyunStorage/internal/bdynd/timeline"
)

// close releases every cached store. The daemon relies on process exit in
// production; tests need the SQLite handles closed so Windows can remove the
// temporary directories.
func (c *core) close() {
	unlock := c.lockStore()
	defer unlock()
	for root, store := range c.stores {
		_ = store.Close()
		delete(c.stores, root)
	}
	c.storeOrder = nil
	unlockRepos := c.lockRepos()
	c.repoOrder = nil
	unlockRepos()
}

// touchRepoLocked marks root as most-recently used. Callers hold lockRepos.
func (c *core) touchRepoLocked(root string) {
	for i, existing := range c.repoOrder {
		if existing == root {
			c.repoOrder = append(c.repoOrder[:i], c.repoOrder[i+1:]...)
			break
		}
	}
	c.repoOrder = append(c.repoOrder, root)
}

func (c *core) getRepoLocked(root string) (*bdynd.Repo, bool) {
	r, ok := c.repos[root]
	if ok {
		c.touchRepoLocked(root)
	}
	return r, ok
}

// putRepoLocked stores a repo and evicts the least-recently-used entries past
// repoLimit. Callers hold lockRepos.
func (c *core) putRepoLocked(root string, r *bdynd.Repo) {
	c.repos[root] = r
	c.touchRepoLocked(root)
	for c.repoLimit > 0 && len(c.repos) > c.repoLimit && len(c.repoOrder) > 0 {
		oldest := c.repoOrder[0]
		c.repoOrder = c.repoOrder[1:]
		delete(c.repos, oldest)
	}
}

// touchStoreLocked marks root as most-recently used. Callers hold lockStore.
func (c *core) touchStoreLocked(root string) {
	for i, existing := range c.storeOrder {
		if existing == root {
			c.storeOrder = append(c.storeOrder[:i], c.storeOrder[i+1:]...)
			break
		}
	}
	c.storeOrder = append(c.storeOrder, root)
}

func (c *core) getStoreLocked(root string) (*timeline.Store, bool) {
	store, ok := c.stores[root]
	if ok {
		c.touchStoreLocked(root)
	}
	return store, ok
}

func (c *core) removeStoreLocked(root string) *timeline.Store {
	store, ok := c.stores[root]
	if !ok {
		return nil
	}
	delete(c.stores, root)
	for i, existing := range c.storeOrder {
		if existing == root {
			c.storeOrder = append(c.storeOrder[:i], c.storeOrder[i+1:]...)
			break
		}
	}
	return store
}

// putStoreLocked stores a timeline store and closes the least-recently-used
// entries past storeLimit so SQLite handles do not accumulate forever.
// Callers hold lockStore.
func (c *core) putStoreLocked(root string, store *timeline.Store) {
	c.stores[root] = store
	c.touchStoreLocked(root)
	for c.storeLimit > 0 && len(c.stores) > c.storeLimit && len(c.storeOrder) > 0 {
		oldest := c.storeOrder[0]
		c.storeOrder = c.storeOrder[1:]
		if evicted, ok := c.stores[oldest]; ok {
			delete(c.stores, oldest)
			_ = evicted.Close()
		}
	}
}

func (c *core) repo(root string) (*bdynd.Repo, error) {
	unlock := c.lockRepos()
	defer unlock()
	if r, ok := c.getRepoLocked(root); ok {
		return cloneRepo(r), nil
	}
	r, err := bdynd.Open(root)
	if err != nil {
		return nil, err
	}
	c.putRepoLocked(root, &r)
	return cloneRepo(&r), nil
}
