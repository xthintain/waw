//! Run-loop behavior: CAS reservation, cancellation, HITL, retry/retract,
//! duplicate ids, empty output, and error propagation.

mod support;

use std::sync::Arc;

use serde_json::json;
use support::{
    block_on, call, count_events, default_ports, finish, permanent_error, poll_once, ports_with,
    request, retryable_error, text, CaptureSink, FakeStore, FakeTools, Script, ScriptedLlm,
    TestClock,
};
use waw_agent::{
    execute_run, CheckpointStatus, ControlError, RetryPolicy, RunCompletion, RunRegistry,
    BUSY_SESSION_MESSAGE, DUPLICATE_CALL_ID_NOTICE, EMPTY_MESSAGES_MESSAGE, EMPTY_STREAM_MESSAGE,
    HITL_TOOL,
};
use waw_contracts::{
    AgentStreamEvent, ContextStatsReason, InterruptedReason, LlmMessage, LlmUserContent,
    RunOutcome as WireRunOutcome, ToolContent,
};

fn is_run_started(event: &AgentStreamEvent) -> bool {
    matches!(event, AgentStreamEvent::RunStarted { .. })
}

fn is_error(event: &AgentStreamEvent) -> bool {
    matches!(event, AgentStreamEvent::Error { .. })
}

// ---------------------------------------------------------------------------
// Reservation (CAS before the first await)
// ---------------------------------------------------------------------------

#[test]
fn double_concurrent_run_yields_one_started_and_one_error() {
    let registry = Arc::new(RunRegistry::new());
    let winner_sink = CaptureSink::new();
    let loser_sink = CaptureSink::new();
    let llm = Arc::new(ScriptedLlm::new(vec![Script::PendingThen(vec![
        text("hello"),
        finish("end_turn"),
    ])]));
    let ports = default_ports(Arc::clone(&llm));

    let mut winner = Box::pin(execute_run(
        Arc::clone(&registry),
        ports.clone(),
        request(
            "run-a",
            "user-a",
            "session-1",
            "first",
            Some(winner_sink.as_sink()),
        ),
    ));
    // First poll: the run reserves synchronously, emits run_started, then parks
    // on the (pending) model stream.
    assert!(poll_once(winner.as_mut()).is_pending());
    assert_eq!(registry.active_run_count(), 1);

    // A second run for the same (user, session) is now observably busy.
    let loser = block_on(execute_run(
        Arc::clone(&registry),
        ports.clone(),
        request(
            "run-b",
            "user-a",
            "session-1",
            "second",
            Some(loser_sink.as_sink()),
        ),
    ));
    assert_eq!(
        loser,
        RunCompletion::Rejected {
            request_id: "run-b".to_string(),
            active_request_id: "run-a".to_string(),
        }
    );

    let winner_completion = block_on(winner);
    assert_eq!(
        winner_completion,
        RunCompletion::Done {
            request_id: "run-a".to_string()
        }
    );
    assert_eq!(registry.active_run_count(), 0);

    let winner_events = winner_sink.events();
    let loser_events = loser_sink.events();
    assert_eq!(count_events(&winner_events, is_run_started), 1);
    assert_eq!(count_events(&loser_events, is_run_started), 0);
    assert_eq!(count_events(&loser_events, is_error), 1);
    match &loser_events[0] {
        AgentStreamEvent::Error {
            message,
            request_id,
        } => {
            assert_eq!(message, BUSY_SESSION_MESSAGE);
            assert_eq!(request_id, "run-a", "must point at the active run");
        }
        other => panic!("unexpected rejection event {other:?}"),
    }
    // The winner really streamed and closed.
    assert!(winner_events
        .iter()
        .any(|event| matches!(event, AgentStreamEvent::Token { text, .. } if text == "hello")));
    assert!(winner_events
        .iter()
        .any(|event| matches!(event, AgentStreamEvent::Done { .. })));
}

