package main

import (
	"context"
	"encoding/json"
	"fmt"
	"path"
	"path/filepath"
	"strings"

	"baiduyunStorage/internal/baidu"
	"baiduyunStorage/internal/bdynd/timeline"
)

type netdiskCmdParams struct {
	Space    string   `json:"space,omitempty"`
	Path     string   `json:"path,omitempty"`
	Paths    []string `json:"paths,omitempty"`
	From     string   `json:"from,omitempty"`
	To       string   `json:"to,omitempty"`
	Key      string   `json:"key,omitempty"`
	Parents  *bool    `json:"parents,omitempty"`
	PageSize int      `json:"pageSize,omitempty"`
}

type netdiskEntry struct {
	Path  string `json:"path"`
	Name  string `json:"name"`
	Size  int64  `json:"size"`
	IsDir bool   `json:"isDir"`
	MTime int64  `json:"mtime,omitempty"`
	MD5   string `json:"md5,omitempty"`
}

func (c *core) panClient() (baidu.Client, error) {
	if c.panClientFor != nil {
		return c.panClientFor()
	}
	reason, cfg := classifyNetdiskCred()
	if reason == timeline.WaitMissingCredentials {
		return baidu.Client{}, errNetdisk("waiting for netdisk credentials")
	}
	if reason == timeline.WaitExpired {
		return baidu.Client{}, errNetdisk("netdisk credentials expired")
	}
	return baidu.NewClient(cfg), nil
}

func resolveCloudPath(space, raw string) (string, error) {
	space = strings.ToLower(strings.TrimSpace(space))
	if space == "" || space == "cmd" {
		space = "cmd"
	} else if space != "home" {
		return "", fmt.Errorf("space must be cmd or home")
	}
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "." {
		if space == "home" {
			return "/", nil
		}
		return timeline.AppRoot, nil
	}
	p := filepath.ToSlash(raw)
	if !strings.HasPrefix(p, "/") {
		if space == "home" {
			p = "/" + p
		} else {
			p = timeline.AppRoot + "/" + p
		}
	}
	p = path.Clean(p)
	if p == "" {
		p = "/"
	}
	if space == "cmd" && p != timeline.AppRoot && !strings.HasPrefix(p, timeline.AppRoot+"/") {
		return "", fmt.Errorf("cmd space path must be under %s", timeline.AppRoot)
	}
	return p, nil
}

// resolveDeletableCloudPath refuses destructive targets that resolve to the
// home root, the app sandbox root, or an empty/"." argument: previously an
// empty or "." path mapped to AppRoot and wiped the entire app directory.
func resolveDeletableCloudPath(space, raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed == "." || trimmed == "/" || trimmed == "\\" {
		return "", fmt.Errorf("refusing to delete root or empty path")
	}
	rp, err := resolveCloudPath(space, raw)
	if err != nil {
		return "", err
	}
	if rp == "/" || rp == timeline.AppRoot {
		return "", fmt.Errorf("refusing to delete root path %q", rp)
	}
	return rp, nil
}

func splitDest(src, dest string) (destDir, newName string) {
	if strings.HasSuffix(dest, "/") {
		d := path.Clean(strings.TrimRight(dest, "/"))
		if d == "" {
			d = "/"
		}
		return d, path.Base(src)
	}
	d := path.Dir(dest)
	if d == "." {
		d = "/"
	}
	return d, path.Base(dest)
}

func toEntries(items []baidu.FileEntry) []netdiskEntry {
	out := make([]netdiskEntry, 0, len(items))
	for _, it := range items {
		out = append(out, netdiskEntry{
			Path:  it.Path,
			Name:  it.ServerFilename,
			Size:  it.Size,
			IsDir: it.IsDir == 1,
			MTime: it.ServerMTime,
			MD5:   it.MD5,
		})
	}
	return out
}

