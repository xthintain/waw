package timeline

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"baiduyunStorage/internal/baidu"
)

// BaiduTransfer adapts the Baidu Netdisk client to the RemoteTransfer
// interface used by the timeline layer. It lives in the timeline package so
// the Store can be wired to a real Baidu client without reaching into cli.
type BaiduTransfer struct {
	Client baidu.Client
}

func (t BaiduTransfer) logOperation(ctx context.Context, phase, remotePath string, err error) {
	if t.Client.Log == nil {
		return
	}
	fields := map[string]any{"remotePath": remotePath}
	if err != nil {
		fields["error"] = err.Error()
		var apiErr *baidu.APIError
		if errors.As(err, &apiErr) {
			fields["errorKind"] = apiErr.Kind
			fields["errorCode"] = fmt.Sprintf("%d", apiErr.Code)
			fields["providerRequestId"] = apiErr.RequestID
			fields["httpStatus"] = apiErr.HTTPStatus
		}
	}
	t.Client.Log(ctx, phase, fields)
}

// UploadFile uploads a local file to a remote netdisk path.
func (t BaiduTransfer) UploadFile(ctx context.Context, localPath, remotePath string) error {
	t.logOperation(ctx, "upload_file.start", remotePath, nil)
	err := t.Client.UploadFile(ctx, localPath, remotePath)
	if err != nil {
		t.logOperation(ctx, "upload_file.failed", remotePath, err)
		return err
	}
	t.logOperation(ctx, "upload_file.done", remotePath, nil)
	return nil
}

// Mkdir creates one remote directory. The bdy-core orchestration layer calls
// this in parent-to-child order and treats provider "already exists" responses
// as successful idempotent initialization.
func (t BaiduTransfer) Mkdir(ctx context.Context, remotePath string) error {
	t.logOperation(ctx, "mkdir.start", remotePath, nil)
	err := t.Client.Mkdir(ctx, remotePath)
	if err != nil {
		t.logOperation(ctx, "mkdir.failed", remotePath, err)
		return err
	}
	t.logOperation(ctx, "mkdir.done", remotePath, nil)
	return nil
}

// UploadResumable uploads only unfinished provider-requested parts and invokes
// checkpoint after precreate and after every successful part.
func (t BaiduTransfer) UploadResumable(
	ctx context.Context,
	localPath, remotePath string,
	state UploadResume,
	checkpoint func(UploadResume) error,
) error {
	t.logOperation(ctx, "upload_resumable.start", remotePath, nil)
	err := t.Client.UploadFileResumable(ctx, localPath, remotePath, baidu.UploadResume{
		UploadID:      state.UploadID,
		ChunkSize:     state.ChunkSize,
		RequestedPart: state.RequestedPart,
		CompletedPart: state.CompletedPart,
	}, func(next baidu.UploadResume) error {
		return checkpoint(UploadResume{
			UploadID:      next.UploadID,
			ChunkSize:     next.ChunkSize,
			RequestedPart: next.RequestedPart,
			CompletedPart: next.CompletedPart,
		})
	})
	if err != nil {
		t.logOperation(ctx, "upload_resumable.failed", remotePath, err)
		return err
	}
	t.logOperation(ctx, "upload_resumable.done", remotePath, nil)
	return nil
}

// DownloadFile downloads a remote netdisk file to a local path. It resolves
// the file by listing its parent and fetching its dlink, then writing bytes.
func (t BaiduTransfer) DownloadFile(ctx context.Context, remotePath, localPath string) error {
	parent := filepath.ToSlash(filepath.Dir(remotePath))
	name := filepath.Base(remotePath)
	items, err := t.Client.List(ctx, parent)
	if err != nil {
		if baidu.IsNotFound(err) {
			return os.ErrNotExist
		}
		return err
	}
	for _, item := range items {
		if item.Path != remotePath && item.ServerFilename != name {
			continue
		}
		meta, err := t.Client.FileMetas(ctx, []uint64{item.FSID}, true)
		if err != nil {
			return err
		}
		if len(meta) == 0 || meta[0].DLink == "" {
			return os.ErrNotExist
		}
		return t.Client.Download(ctx, meta[0].DLink, localPath)
	}
	return os.ErrNotExist
}

// Exists reports whether a remote path exists.
func (t BaiduTransfer) Exists(ctx context.Context, remotePath string) (bool, error) {
	parent := filepath.ToSlash(filepath.Dir(remotePath))
	name := filepath.Base(remotePath)
	t.logOperation(ctx, "exists.list.start", parent, nil)
	items, err := t.Client.List(ctx, parent)
	if err != nil {
		if baidu.IsNotFound(err) {
			t.logOperation(ctx, "exists.list.missing", parent, nil)
			return false, nil
		}
		t.logOperation(ctx, "exists.list.failed", parent, err)
		return false, err
	}
	t.logOperation(ctx, "exists.list.done", parent, nil)
	for _, item := range items {
		if item.Path == remotePath || item.ServerFilename == name {
			return true, nil
		}
	}
	return false, nil
}

// ListFiles lists all file paths under a remote root.
func (t BaiduTransfer) ListFiles(ctx context.Context, remoteRoot string) ([]string, error) {
	items, err := t.Client.ListAll(ctx, remoteRoot)
	if err != nil {
		if baidu.IsNotFound(err) {
			return nil, nil
		}
		return nil, err
	}
	var paths []string
	for _, item := range items {
		if item.IsDir == 0 {
			paths = append(paths, item.Path)
		}
	}
	return paths, nil
}

// DeleteFiles deletes remote paths through the file manager API.
func (t BaiduTransfer) DeleteFiles(ctx context.Context, remotePaths []string) error {
	if len(remotePaths) == 0 {
		return nil
	}
	return t.Client.FileManager(ctx, "delete", remotePaths)
}