#[test]
fn sessions_are_scoped_per_user() {
    use waw_agent::{ReserveOutcome, ReserveRequest};

    let registry = RunRegistry::new();
    let sink = CaptureSink::new();
    let reserve = |request_id: &str, user_id: &str| {
        registry.try_reserve(ReserveRequest {
            request_id: request_id.to_string(),
            user_id: user_id.to_string(),
            session_id: "shared-id".to_string(),
            started_at_ms: 0,
            delivery: Some(sink.as_sink()),
        })
    };
    assert!(matches!(
        reserve("r1", "user-a"),
        ReserveOutcome::Reserved(_)
    ));
    assert!(matches!(reserve("r2", "user-a"), ReserveOutcome::Busy(_)));
    // Same session id, different tenant: not a conflict.
    assert!(matches!(
        reserve("r3", "user-b"),
        ReserveOutcome::Reserved(_)
    ));
    assert_eq!(registry.active_run_count(), 2);
}

// ---------------------------------------------------------------------------
// Cancellation and the cross-tenant control plane
// ---------------------------------------------------------------------------

#[test]
fn interrupt_cancels_mid_stream_without_emitting_late_tokens() {
    let registry = Arc::new(RunRegistry::new());
    let sink = CaptureSink::new();
    let llm = Arc::new(ScriptedLlm::new(vec![Script::PendingThen(vec![
        text("late"),
        finish("end_turn"),
    ])]));
    let ports = default_ports(llm);

    let mut run = Box::pin(execute_run(
        Arc::clone(&registry),
        ports,
        request("run-c", "user-a", "session-1", "hi", Some(sink.as_sink())),
    ));
    assert!(poll_once(run.as_mut()).is_pending());

    registry
        .interrupt("user-a", "run-c")
        .expect("owner may interrupt");
    let completion = block_on(run);
    assert_eq!(
        completion,
        RunCompletion::Interrupted {
            request_id: "run-c".to_string(),
            reason: InterruptedReason::UserInterrupt,
        }
    );
    assert_eq!(registry.active_run_count(), 0);

    let events = sink.events();
    assert_eq!(
        count_events(&events, |event| matches!(
            event,
            AgentStreamEvent::Token { .. }
        )),
        0,
        "the in-flight token must be dropped: {events:?}"
    );
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::Interrupted {
            reason: InterruptedReason::UserInterrupt,
            ..
        }
    )));
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::RunEnded {
            outcome: WireRunOutcome::Interrupted,
            ..
        }
    )));
}

#[test]
fn interrupted_checkpoint_carries_the_current_turns_partial_text() {
    let registry = Arc::new(RunRegistry::new());
    let sink = CaptureSink::new();
    // First token arrives, the next poll parks, then the interrupt lands before
    // the following token is consumed: only "half" belongs to this turn.
    let llm = Arc::new(ScriptedLlm::new(vec![Script::PendingAt(
        1,
        vec![text("half"), text("late"), finish("end_turn")],
    )]));
    let store = FakeStore::default();
    let ports = ports_with(
        Arc::clone(&llm),
        Arc::new(FakeTools::default()),
        TestClock::at(1_700_000_000_000),
        store.clone(),
    );
    let mut run = Box::pin(execute_run(
        Arc::clone(&registry),
        ports,
        request("run-p", "user-a", "session-1", "hi", Some(sink.as_sink())),
    ));
    assert!(poll_once(run.as_mut()).is_pending());

    registry
        .interrupt("user-a", "run-p")
        .expect("owner may interrupt");
    assert!(matches!(block_on(run), RunCompletion::Interrupted { .. }));

    assert!(sink.events().iter().any(|event| matches!(
        event,
        AgentStreamEvent::Token { text, .. } if text == "half"
    )));
    let checkpoints = store.checkpoints();
    let checkpoint = checkpoints.last().expect("interrupted checkpoint");
    assert_eq!(checkpoint.status, CheckpointStatus::Interrupted);
    assert_eq!(
        checkpoint.partial_assistant_text.as_deref(),
        Some("half"),
        "only the uncommitted current-turn text is reattached on resume"
    );
    assert_eq!(
        checkpoint.messages.len(),
        1,
        "the partial text must not also be committed to messages"
    );
}

