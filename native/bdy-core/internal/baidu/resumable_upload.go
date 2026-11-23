package baidu

import (
	"context"
	"fmt"
	"os"
)

// UploadResume is provider-neutral data owned by the Baidu client. Callers
// persist it after each checkpoint and may pass it back after a process restart.
type UploadResume struct {
	UploadID      string
	ChunkSize     int64
	RequestedPart []int
	CompletedPart []int
}

func (c Client) UploadFileResumable(
	ctx context.Context,
	localPath, remotePath string,
	resume UploadResume,
	checkpoint func(UploadResume) error,
) error {
	if err := c.ensureWritable(); err != nil {
		return err
	}
	info, err := os.Stat(localPath)
	if err != nil {
		return err
	}
	if info.IsDir() {
		return fmt.Errorf("%s is a directory", localPath)
	}
	if resume.ChunkSize == 0 {
		resume.ChunkSize = c.uploadChunkSize(ctx, info.Size())
	}
	err = c.uploadResumable(ctx, localPath, remotePath, info.Size(), resume, checkpoint)
	if !staleUploadSession(err) {
		return err
	}
	// The provider rejected the session itself (parameter error / missing
	// parts). The persisted uploadid can never be completed, so discard it and
	// run one clean precreate -> locate -> parts -> create cycle instead of
	// leaving every future retry on the same dead session.
	c.logUpload(ctx, "upload.session.reset", map[string]any{"remotePath": remotePath, "error": err})
	resume = UploadResume{ChunkSize: resume.ChunkSize}
	if checkpoint != nil {
		if checkpointErr := checkpoint(resume); checkpointErr != nil {
			return checkpointErr
		}
	}
	return c.uploadResumable(ctx, localPath, remotePath, info.Size(), resume, checkpoint)
}

func (c Client) uploadResumable(
	ctx context.Context,
	localPath, remotePath string,
	size int64,
	resume UploadResume,
	checkpoint func(UploadResume) error,
) error {
	blocks, wholeMD5, err := fileBlockMD5s(localPath, resume.ChunkSize)
	if err != nil {
		return err
	}
	if resume.UploadID == "" && len(resume.RequestedPart) == 0 {
		sliceMD5, err := SliceMD5(localPath)
		if err != nil {
			return err
		}
		c.logUpload(ctx, "upload.precreate.start", map[string]any{"remotePath": remotePath, "size": size, "parts": len(blocks), "resumable": true})
		pre, err := c.precreate(ctx, remotePath, size, blocks, wholeMD5, sliceMD5)
		if err != nil {
			c.logUpload(ctx, "upload.precreate.fail", map[string]any{"remotePath": remotePath, "error": err})
			return err
		}
		c.logUpload(ctx, "upload.precreate.done", map[string]any{"remotePath": remotePath, "requestedParts": len(pre.BlockList), "hasUploadID": pre.UploadID != "", "returnType": pre.ReturnType, "resumable": true})
		if pre.ReturnType == 2 {
			return nil
		}
		if len(pre.BlockList) == 0 {
			if pre.UploadID == "" {
				return fmt.Errorf("baidu precreate returned no uploadid for non-rapid upload")
			}
			return c.create(ctx, remotePath, size, blocks, pre.UploadID)
		}
		if pre.UploadID == "" {
			return fmt.Errorf("baidu precreate requested parts without uploadid")
		}
		resume.UploadID = pre.UploadID
		resume.RequestedPart = append([]int(nil), pre.BlockList...)
		if checkpoint != nil {
			if err := checkpoint(resume); err != nil {
				return err
			}
		}
	}
	if resume.UploadID == "" {
		return fmt.Errorf("baidu resumable upload has no uploadid")
	}
	completed := make(map[int]bool, len(resume.CompletedPart))
	for _, part := range resume.CompletedPart {
		completed[part] = true
	}
	server, err := c.uploadServer(ctx, remotePath, resume.UploadID)
	if err != nil {
		return err
	}
	for _, part := range resume.RequestedPart {
		if completed[part] {
			continue
		}
		c.logUpload(ctx, "upload.part.start", map[string]any{"remotePath": remotePath, "part": part, "parts": len(resume.RequestedPart)})
		if err := c.uploadPartFromFile(ctx, server, localPath, remotePath, resume.UploadID, part, resume.ChunkSize); err != nil {
			c.logUpload(ctx, "upload.part.fail", map[string]any{"remotePath": remotePath, "part": part, "error": err})
			return err
		}
		c.logUpload(ctx, "upload.part.done", map[string]any{"remotePath": remotePath, "part": part, "parts": len(resume.RequestedPart)})
		resume.CompletedPart = append(resume.CompletedPart, part)
		completed[part] = true
		if checkpoint != nil {
			if err := checkpoint(resume); err != nil {
				return err
			}
		}
	}
	c.logUpload(ctx, "upload.create.start", map[string]any{"remotePath": remotePath, "hasUploadID": resume.UploadID != "", "resumable": true})
	err = c.create(ctx, remotePath, size, blocks, resume.UploadID)
	if err != nil {
		c.logUpload(ctx, "upload.create.fail", map[string]any{"remotePath": remotePath, "error": err})
		return err
	}
	c.logUpload(ctx, "upload.create.done", map[string]any{"remotePath": remotePath, "resumable": true})
	return nil
}
