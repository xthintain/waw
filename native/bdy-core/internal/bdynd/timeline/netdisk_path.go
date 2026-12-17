package timeline

import (
	"fmt"
	"strings"
)

// Official Baidu Netdisk Open Platform sandbox:
// third-party apps may only use /apps/{appname}, where appname is the product
// name registered with the platform. Users see /我的应用数据/{appname}.
// Docs: https://pan.baidu.com/union/doc/使用入门/权限与配额/
const (
	AppName         = "baiduyunStorage"
	AppRoot         = "/apps/" + AppName
	UserVisibleRoot = "/我的应用数据/" + AppName
)

// AppRepoRoot is the fixed netdisk path for one engineering-tree project.
// Layout under it: archives/ refs/ objects/ timelines/
func AppRepoRoot(repoName string) string {
	repoName = strings.Trim(strings.TrimSpace(repoName), "/")
	if repoName == "" {
		repoName = "default"
	}
	return AppRoot + "/nd/repos/" + repoName
}

func (r RemoteLayout) ObjectPath(oid string) string {
	rest, ok := strings.CutPrefix(oid, "sha256:")
	if !ok || len(rest) < 2 {
		return ""
	}
	for _, c := range rest {
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return ""
		}
	}
	return fmt.Sprintf("%s/objects/sha256/%s/%s", r.Root, rest[:2], rest)
}
