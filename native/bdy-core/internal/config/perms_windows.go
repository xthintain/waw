//go:build windows

package config

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
)

// restrictToCurrentUser replaces inherited ACLs on a credential file with an
// explicit grant for the current user, keeping SYSTEM and Administrators so the
// machine can still service the file. On Windows chmod 0600 only toggles the
// read-only bit, so without this the token file inherits whatever access the
// profile directory carries.
//
// Best-effort and deliberately non-blocking: a missing icacls or an unusual
// principal must not stop the token from being saved, so a failure is only
// logged. SYSTEM / Administrators are passed as well-known SIDs to stay
// independent of the OS display language.
func restrictToCurrentUser(path string) {
	user := strings.TrimSpace(os.Getenv("USERNAME"))
	if user == "" {
		return
	}
	principal := user
	if domain := strings.TrimSpace(os.Getenv("USERDOMAIN")); domain != "" {
		principal = domain + `\` + user
	}
	args := []string{
		path, "/inheritance:r", "/grant:r",
		principal + ":F", "*S-1-5-18:F", "*S-1-5-32-544:F",
	}
	if out, err := exec.Command("icacls", args...).CombinedOutput(); err != nil {
		// bdy-core reserves stdout for RPC frames; diagnostics go to stderr as
		// a single JSON line, matching the service's structured logging.
		fmt.Fprintf(os.Stderr,
			"{\"level\":\"warn\",\"service\":\"bdy-core\",\"msg\":\"restrict config ACL failed\",\"error\":%q,\"output\":%q}\n",
			err.Error(), strings.TrimSpace(string(out)))
	}
}
