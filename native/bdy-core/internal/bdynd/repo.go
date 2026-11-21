package bdynd

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

// Init prepares (or re-opens) a repository. It is idempotent on purpose: the
// desktop bootstraps every project open, so a repeated Init must never unbind
// a netdisk project, rename its default branch, or drop a custom remote.
func Init(root string, opts InitOptions) (Repo, error) {
	abs, err := filepath.Abs(root)
	if err != nil {
		return Repo{}, err
	}
	r := Repo{Root: abs, Dir: filepath.Join(abs, DirName)}
	cfg := Config{DefaultBranch: DefaultBranch, Remotes: map[string]string{}}
	if data, readErr := os.ReadFile(r.ConfigPath()); readErr == nil {
		// Keep every identity field the existing config carries.
		if err := json.Unmarshal(data, &cfg); err != nil {
			return Repo{}, err
		}
	} else if !errors.Is(readErr, os.ErrNotExist) {
		return Repo{}, readErr
	}
	if cfg.DefaultBranch == "" {
		cfg.DefaultBranch = DefaultBranch
	}
	if cfg.Remotes == nil {
		cfg.Remotes = map[string]string{}
	}
	if opts.RemoteRoot != "" {
		name := opts.RemoteName
		if name == "" {
			name = DefaultRemote
		}
		if _, bound := cfg.Remotes[name]; !bound {
			cfg.Remotes[name] = opts.RemoteRoot
		}
	}
	r.Config = cfg
	dirs := []string{
		filepath.Join(r.Dir, "refs", "heads"),
		filepath.Join(r.Dir, "refs", "tags"),
		filepath.Join(r.Dir, "refs", "remotes"),
		filepath.Join(r.Dir, "objects", "blobs"),
		filepath.Join(r.Dir, "objects", "trees"),
		filepath.Join(r.Dir, "objects", "commits"),
		filepath.Join(r.Dir, "lfs", "objects"),
		filepath.Join(r.Dir, "logs"),
	}
	for _, dir := range dirs {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return Repo{}, err
		}
	}
	if err := SaveConfig(r, cfg); err != nil {
		return Repo{}, err
	}
	if err := writeFileIfMissing(r.HeadPath(), []byte("ref: refs/heads/main\n")); err != nil {
		return Repo{}, err
	}
	if err := writeFileIfMissing(filepath.Join(r.Dir, "refs", "heads", "main"), nil); err != nil {
		return Repo{}, err
	}
	if err := InstallGitHooks(abs, r); err != nil {
		return Repo{}, err
	}
	return r, nil
}

func Open(start string) (Repo, error) {
	abs, err := filepath.Abs(start)
	if err != nil {
		return Repo{}, err
	}
	for {
		dir := filepath.Join(abs, DirName)
		data, err := os.ReadFile(filepath.Join(dir, "config.json"))
		if err == nil {
			var cfg Config
			if err := json.Unmarshal(data, &cfg); err != nil {
				return Repo{}, err
			}
			if cfg.DefaultBranch == "" {
				cfg.DefaultBranch = DefaultBranch
			}
			if cfg.Remotes == nil {
				cfg.Remotes = map[string]string{}
			}
			return Repo{Root: abs, Dir: dir, Config: cfg}, nil
		}
		parent := filepath.Dir(abs)
		if parent == abs {
			return Repo{}, errors.New("not a bdy nd repo; run bdy nd init")
		}
		abs = parent
	}
}

func (r Repo) ConfigPath() string {
	return filepath.Join(r.Dir, "config.json")
}

func (r Repo) HeadPath() string {
	return filepath.Join(r.Dir, "HEAD")
}

// SaveConfig writes the repository config atomically (temp file + rename) so a
// crash mid-write can never leave a half-written config.json behind.
func SaveConfig(r Repo, cfg Config) error {
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := r.ConfigPath() + ".tmp"
	if err := os.WriteFile(tmp, append(data, '\n'), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, r.ConfigPath())
}

// BindRemote records which remote project this repository belongs to.
func (r *Repo) BindRemote(remoteName, remoteRoot, projectID, projectName string) error {
	if r.Config.Remotes == nil {
		r.Config.Remotes = map[string]string{}
	}
	if remoteName == "" {
		remoteName = DefaultRemote
	}
	r.Config.Remotes[remoteName] = remoteRoot
	r.Config.ProjectID = projectID
	r.Config.ProjectName = projectName
	return SaveConfig(*r, r.Config)
}

func writeJSON(path string, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(data, '\n'), 0o644)
}

func writeFileIfMissing(path string, data []byte) error {
	if _, err := os.Stat(path); err == nil {
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return os.WriteFile(path, data, 0o644)
}