#[test]
fn another_user_cannot_interrupt_the_run() {
    let registry = Arc::new(RunRegistry::new());
    let sink = CaptureSink::new();
    let llm = Arc::new(ScriptedLlm::new(vec![Script::PendingThen(vec![
        text("hello"),
        finish("end_turn"),
    ])]));
    let ports = default_ports(llm);

    let mut run = Box::pin(execute_run(
        Arc::clone(&registry),
        ports,
        request("run-a", "user-a", "session-1", "hi", Some(sink.as_sink())),
    ));
    assert!(poll_once(run.as_mut()).is_pending());

    assert_eq!(
        registry.interrupt("user-b", "run-a"),
        Err(ControlError::Forbidden)
    );
    let handle = registry.get("run-a").expect("run is still live");
    assert!(!handle.cancel().is_cancelled(), "target must be untouched");

    // The owner can still finish normally.
    assert_eq!(
        block_on(run),
        RunCompletion::Done {
            request_id: "run-a".to_string()
        }
    );
}

#[test]
fn another_user_cannot_answer_the_hitl_prompt() {
    let registry = Arc::new(RunRegistry::new());
    let sink = CaptureSink::new();
    let store = FakeStore::default();
    let llm = Arc::new(ScriptedLlm::new(vec![
        Script::Items(vec![
            call("c1", HITL_TOOL, json!({ "prompt": "Name?" })),
            finish("tool_use"),
        ]),
        Script::Items(vec![text("done"), finish("end_turn")]),
    ]));
    let ports = ports_with(
        Arc::clone(&llm),
        Arc::new(FakeTools::default()),
        TestClock::at(1_700_000_000_000),
        store.clone(),
    );

    let mut run = Box::pin(execute_run(
        Arc::clone(&registry),
        ports,
        request(
            "run-hitl",
            "user-a",
            "session-1",
            "hi",
            Some(sink.as_sink()),
        ),
    ));
    assert!(poll_once(run.as_mut()).is_pending());
    assert!(sink.events().iter().any(|event| matches!(
        event,
        AgentStreamEvent::HumanInTheLoop { call_id, .. } if call_id == "c1"
    )));

    assert_eq!(
        registry.respond_hitl("user-b", "c1", "evil".to_string()),
        Err(ControlError::Forbidden)
    );
    // The prompt is still pending for its owner: the run stays parked.
    assert!(poll_once(run.as_mut()).is_pending());

    assert_eq!(
        registry.respond_hitl("user-a", "c1", "Ada".to_string()),
        Ok(())
    );
    assert_eq!(
        block_on(run),
        RunCompletion::Done {
            request_id: "run-hitl".to_string()
        }
    );

    let events = sink.events();
    let resolved_at = events
        .iter()
        .position(|event| {
            matches!(
                event,
                AgentStreamEvent::HitlResolved { call_id, .. } if call_id == "c1"
            )
        })
        .expect("hitl_resolved");
    let result_at = events
        .iter()
        .position(|event| {
            matches!(
                event,
                AgentStreamEvent::ToolResult { call_id, .. } if call_id == "c1"
            )
        })
        .expect("tool_result");
    assert!(resolved_at < result_at, "{events:?}");
    match &events[result_at] {
        AgentStreamEvent::ToolResult { result, .. } => match &result.content[0] {
            ToolContent::Text { text } => assert_eq!(text, "Ada"),
            other => panic!("unexpected tool content {other:?}"),
        },
        other => panic!("unexpected event {other:?}"),
    }
    assert!(
        !events.iter().any(|event| matches!(
            event,
            AgentStreamEvent::ToolResult { result, .. }
                if result.content.iter().any(|content| matches!(content, ToolContent::Text { text } if text == "evil"))
        )),
        "the rejected answer must never reach the run"
    );
    assert!(store
        .statuses()
        .contains(&waw_agent::CheckpointStatus::AwaitingHitl));
    assert!(store
        .statuses()
        .contains(&waw_agent::CheckpointStatus::Running));
}

