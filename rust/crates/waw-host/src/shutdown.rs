//! One shutdown signal shared by the HTTP server, the SSE streams, and the
//! stdio host.
//!
//! Node's host ends every SSE response before `server.close()`, because an
//! active `text/event-stream` response is an open connection and `close()`
//! waits for it. The Rust skeleton has the same requirement: graceful shutdown
//! alone stops accepting connections but never ends a live stream. All sinks
//! therefore watch the same `watch` channel.

use tokio::sync::watch;

/// A sender/receiver pair, initially "not shutting down".
pub fn channel() -> (watch::Sender<bool>, watch::Receiver<bool>) {
    watch::channel(false)
}

/// Ask every watcher to stop. Idempotent.
///
/// `send_replace` rather than `send`: `send` refuses when no receiver exists
/// yet, and a stop requested before the first watcher subscribes must not be
/// forgotten.
pub fn request(sender: &watch::Sender<bool>) {
    sender.send_replace(true);
}

/// Whether a stop has already been requested.
pub fn requested(receiver: &watch::Receiver<bool>) -> bool {
    *receiver.borrow()
}

/// Resolve once a stop is requested, or when the sender is dropped.
///
/// A receiver created *after* [`request`] would miss the change notification,
/// so the current value is checked first.
pub async fn wait(receiver: &mut watch::Receiver<bool>) {
    if requested(receiver) {
        return;
    }
    loop {
        if receiver.changed().await.is_err() {
            return;
        }
        if requested(receiver) {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn wait_returns_immediately_when_already_requested() {
        let (sender, mut receiver) = channel();
        request(&sender);
        tokio::time::timeout(Duration::from_millis(50), wait(&mut receiver))
            .await
            .expect("already-requested wait must not block");
    }

    #[tokio::test]
    async fn a_stop_requested_before_any_receiver_is_not_lost() {
        let (sender, _) = channel();
        request(&sender);
        let mut receiver = sender.subscribe();
        assert!(requested(&receiver));
        tokio::time::timeout(Duration::from_millis(50), wait(&mut receiver))
            .await
            .expect("a recorded stop must be visible to a late receiver");
    }

    #[tokio::test]
    async fn wait_wakes_on_request() {
        let (sender, mut receiver) = channel();
        let task = tokio::spawn(async move {
            wait(&mut receiver).await;
        });
        request(&sender);
        tokio::time::timeout(Duration::from_secs(1), task)
            .await
            .expect("wait must wake")
            .expect("task");
    }

    #[tokio::test]
    async fn dropping_the_sender_also_releases_waiters() {
        let (sender, mut receiver) = channel();
        drop(sender);
        tokio::time::timeout(Duration::from_millis(50), wait(&mut receiver))
            .await
            .expect("a dropped sender means nothing is left to stop");
    }
}
