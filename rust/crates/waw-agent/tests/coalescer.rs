//! Pipeline coalescing and atomic attach-and-snapshot.

mod support;

use serde_json::json;
use support::CaptureSink;
use waw_agent::{RunPipeline, TOKEN_COALESCE_MS};
use waw_contracts::{AgentStreamEvent, ThinkingStatus};

fn token(text: &str) -> AgentStreamEvent {
    AgentStreamEvent::Token {
        text: text.to_string(),
        request_id: "r1".to_string(),
    }
}

fn thinking(text: &str) -> AgentStreamEvent {
    AgentStreamEvent::Thinking {
        text: text.to_string(),
        request_id: "r1".to_string(),
    }
}

fn tool_call(call_id: &str) -> AgentStreamEvent {
    AgentStreamEvent::ToolCall {
        tool: "shell::exec".to_string(),
        args: json!({ "cmd": "ls" }),
        call_id: call_id.to_string(),
        request_id: "r1".to_string(),
    }
}

#[test]
fn default_window_is_50ms() {
    assert_eq!(TOKEN_COALESCE_MS, 50);
}

#[test]
fn cross_kind_pushes_preserve_chronology() {
    let sink = CaptureSink::new();
    let pipeline = RunPipeline::with_window(Some(sink.as_sink()), TOKEN_COALESCE_MS);

    pipeline.push(token("a"), 0);
    assert!(sink.is_empty(), "token must be buffered, not emitted");

    pipeline.push(thinking("b"), 10);
    assert_eq!(sink.events(), vec![token("a")]);

    pipeline.push(tool_call("c1"), 20);
    let events = sink.events();
    assert_eq!(events.len(), 3);
    assert_eq!(events[0], token("a"));
    assert_eq!(events[1], thinking("b"));
    assert!(
        matches!(&events[2], AgentStreamEvent::ToolCall { call_id, .. } if call_id == "c1"),
        "tool call must come after the text that preceded it: {events:?}"
    );
}

#[test]
fn same_kind_batches_flush_at_the_window() {
    let sink = CaptureSink::new();
    let pipeline = RunPipeline::with_window(Some(sink.as_sink()), 50);

    pipeline.push(token("a"), 0);
    pipeline.push(token("b"), 40);
    pipeline.flush_due(49);
    assert!(sink.is_empty());
    pipeline.flush_due(50);
    assert_eq!(sink.events(), vec![token("ab")]);
}

#[test]
fn attach_discards_buffered_text_and_the_snapshot_carries_it() {
    let old_sink = CaptureSink::new();
    let pipeline = RunPipeline::with_window(Some(old_sink.as_sink()), 50);
    pipeline.push(token("he"), 0);
    assert!(old_sink.is_empty());

    let new_sink = CaptureSink::new();
    let snapshot =
        pipeline.attach_and_snapshot(new_sink.as_sink(), "r1", "2024-01-01T00:00:00.000Z");
    assert_eq!(snapshot.request_id, "r1");
    assert_eq!(snapshot.started_at, "2024-01-01T00:00:00.000Z");
    assert_eq!(snapshot.text.as_deref(), Some("he"));
    assert_eq!(snapshot.blocks.as_ref().map(Vec::len), Some(1));

    // The buffer served the snapshot; it must not be re-sent.
    pipeline.flush_due(100);
    assert!(new_sink.is_empty(), "discarded buffer must stay discarded");
    assert!(
        old_sink.is_empty(),
        "old delivery must not receive it either"
    );

    pipeline.push(token("llo"), 101);
    pipeline.flush_due(151);
    assert_eq!(new_sink.events(), vec![token("llo")]);
    assert_eq!(
        pipeline
            .snapshot("r1", "2024-01-01T00:00:00.000Z")
            .text
            .as_deref(),
        Some("hello")
    );
}

#[test]
fn retract_flushes_the_attempt_then_trims_state() {
    let sink = CaptureSink::new();
    let pipeline = RunPipeline::with_window(Some(sink.as_sink()), 50);
    pipeline.push(token("abcdef"), 0);
    pipeline.push(
        AgentStreamEvent::Retract {
            request_id: "r1".to_string(),
            session_id: Some("s1".to_string()),
            drop_text_chars: Some(6),
            drop_thinking_chars: None,
        },
        1,
    );

    let events = sink.events();
    assert_eq!(events.len(), 2, "text then retract: {events:?}");
    assert_eq!(events[0], token("abcdef"));
    assert!(matches!(
        &events[1],
        AgentStreamEvent::Retract {
            drop_text_chars: Some(6),
            ..
        }
    ));

    let snapshot = pipeline.snapshot("r1", "2024-01-01T00:00:00.000Z");
    assert_eq!(snapshot.text, None);
    assert_eq!(snapshot.blocks, None);
}

#[test]
fn terminal_done_finalizes_open_blocks_after_flushing() {
    let sink = CaptureSink::new();
    let pipeline = RunPipeline::with_window(Some(sink.as_sink()), 50);
    pipeline.push(thinking("hmm"), 0);
    pipeline.push(
        AgentStreamEvent::Done {
            request_id: "r1".to_string(),
            reason: Some("end_turn".to_string()),
        },
        1,
    );

    let events = sink.events();
    assert_eq!(events.len(), 2, "{events:?}");
    assert_eq!(events[0], thinking("hmm"));
    assert!(matches!(&events[1], AgentStreamEvent::Done { .. }));

    let snapshot = pipeline.snapshot("r1", "2024-01-01T00:00:00.000Z");
    let blocks = snapshot.blocks.expect("thinking block");
    match &blocks[0] {
        waw_contracts::SessionAssistantBlock::Thinking { status, .. } => {
            assert_eq!(*status, ThinkingStatus::Done)
        }
        other => panic!("unexpected block {other:?}"),
    }
}

#[test]
fn hitl_prompt_is_part_of_the_snapshot_until_resolved() {
    let sink = CaptureSink::new();
    let pipeline = RunPipeline::with_window(Some(sink.as_sink()), 50);
    pipeline.push(
        AgentStreamEvent::HumanInTheLoop {
            prompt: "Name?".to_string(),
            call_id: "c1".to_string(),
            request_id: "r1".to_string(),
            session_id: Some("s1".to_string()),
            kind: None,
            options: None,
            present: None,
            shell: None,
            workspace: None,
            plan: None,
        },
        0,
    );
    let snapshot = pipeline.snapshot("r1", "2024-01-01T00:00:00.000Z");
    assert_eq!(
        snapshot
            .pending_hitl
            .as_ref()
            .map(|hitl| hitl.call_id.as_str()),
        Some("c1")
    );

    pipeline.push(
        AgentStreamEvent::HitlResolved {
            call_id: "c1".to_string(),
            session_id: "s1".to_string(),
            request_id: Some("r1".to_string()),
        },
        1,
    );
    assert!(pipeline.pending_hitl().is_none());
}