// ---------------------------------------------------------------------------
// Duplicate callIds, empty output, retries, errors
// ---------------------------------------------------------------------------

#[test]
fn duplicate_call_ids_execute_once_and_emit_one_notice() {
    let registry = Arc::new(RunRegistry::new());
    let sink = CaptureSink::new();
    let tools = Arc::new(FakeTools::default());
    let llm = Arc::new(ScriptedLlm::new(vec![
        Script::Items(vec![
            call("dup", "shell::exec", json!({ "n": 1 })),
            call("dup", "shell::exec", json!({ "n": 2 })),
            finish("tool_use"),
        ]),
        Script::Items(vec![text("ok"), finish("end_turn")]),
    ]));
    let ports = ports_with(
        Arc::clone(&llm),
        Arc::clone(&tools),
        TestClock::at(1_700_000_000_000),
        FakeStore::default(),
    );

    let completion = block_on(execute_run(
        Arc::clone(&registry),
        ports,
        request("run-dup", "user-a", "session-1", "hi", Some(sink.as_sink())),
    ));
    assert_eq!(
        completion,
        RunCompletion::Done {
            request_id: "run-dup".to_string()
        }
    );
    assert_eq!(tools.calls().len(), 1, "the duplicate must not execute");
    assert_eq!(
        tools.calls()[0].args,
        json!({ "n": 1 }),
        "the first occurrence wins"
    );

    let events = sink.events();
    assert_eq!(
        count_events(&events, |event| matches!(
            event,
            AgentStreamEvent::ToolCall { call_id, .. } if call_id == "dup"
        )),
        1
    );
    assert_eq!(
        count_events(&events, |event| matches!(
            event,
            AgentStreamEvent::ToolResult { call_id, .. } if call_id == "dup"
        )),
        1
    );
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::Notice { message, .. }
            if message.contains(DUPLICATE_CALL_ID_NOTICE) && message.contains("dup")
    )));
}

#[test]
fn empty_model_output_errors_with_the_frozen_text() {
    let registry = Arc::new(RunRegistry::new());
    let sink = CaptureSink::new();
    let llm = Arc::new(ScriptedLlm::new(vec![Script::Items(Vec::new())]));
    let ports = default_ports(llm);

    let completion = block_on(execute_run(
        Arc::clone(&registry),
        ports,
        request(
            "run-empty",
            "user-a",
            "session-1",
            "hi",
            Some(sink.as_sink()),
        ),
    ));
    assert_eq!(
        completion,
        RunCompletion::Failed {
            request_id: "run-empty".to_string(),
            message: EMPTY_STREAM_MESSAGE.to_string(),
        }
    );
    assert_eq!(registry.active_run_count(), 0);
    let events = sink.events();
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::Error { message, request_id }
            if message == EMPTY_STREAM_MESSAGE && request_id == "run-empty"
    )));
}

#[test]
fn run_without_input_or_history_fails_before_calling_the_model() {
    let registry = Arc::new(RunRegistry::new());
    let sink = CaptureSink::new();
    let llm = Arc::new(ScriptedLlm::new(Vec::new()));
    let ports = default_ports(Arc::clone(&llm));

    let completion = block_on(execute_run(
        Arc::clone(&registry),
        ports,
        request("run-blank", "user-a", "session-1", "", Some(sink.as_sink())),
    ));
    assert_eq!(
        completion,
        RunCompletion::Failed {
            request_id: "run-blank".to_string(),
            message: EMPTY_MESSAGES_MESSAGE.to_string(),
        }
    );
    assert_eq!(llm.calls(), 0);
    assert!(sink.events().iter().any(|event| matches!(
        event,
        AgentStreamEvent::Error { message, .. } if message == EMPTY_MESSAGES_MESSAGE
    )));
}

