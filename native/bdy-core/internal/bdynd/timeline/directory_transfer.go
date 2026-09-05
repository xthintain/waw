package timeline

import "context"

// DirectoryTransfer is an optional provider capability used by the bdy-core
// netdisk orchestration layer to ensure a remote project layout exists before
// the first precreate/upload. It deliberately stays outside RemoteTransfer so
// in-memory and legacy transfers remain source-compatible.
type DirectoryTransfer interface {
	Mkdir(ctx context.Context, remotePath string) error
}
