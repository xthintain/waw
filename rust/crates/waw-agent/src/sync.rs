//! Small runtime-agnostic synchronization helpers.
//!
//! The agent core deliberately uses `std::sync::Mutex`, not a runtime lock:
//! reservation, attach/snapshot, and event application must not await while
//! they hold the state. [`lock`] keeps a poisoned mutex usable — a panic while
//! holding a run-state lock must not wedge every later run.

use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard};
use std::task::{Context, Poll, Waker};

/// Lock a mutex, recovering the guard from poisoning.
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Single-value, single-consumer wakeup used to unblock a run waiting on HITL.
///
/// A run registers a sender in [`crate::active_run::RunRegistry`]; the owner's
/// `hitl_response` (or an interrupt, which answers with `""`) sends the value.
/// Dropping every sender closes the channel so a finished reservation can never
/// leave a waiter parked forever.
pub(crate) struct OneShot<T> {
    state: Arc<Mutex<OneShotState<T>>>,
}

struct OneShotState<T> {
    value: Option<T>,
    waker: Option<Waker>,
    open: bool,
}

struct SenderInner<T> {
    state: Arc<Mutex<OneShotState<T>>>,
}

impl<T> Drop for SenderInner<T> {
    fn drop(&mut self) {
        let waker = {
            let mut state = lock(&self.state);
            state.open = false;
            state.waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    }
}

/// Cloneable sending half; the channel closes when the last clone drops.
pub(crate) struct OneShotSender<T> {
    inner: Arc<SenderInner<T>>,
}

impl<T> Clone for OneShotSender<T> {
    fn clone(&self) -> Self {
        Self {
            inner: Arc::clone(&self.inner),
        }
    }
}

impl<T> OneShotSender<T> {
    /// Deliver `value` unless the channel already has one or was closed.
    pub(crate) fn send(&self, value: T) {
        let waker = {
            let mut state = lock(&self.inner.state);
            if state.value.is_some() || !state.open {
                return;
            }
            state.value = Some(value);
            state.waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    }
}

/// Create a one-shot channel. The returned receiver resolves to `Some(value)`
/// on send or `None` when all senders are dropped. Delivering the value closes
/// the channel; a send that loses the race is ignored.
pub(crate) fn one_shot<T>() -> (OneShotSender<T>, OneShot<T>) {
    let state = Arc::new(Mutex::new(OneShotState {
        value: None,
        waker: None,
        open: true,
    }));
    (
        OneShotSender {
            inner: Arc::new(SenderInner {
                state: Arc::clone(&state),
            }),
        },
        OneShot { state },
    )
}

impl<T> Future for OneShot<T> {
    type Output = Option<T>;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let mut state = lock(&self.state);
        if let Some(value) = state.value.take() {
            // One-shot: once the value is delivered, later sends are dropped.
            state.open = false;
            return Poll::Ready(Some(value));
        }
        if !state.open {
            return Poll::Ready(None);
        }
        state.waker = Some(cx.waker().clone());
        Poll::Pending
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::task::Wake;

    struct CountingWaker(Mutex<u32>);

    impl Wake for CountingWaker {
        fn wake(self: Arc<Self>) {
            *lock(&self.0) += 1;
        }
    }

    fn ready(future: &mut OneShot<u8>) -> Poll<Option<u8>> {
        let waker = Arc::new(CountingWaker(Mutex::new(0))).into();
        let mut cx = Context::from_waker(&waker);
        Pin::new(future).poll(&mut cx)
    }

    #[test]
    fn send_wakes_the_waiter_once() {
        let (sender, mut receiver) = one_shot();
        assert!(ready(&mut receiver).is_pending());
        sender.send(7);
        assert_eq!(ready(&mut receiver), Poll::Ready(Some(7)));
        sender.send(8);
        assert_eq!(ready(&mut receiver), Poll::Ready(None));
    }

    #[test]
    fn dropping_the_sender_closes_the_channel() {
        let (sender, mut receiver) = one_shot::<u8>();
        assert!(ready(&mut receiver).is_pending());
        drop(sender);
        assert_eq!(ready(&mut receiver), Poll::Ready(None));
    }

    #[test]
    fn a_wake_count_is_paid_on_send() {
        let (sender, mut receiver) = one_shot();
        let waker = Arc::new(CountingWaker(Mutex::new(0)));
        let wake = Waker::from(Arc::clone(&waker));
        let mut cx = Context::from_waker(&wake);
        assert!(Pin::new(&mut receiver).poll(&mut cx).is_pending());
        sender.send(1);
        assert_eq!(*lock(&waker.0), 1);
    }
}