#[test]
fn retryable_failure_retracts_then_retries() {
    let registry = Arc::new(RunRegistry::new());
    let sink = CaptureSink::new();
    let llm = Arc::new(ScriptedLlm::new(vec![
        Script::Items(vec![text("partial"), retryable_error("fetch failed")]),
        Script::Items(vec![text("final"), finish("end_turn")]),
    ]));
    let ports = default_ports(Arc::clone(&llm));
    let mut request = request(
        "run-retry",
        "user-a",
        "session-1",
        "hi",
        Some(sink.as_sink()),
    );
    request.retry = RetryPolicy {
        attempts: 1,
        base_delay_ms: 3_000,
        max_delay_ms: 30_000,
    };

    let completion = block_on(execute_run(Arc::clone(&registry), ports, request));
    assert_eq!(
        completion,
        RunCompletion::Done {
            request_id: "run-retry".to_string()
        }
    );
    assert_eq!(llm.calls(), 2);

    let events = sink.events();
    let sequence: Vec<String> = events
        .iter()
        .filter_map(|event| match event {
            AgentStreamEvent::Token { text, .. } => Some(format!("token:{text}")),
            AgentStreamEvent::Retract { .. } => Some("retract".to_string()),
            AgentStreamEvent::Notice { message, .. } => Some(format!("notice:{message}")),
            AgentStreamEvent::Done { .. } => Some("done".to_string()),
            _ => None,
        })
        .collect();
    assert_eq!(
        sequence,
        vec![
            "token:partial".to_string(),
            "retract".to_string(),
            "notice:模型请求中断（fetch failed），3s 后进行第 1/1 次重试".to_string(),
            "token:final".to_string(),
            "done".to_string(),
        ]
    );
    let retract = events.iter().find_map(|event| match event {
        AgentStreamEvent::Retract {
            drop_text_chars,
            drop_thinking_chars,
            ..
        } => Some((*drop_text_chars, *drop_thinking_chars)),
        _ => None,
    });
    assert_eq!(retract, Some((Some(7), None)));
}

#[test]
fn permanent_failure_propagates_without_retrying() {
    let registry = Arc::new(RunRegistry::new());
    let sink = CaptureSink::new();
    let llm = Arc::new(ScriptedLlm::new(vec![Script::Items(vec![
        permanent_error("LLM request failed: 401 Unauthorized"),
    ])]));
    let ports = default_ports(Arc::clone(&llm));
    let mut request = request(
        "run-fail",
        "user-a",
        "session-1",
        "hi",
        Some(sink.as_sink()),
    );
    request.retry = RetryPolicy {
        attempts: 5,
        ..RetryPolicy::default()
    };

    let completion = block_on(execute_run(Arc::clone(&registry), ports, request));
    assert_eq!(
        completion,
        RunCompletion::Failed {
            request_id: "run-fail".to_string(),
            message: "LLM request failed: 401 Unauthorized".to_string(),
        }
    );
    assert_eq!(llm.calls(), 1, "non-retryable errors must not be retried");
    assert!(sink.events().iter().any(|event| matches!(
        event,
        AgentStreamEvent::Error { message, .. }
            if message == "LLM request failed: 401 Unauthorized"
    )));
    assert_eq!(registry.active_run_count(), 0);
}

#[test]
fn tool_errors_fail_the_run() {
    let registry = Arc::new(RunRegistry::new());
    let sink = CaptureSink::new();
    let tools = Arc::new(FakeTools::failing("boom"));
    let llm = Arc::new(ScriptedLlm::new(vec![Script::Items(vec![
        call("c1", "shell::exec", json!({ "cmd": "false" })),
        finish("tool_use"),
    ])]));
    let ports = ports_with(
        Arc::clone(&llm),
        tools,
        TestClock::at(1_700_000_000_000),
        FakeStore::default(),
    );

    let completion = block_on(execute_run(
        Arc::clone(&registry),
        ports,
        request(
            "run-tool",
            "user-a",
            "session-1",
            "hi",
            Some(sink.as_sink()),
        ),
    ));
    assert_eq!(
        completion,
        RunCompletion::Failed {
            request_id: "run-tool".to_string(),
            message: "boom".to_string(),
        }
    );
    assert!(sink.events().iter().any(|event| matches!(
        event,
        AgentStreamEvent::Error { message, .. } if message == "boom"
    )));
    assert_eq!(registry.active_run_count(), 0);
}

