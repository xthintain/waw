package bdynd

const (
	DirName       = ".bdynd"
	DefaultBranch = "main"
	DefaultRemote = "origin"
)

type Config struct {
	DefaultBranch string            `json:"default_branch"`
	Remotes       map[string]string `json:"remotes,omitempty"`
	// ProjectID binds this local repository to the stable identity published at
	// the remote project root. Directory names are only a fallback, never the
	// alignment key: two projects can share a basename.
	ProjectID   string `json:"projectId,omitempty"`
	ProjectName string `json:"projectName,omitempty"`
}

type InitOptions struct {
	RemoteName string
	RemoteRoot string
}

type Repo struct {
	Root   string
	Dir    string
	Config Config
}
