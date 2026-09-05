package timeline

import "context"

// UploadResume is persisted per remote object. RequestedPart comes from the
// provider precreate response; CompletedPart is checkpointed after every part.
type UploadResume struct {
	UploadID      string `json:"uploadId,omitempty"`
	ChunkSize     int64  `json:"chunkSize,omitempty"`
	RequestedPart []int  `json:"requestedParts,omitempty"`
	CompletedPart []int  `json:"completedParts,omitempty"`
}

// ResumableTransfer is an optional extension for providers that expose a
// multipart upload session. Callers keep using RemoteTransfer for every other
// provider and only opt in when this capability is present.
type ResumableTransfer interface {
	RemoteTransfer
	UploadResumable(
		ctx context.Context,
		localPath, remotePath string,
		state UploadResume,
		checkpoint func(UploadResume) error,
	) error
}