#[test]
fn queued_user_messages_are_merged_before_the_next_model_turn() {
    let registry = Arc::new(RunRegistry::new());
    let sink = CaptureSink::new();
    let llm = Arc::new(ScriptedLlm::new(vec![Script::Items(vec![
        text("done"),
        finish("end_turn"),
    ])]));
    let ports = default_ports(Arc::clone(&llm));
    let queue = Arc::new(waw_agent::action_queue::ActionQueue::new());
    queue.push_user("also do this".into(), vec!["spec.pdf".into()]);
    let mut run = request(
        "run-queue",
        "user-a",
        "session-1",
        "first",
        Some(sink.as_sink()),
    );
    run.action_queue = Some(Arc::clone(&queue));

    let completion = block_on(execute_run(Arc::clone(&registry), ports, run));
    assert!(matches!(completion, RunCompletion::Done { .. }));
    let sent = llm.requests();
    assert_eq!(sent.len(), 1);
    let texts: Vec<String> = sent[0]
        .messages
        .iter()
        .filter_map(|message| match message {
            LlmMessage::User { content } => Some(match content {
                LlmUserContent::Text(text) => text.clone(),
                LlmUserContent::Parts(_) => String::new(),
            }),
            _ => None,
        })
        .collect();
    assert!(texts
        .iter()
        .any(|text| text.contains("[排队请求 1] also do this")));
    assert!(texts.iter().any(|text| text.contains("[附件: spec.pdf]")));
    assert!(texts
        .iter()
        .any(|text| text.starts_with("（系统提示）以下是用户在运行期间追加的排队请求")));
    assert!(queue.dequeue_users().is_none());
}

#[test]
fn hard_limit_compacts_once_before_the_next_model_turn() {
    let registry = Arc::new(RunRegistry::new());
    let sink = CaptureSink::new();
    let llm = Arc::new(ScriptedLlm::new(vec![Script::Items(vec![
        text("compacted"),
        finish("end_turn"),
    ])]));
    let ports = default_ports(Arc::clone(&llm));
    let mut run = request(
        "run-compact",
        "user-a",
        "session-1",
        "new input",
        Some(sink.as_sink()),
    );
    run.history = (0..40)
        .map(|index| LlmMessage::User {
            content: LlmUserContent::Text(format!("history {index} {}", "x".repeat(200))),
        })
        .collect();
    run.limit_tokens = Some(1_000);
    run.threshold_tokens = Some(500);
    run.compaction = Some(waw_agent::compaction::CompactionOptions::default());

    let completion = block_on(execute_run(Arc::clone(&registry), ports, run));
    assert!(matches!(completion, RunCompletion::Done { .. }));

    let events = sink.events();
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::ContextStats {
            compressing: Some(true),
            blocking: Some(true),
            reason: Some(ContextStatsReason::HardLimit),
            ..
        }
    )));
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::ContextStats {
            compressed: true,
            compressing: Some(false),
            ..
        }
    )));
    assert!(events.iter().any(|event| matches!(
        event,
        AgentStreamEvent::Notice { message, .. } if message.contains("已压缩")
    )));

    let sent = llm.requests();
    assert_eq!(sent.len(), 1);
    assert!(sent[0].messages.len() < 41);
    assert!(sent[0].messages.iter().any(|message| matches!(
        message,
        LlmMessage::User { content } if matches!(content, LlmUserContent::Text(text) if text.starts_with(waw_agent::compaction::EXTRACTIVE_MARKER))
    )));
    assert_eq!(registry.active_run_count(), 0);
}