func ensureRemoteDir(ctx context.Context, client baidu.Client, root, remotePath string) error {
	remotePath = strings.TrimRight(remotePath, "/")
	if remotePath == "" || remotePath == "/" {
		return nil
	}
	root = strings.TrimRight(root, "/")
	if root == "" {
		root = "/"
	}
	rel := strings.TrimPrefix(strings.TrimPrefix(remotePath, root), "/")
	current := root
	if current != "/" {
		_ = client.Mkdir(ctx, current)
	}
	if rel == "" {
		return nil
	}
	for _, part := range strings.Split(rel, "/") {
		if part == "" {
			continue
		}
		if current == "/" {
			current = "/" + part
		} else {
			current = strings.TrimRight(current, "/") + "/" + part
		}
		_ = client.Mkdir(ctx, current)
	}
	return nil
}

func (c *core) netdiskCmd(ctx context.Context, method string, raw json.RawMessage) (map[string]interface{}, error) {
	var p netdiskCmdParams
	if err := decodeParams(raw, &p); err != nil {
		return nil, err
	}
	client, err := c.panClient()
	if err != nil {
		return nil, err
	}
	space := p.Space
	switch method {
	case "netdisk.ls":
		dir, err := resolveCloudPath(space, p.Path)
		if err != nil {
			return nil, err
		}
		items, err := client.List(ctx, dir)
		if err != nil {
			return nil, err
		}
		return map[string]interface{}{"path": dir, "entries": toEntries(items)}, nil
	case "netdisk.search":
		if strings.TrimSpace(p.Key) == "" {
			return nil, fmt.Errorf("key is required")
		}
		dir, err := resolveCloudPath(space, p.Path)
		if err != nil {
			return nil, err
		}
		items, err := client.Search(ctx, baidu.SearchOptions{Dir: dir, Key: p.Key, PageSize: p.PageSize}, 1)
		if err != nil {
			return nil, err
		}
		return map[string]interface{}{"path": dir, "key": p.Key, "entries": toEntries(items)}, nil
	case "netdisk.mkdir":
		remote, err := resolveCloudPath(space, p.Path)
		if err != nil {
			return nil, err
		}
		parents := p.Parents == nil || *p.Parents
		if parents {
			root := timeline.AppRoot
			if strings.ToLower(strings.TrimSpace(space)) == "home" {
				root = "/"
			}
			if err := ensureRemoteDir(ctx, client, root, remote); err != nil {
				return nil, err
			}
		} else if err := client.Mkdir(ctx, remote); err != nil {
			return nil, err
		}
		return map[string]interface{}{"created": remote}, nil
	case "netdisk.rm":
		paths := p.Paths
		if len(paths) == 0 && p.Path != "" {
			paths = []string{p.Path}
		}
		if len(paths) == 0 {
			return nil, fmt.Errorf("path or paths is required")
		}
		resolved := make([]string, 0, len(paths))
		for _, rawPath := range paths {
			rp, err := resolveDeletableCloudPath(space, rawPath)
			if err != nil {
				return nil, err
			}
			resolved = append(resolved, rp)
		}
		if err := client.FileManager(ctx, "delete", resolved); err != nil {
			return nil, err
		}
		return map[string]interface{}{"deleted": resolved}, nil
	case "netdisk.cp", "netdisk.mv":
		src, err := resolveCloudPath(space, p.From)
		if err != nil {
			return nil, err
		}
		if strings.TrimSpace(p.To) == "" {
			return nil, fmt.Errorf("to is required")
		}
		destRaw := strings.TrimSpace(p.To)
		trailing := strings.HasSuffix(destRaw, "/")
		dest, err := resolveCloudPath(space, destRaw)
		if err != nil {
			return nil, err
		}
		if trailing && !strings.HasSuffix(dest, "/") {
			dest += "/"
		}
		destDir, newName := splitDest(src, dest)
		opera := "copy"
		if method == "netdisk.mv" {
			opera = "move"
		}
		if opera == "copy" {
			if err := client.Copy(ctx, src, destDir, newName); err != nil {
				return nil, err
			}
		} else if err := client.Move(ctx, src, destDir, newName); err != nil {
			return nil, err
		}
		return map[string]interface{}{
			"from":    src,
			"to":      path.Join(destDir, newName),
			"opera":   opera,
			"destDir": destDir,
			"newName": newName,
		}, nil
	default:
		return nil, fmt.Errorf("unknown method %q", method)
	}
}
