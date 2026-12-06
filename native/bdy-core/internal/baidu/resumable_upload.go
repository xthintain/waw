package baidu

import (
	"context"
	"fmt"
	"os"
	"sync"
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

func cloneUploadResume(r UploadResume) UploadResume {
	return UploadResume{
		UploadID:      r.UploadID,
		ChunkSize:     r.ChunkSize,
		RequestedPart: append([]int(nil), r.RequestedPart...),
		CompletedPart: append([]int(nil), r.CompletedPart...),
	}
}

func (c Client) uploadResumable(
	ctx context.Context,
	localPath, remotePath string,
	size int64,
	resume UploadResume,
	checkpoint func(UploadResume) error,
) error {
	blocks, wholeMD5, sliceMD5, err := fileUploadMD5s(localPath, resume.ChunkSize)
	if err != nil {
		return err
	}
	if resume.UploadID == "" && len(resume.RequestedPart) == 0 {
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
			if err := checkpoint(cloneUploadResume(resume)); err != nil {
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
	remaining := make([]int, 0, len(resume.RequestedPart))
	for _, part := range resume.RequestedPart {
		if !completed[part] {
			remaining = append(remaining, part)
		}
	}
	if len(remaining) > 0 {
		server, err := c.uploadServer(ctx, remotePath, resume.UploadID)
		if err != nil {
			return err
		}
		if err := c.uploadResumableParts(ctx, server, localPath, remotePath, &resume, remaining, checkpoint); err != nil {
			return err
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

func (c Client) uploadResumableParts(
	ctx context.Context,
	server, localPath, remotePath string,
	resume *UploadResume,
	remaining []int,
	checkpoint func(UploadResume) error,
) error {
	totalParts := len(resume.RequestedPart)
	workers := uploadConcurrency()
	if workers > len(remaining) {
		workers = len(remaining)
	}
	if workers < 1 {
		workers = 1
	}
	if workers == 1 {
		for _, part := range remaining {
			c.logUpload(ctx, "upload.part.start", map[string]any{"remotePath": remotePath, "part": part, "parts": totalParts})
			if err := c.uploadPartFromFile(ctx, server, localPath, remotePath, resume.UploadID, part, resume.ChunkSize); err != nil {
				c.logUpload(ctx, "upload.part.fail", map[string]any{"remotePath": remotePath, "part": part, "error": err})
				return err
			}
			c.logUpload(ctx, "upload.part.done", map[string]any{"remotePath": remotePath, "part": part, "parts": totalParts})
			resume.CompletedPart = append(resume.CompletedPart, part)
			if checkpoint != nil {
				if err := checkpoint(cloneUploadResume(*resume)); err != nil {
					return err
				}
			}
		}
		return nil
	}

	uploadCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	jobs := make(chan int)
	var (
		mu       sync.Mutex
		firstErr error
		wg       sync.WaitGroup
	)
	recordErr := func(err error) {
		mu.Lock()
		if firstErr == nil {
			firstErr = err
			cancel()
		}
		mu.Unlock()
	}

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for part := range jobs {
				if uploadCtx.Err() != nil {
					return
				}
				c.logUpload(uploadCtx, "upload.part.start", map[string]any{"remotePath": remotePath, "part": part, "parts": totalParts})
				if err := c.uploadPartFromFile(uploadCtx, server, localPath, remotePath, resume.UploadID, part, resume.ChunkSize); err != nil {
					c.logUpload(uploadCtx, "upload.part.fail", map[string]any{"remotePath": remotePath, "part": part, "error": err})
					recordErr(err)
					return
				}
				c.logUpload(uploadCtx, "upload.part.done", map[string]any{"remotePath": remotePath, "part": part, "parts": totalParts})
				mu.Lock()
				resume.CompletedPart = append(resume.CompletedPart, part)
				snap := cloneUploadResume(*resume)
				var cpErr error
				if checkpoint != nil {
					cpErr = checkpoint(snap)
				}
				mu.Unlock()
				if cpErr != nil {
					recordErr(cpErr)
					return
				}
			}
		}()
	}

sendParts:
	for _, part := range remaining {
		select {
		case <-uploadCtx.Done():
			break sendParts
		case jobs <- part:
		}
	}
	close(jobs)
	wg.Wait()
	if firstErr != nil {
		return firstErr
	}
	return ctx.Err()
}
