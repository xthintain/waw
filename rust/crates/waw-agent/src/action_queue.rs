//! Run-time action queue: user messages typed while a run is streaming.
//!
//! Node's `ActionQueue` also carries model tool calls between the runner and
//! the executor. The Rust core executes tool calls inline, so only the user
//! side is needed here: queued messages are merged (one batch) into the
//! conversation before the next model turn, exactly like
//! `buildMergedUserMessage` in `agent-runner.ts`.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// One queued user message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueuedUser {
    pub text: String,
    /// Attachment filenames, rendered in the merged prompt.
    pub attachments: Vec<String>,
}

/// FIFO of user messages for one active run.
#[derive(Debug, Default)]
pub struct ActionQueue {
    items: Mutex<Vec<QueuedUser>>,
    seq: AtomicU64,
}

impl ActionQueue {
    pub fn new() -> Self {
        Self::default()
    }

    /// Enqueue one user message and return its 1-based ack sequence.
    pub fn push_user(&self, text: String, attachments: Vec<String>) -> u64 {
        let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        self.items
            .lock()
            .expect("action queue poisoned")
            .push(QueuedUser { text, attachments });
        seq
    }

    /// Drain the queue. Node batches consecutive user entries; the Rust queue
    /// only contains user entries, so one drain is one batch.
    pub fn dequeue_users(&self) -> Option<Vec<QueuedUser>> {
        let mut items = self.items.lock().expect("action queue poisoned");
        if items.is_empty() {
            None
        } else {
            Some(std::mem::take(&mut *items))
        }
    }

    /// Clear on run teardown.
    pub fn clear(&self) {
        self.items.lock().expect("action queue poisoned").clear();
    }
}

/// `buildMergedUserPrompt`, byte for byte.
pub fn merged_user_prompt(users: &[QueuedUser]) -> String {
    let parts: Vec<String> = users
        .iter()
        .enumerate()
        .map(|(index, user)| {
            let attachments = if user.attachments.is_empty() {
                String::new()
            } else {
                format!("\n[附件: {}]", user.attachments.join(", "))
            };
            format!("[排队请求 {}] {}{attachments}", index + 1, user.text)
        })
        .collect();
    format!(
        "用户在对话进行中追加了以下排队请求，请一并处理（数量：{}）：\n{}",
        users.len(),
        parts.join("\n")
    )
}

/// The priority reminder appended after a merged batch.
pub const QUEUED_INPUT_PRIORITY_REMINDER: &str = "（系统提示）以下是用户在运行期间追加的排队请求。请：
1. 识别每条请求的优先级：用户若明确标注 P1/P2/P3，按标注执行（数字越小优先级越高）；未标注时由你自主判断。
2. 这些请求不分先后顺序，请按优先级从高到低一并处理，不要遗漏任何一条。
3. 处理时以当前对话上下文为准，把它们作为追加到当前任务中的新指令看待。";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_messages_merge_in_order_and_drain_once() {
        let queue = ActionQueue::new();
        assert_eq!(queue.push_user("first".into(), vec![]), 1);
        assert_eq!(queue.push_user("second".into(), vec!["a.png".into()]), 2);
        let batch = queue.dequeue_users().expect("batch");
        assert_eq!(batch.len(), 2);
        let prompt = merged_user_prompt(&batch);
        assert!(prompt.starts_with("用户在对话进行中追加了以下排队请求，请一并处理（数量：2）："));
        assert!(prompt.contains("[排队请求 1] first"));
        assert!(prompt.contains("[排队请求 2] second\n[附件: a.png]"));
        assert!(queue.dequeue_users().is_none());
    }
}
