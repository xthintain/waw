//! Attachment reference shared by run/queue/HITL messages and session history.
//!
//! Mirrors `packages/shared-types/src/attachments.ts` `AttachmentRef`
//! (`Pick<Attachment, 'id' | 'filename' | 'contentType' | 'size' | 'url' |
//! 'thumbUrl'>`). The full `Attachment` record is an upload/API concern and is
//! deliberately not duplicated here.

use serde::{Deserialize, Serialize};

/// Lightweight attachment metadata carried inside a message (no bytes).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentRef {
    pub id: String,
    pub filename: String,
    pub content_type: String,
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumb_url: Option<String>,
}
