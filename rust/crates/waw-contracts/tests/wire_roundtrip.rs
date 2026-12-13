//! Serde round-trip and tolerance tests for every frozen wire union.
//!
//! Each case starts from the JSON shape the TypeScript side actually emits,
//! parses it into the Rust type, and requires that re-serializing parses back to
//! the same value. Optional-vs-null behavior is asserted where the TS type
//! distinguishes the two.

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use waw_contracts::*;

fn parse<T: DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone())
        .unwrap_or_else(|error| panic!("failed to parse {value}: {error}"))
}

fn roundtrip<T>(value: Value) -> Value
where
    T: Serialize + DeserializeOwned + PartialEq + std::fmt::Debug,
{
    let parsed: T = serde_json::from_value(value.clone())
        .unwrap_or_else(|error| panic!("failed to parse {value}: {error}"));
    let encoded = serde_json::to_value(&parsed).expect("serialize");
    let reparsed: T =
        serde_json::from_value(encoded.clone()).unwrap_or_else(|error| panic!("reparse: {error}"));
    assert_eq!(parsed, reparsed, "value did not survive a second parse");
    encoded
}

#[test]
fn stream_events_roundtrip_in_ts_order() {
    let cases = [
        json!({"type": "token", "text": "hi", "requestId": "r1"}),
        json!({"type": "thinking", "text": "hmm", "requestId": "r1"}),
        json!({"type": "tool_call", "tool": "fs::read", "args": {"path": "a"}, "callId": "c1", "requestId": "r1"}),
        json!({
            "type": "tool_result",
            "callId": "c1",
            "result": {
                "content": [{"type": "text", "text": "ok"}, {"type": "json", "json": {"n": 1}}],
                "isError": false,
                "hooks": [{"pluginId": "p", "name": "lint", "status": "pass", "inject": true, "summary": "fine", "detail": "d"}]
            },
            "requestId": "r1"
        }),
        json!({
            "type": "human_in_the_loop",
            "prompt": "pick one",
            "callId": "c2",
            "requestId": "r1",
            "sessionId": "s1",
            "kind": "present",
            "options": [{"value": "v", "label": "L", "description": "D"}],
            "present": {
                "mode": "pick_one",
                "allowSkip": false,
                "items": [{
                    "id": "i1",
                    "kind": "image",
                    "title": "T",
                    "previewUrl": "/api/files/a.png",
                    "provenance": {"origin": "workspace", "relPath": "a.png", "size": 3}
                }],
                "layout": "nine",
                "css": "body{}",
                "html": "<div></div>"
            },
            "shell": {"command": "rm -rf x", "matchedRule": "rm*"},
            "workspace": {
                "mode": "move_session",
                "from": "/a",
                "to": "/b",
                "reason": "because",
                "workspaceId": "w1",
                "workspaceName": "W",
                "targetWorkspaceId": "w2",
                "targetWorkspaceName": "W2"
            },
            "plan": {"action": "update_todo", "planId": "p1", "title": "plan", "timeoutMs": 30000}
        }),
        json!({"type": "hitl_resolved", "callId": "c2", "sessionId": "s1", "requestId": "r1"}),
        json!({"type": "done", "requestId": "r1", "reason": "end_turn"}),
        json!({"type": "error", "message": "unauthorized", "requestId": ""}),
        json!({"type": "interrupted", "requestId": "r1", "sessionId": "s1", "reason": "user_interrupt"}),
        json!({"type": "notice", "sessionId": "s1", "message": "paused"}),
        json!({"type": "retract", "requestId": "r1", "sessionId": "s1", "dropTextChars": 12, "dropThinkingChars": 3}),
        json!({
            "type": "history_page",
            "sessionId": "s1",
            "messages": [{"id": "m1", "role": "user", "text": "hi", "createdAt": "2026-01-01T00:00:00.000Z"}],
            "hasMoreOlder": true,
            "beforeMessageId": "m9"
        }),
        json!({"type": "goal_updated", "sessionId": "s1", "goal": null}),
        json!({"type": "plan_updated", "sessionId": "s1", "plan": null}),
        json!({"type": "goal_iteration", "requestId": "r1", "iteration": 3}),
        json!({"type": "run_started", "requestId": "r1", "startedAt": "2026-01-01T00:00:00.000Z", "sessionId": "s1", "limitTokens": 100, "thresholdTokens": 85}),
        json!({
            "type": "context_stats",
            "requestId": "r1",
            "sessionId": "s1",
            "usedTokens": 50,
            "limitTokens": 100,
            "thresholdTokens": 85,
            "compressed": false,
            "compressing": true,
            "blocking": true,
            "reason": "hard-limit"
        }),
        json!({"type": "run_timing", "requestId": "r1", "elapsedMs": 1234, "endedAt": "2026-01-01T00:00:01.000Z"}),
        json!({"type": "run_ended", "sessionId": "s1", "requestId": "r1", "outcome": "done"}),
        json!({"type": "queued", "sessionId": "s1", "seq": 2, "text": "next"}),
        json!({"type": "plugins_updated", "ts": 1_767_225_600_000_i64, "reason": "install"}),
        json!({"type": "session_updated", "sessionId": "s1", "title": "New title"}),
        json!({"type": "workflow_run_updated", "sessionId": "s1", "runId": "run1", "status": "cancelled"}),
    ];

    for case in cases {
        assert_eq!(roundtrip::<AgentStreamEvent>(case.clone()), case);
    }
}

#[test]
fn memory_sync_keeps_checkpoint_null_and_optional_nulls_absent() {
    let value = json!({
        "type": "memory_sync",
        "sessionId": "s1",
        "messages": [{
            "id": "m1",
            "role": "assistant",
            "text": "hi",
            "createdAt": "2026-01-01T00:00:00.000Z",
            "attachments": [{"id": "a1", "filename": "f.png", "contentType": "image/png", "size": 5, "url": "/u", "thumbUrl": "/t"}],
            "blocks": [
                {"kind": "text", "text": "hi"},
                {"kind": "tool", "run": {"callId": "c1", "tool": "fs::read", "args": {}, "status": "success", "startedAt": 1, "finishedAt": 2, "truncated": true}},
                {"kind": "thinking", "id": "th1", "text": "hmm", "status": "done", "startedAt": 1}
            ]
        }],
        "checkpoint": null,
        "sessionMeta": {
            "activeModelId": "m1",
            "reasoningEffort": "high",
            "supportedReasoningEfforts": ["off", "high"],
            "remoteStatus": "online",
            "usedTokens": 10,
            "compressed": false
        },
        "goal": null,
        "plan": null,
        "hasMoreOlder": true,
        "totalCount": 10,
        "activeRun": null
    });

    let event: AgentStreamEvent = parse(&value);
    match &event {
        AgentStreamEvent::MemorySync {
            checkpoint,
            goal,
            plan,
            active_run,
            messages,
            ..
        } => {
            assert!(checkpoint.is_none());
            assert!(goal.is_none());
            assert!(plan.is_none());
            assert!(active_run.is_none());
            assert_eq!(messages.len(), 1);
            assert_eq!(messages[0].blocks.as_ref().unwrap().len(), 3);
        }
        other => panic!("expected memory_sync, got {other:?}"),
    }

    let encoded = serde_json::to_value(&event).unwrap();
    // Required-nullable checkpoint survives as null.
    assert_eq!(encoded.get("checkpoint"), Some(&Value::Null));
    // Optional-nullable fields canonicalize to absent.
    assert!(encoded.get("goal").is_none());
    assert!(encoded.get("plan").is_none());
    assert!(encoded.get("activeRun").is_none());

    // And the canonical form parses back to the same event.
    let reparsed: AgentStreamEvent = serde_json::from_value(encoded).unwrap();
    assert_eq!(event, reparsed);
}

#[test]
fn tool_call_session_binding_uses_the_frozen_sentinels() {
    let value = json!({"type": "tool_call", "tool": "session", "args": null, "callId": "session", "requestId": ""});
    let event: AgentStreamEvent = parse(&value);
    match event {
        AgentStreamEvent::ToolCall {
            tool,
            args,
            call_id,
            request_id,
        } => {
            assert_eq!(tool, SESSION_BINDING_TOOL);
            assert_eq!(call_id, SESSION_BINDING_CALL_ID);
            assert_eq!(args, Value::Null);
            assert_eq!(request_id, "");
        }
        other => panic!("expected tool_call, got {other:?}"),
    }
}

#[test]
fn control_messages_roundtrip_including_empty_request_id() {
    let cases = [
        json!({
            "type": "run",
            "agentId": "default",
            "input": "hello",
            "displayText": "hello",
            "sessionId": "s1",
            "modelId": "m1",
            "reasoningEffort": "medium",
            "attachmentIds": ["a1"],
            "attachments": [{"id": "a1", "filename": "f.png", "contentType": "image/png", "size": 5}],
            "goalObjective": "ship it"
        }),
        json!({"type": "run", "agentId": "default", "input": "hi", "sessionId": "s1"}),
        json!({"type": "queue", "sessionId": "s1", "input": "while busy", "attachmentIds": ["a1"]}),
        json!({"type": "interrupt", "requestId": "", "sessionId": "s1"}),
        json!({"type": "hitl_response", "callId": "session", "response": "approve"}),
        json!({"type": "sync", "sessionId": "s1", "limit": 40}),
        json!({"type": "history_load", "sessionId": "s1", "beforeMessageId": "m9", "limit": 20}),
        json!({"type": "resume", "sessionId": "s1", "requestId": "r1", "modelId": "m1", "reasoningEffort": "max"}),
        json!({"type": "goal_control", "sessionId": "s1", "action": "confirm", "objective": "o"}),
        json!({
            "type": "plan_control",
            "sessionId": "s1",
            "action": "update_todo",
            "objective": "o",
            "kind": "feature",
            "weight": "deep",
            "title": "t",
            "todoId": "todo1",
            "todoTitle": "rename",
            "todoStatus": "in_progress"
        }),
        json!({"type": "regenerate", "agentId": "default", "sessionId": "s1", "modelId": "m1", "reasoningEffort": "low"}),
    ];

    for case in cases {
        assert_eq!(roundtrip::<AgentControlMessage>(case.clone()), case);
    }
}

#[test]
fn unknown_control_type_does_not_fail_the_frame() {
    let value = json!({"type": "future_command", "sessionId": "s1", "payload": {"anything": true}});
    let parsed: AgentControlMessage = parse(&value);
    assert_eq!(parsed, AgentControlMessage::Unknown);

    // Unknown extra fields on a known type are ignored rather than rejected.
    let forward_compatible = json!({
        "type": "sync",
        "sessionId": "s1",
        "limit": 5,
        "addedLater": "ignored"
    });
    let parsed: AgentControlMessage = parse(&forward_compatible);
    match parsed {
        AgentControlMessage::Sync { session_id, limit } => {
            assert_eq!(session_id, "s1");
            assert_eq!(limit, Some(5));
        }
        other => panic!("expected sync, got {other:?}"),
    }
}

#[test]
fn tui_host_frames_roundtrip_and_tolerate_unknown_types() {
    let inbound = [
        json!({"type": "run", "prompt": "hi"}),
        json!({"type": "queue", "text": "next"}),
        json!({"type": "respond", "id": "h1", "answer": "yes"}),
        json!({"type": "cancel"}),
        json!({"type": "new_session"}),
        json!({"type": "compact"}),
        json!({"type": "set_reasoning", "effort": "high"}),
        json!({"type": "set_module", "id": "shell", "enabled": false}),
        json!({"type": "ping"}),
    ];
    for case in inbound {
        assert_eq!(roundtrip::<HostInbound>(case.clone()), case);
    }
    assert_eq!(
        parse::<HostInbound>(&json!({"type": "future"})),
        HostInbound::Unknown
    );

    let outbound = [
        json!({"type": "ready"}),
        json!({"type": "pong"}),
        json!({"type": "event", "event": {"type": "token", "text": "x"}}),
        json!({"type": "ok", "op": "run"}),
        json!({"type": "ok", "op": "compact", "result": {"beforeTokens": 10}}),
        json!({"type": "error", "message": "unknown type", "op": "future"}),
        json!({"type": "error", "message": "invalid json"}),
    ];
    for case in outbound {
        assert_eq!(roundtrip::<HostOutbound>(case.clone()), case);
    }
}

#[test]
fn llm_messages_roundtrip() {
    let cases = [
        json!({"role": "user", "content": "hello"}),
        json!({
            "role": "user",
            "content": [
                {"type": "text", "text": "look"},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,AA", "detail": "high"}}
            ]
        }),
        json!({"role": "assistant", "content": "answer"}),
        json!({
            "role": "assistant",
            "tool_calls": [{"id": "c1", "type": "function", "function": {"name": "fs::read", "arguments": "{\"path\":\"a\"}"}}]
        }),
        json!({"role": "tool", "tool_call_id": "c1", "content": "done"}),
    ];
    for case in cases {
        assert_eq!(roundtrip::<LlmMessage>(case.clone()), case);
    }
}

#[test]
fn reasoning_effort_accepts_ts_aliases_and_falls_back() {
    assert_eq!(
        LlmReasoningEffort::parse(Some("ultra"), LlmReasoningEffort::Off),
        LlmReasoningEffort::Max
    );
    assert_eq!(
        LlmReasoningEffort::parse(Some("xhigh"), LlmReasoningEffort::Off),
        LlmReasoningEffort::XHigh
    );
    assert_eq!(
        LlmReasoningEffort::parse(Some("nonsense"), LlmReasoningEffort::Medium),
        LlmReasoningEffort::Medium
    );
    assert_eq!(
        LlmReasoningEffort::parse(None, LlmReasoningEffort::Off),
        LlmReasoningEffort::Off
    );
    assert_eq!(
        serde_json::to_value(LlmReasoningEffort::XHigh).unwrap(),
        json!("xhigh")
    );
}

#[test]
fn llm_hub_snapshot_keeps_null_active_model() {
    let value = json!({"providers": [], "models": [], "activeModelId": null});
    assert_eq!(roundtrip::<LlmHubSnapshot>(value.clone()), value);

    let provider = json!({
        "id": "p1",
        "name": "Local",
        "presetId": "preset",
        "baseUrl": "http://127.0.0.1:8080/v1",
        "wireFormat": "openai_chat",
        "authStrategy": "bearer",
        "temperature": 0.7,
        "hasApiKey": false,
        "createdAt": "2026-01-01T00:00:00.000Z",
        "updatedAt": "2026-01-01T00:00:00.000Z"
    });
    assert_eq!(roundtrip::<LlmProviderEntry>(provider.clone()), provider);

    let model = json!({
        "id": "m1",
        "providerId": "p1",
        "modelId": "qwen",
        "label": "Qwen",
        "active": true,
        "enabled": true,
        "capabilities": {"chat": true, "vision": false, "imageGeneration": false},
        "contextTokens": 128000,
        "compressThresholdTokens": 108800,
        "maxOutputTokens": 8192,
        "reasoningEnabled": true,
        "reasoningDialect": "auto",
        "supportedReasoningEfforts": ["off", "low", "high"],
        "defaultReasoningEffort": "off",
        "reasoningEffortMap": {"high": "high"},
        "createdAt": "2026-01-01T00:00:00.000Z",
        "updatedAt": "2026-01-01T00:00:00.000Z"
    });
    assert_eq!(roundtrip::<LlmModelEntry>(model.clone()), model);
}

#[test]
fn auth_result_roundtrips() {
    let value = json!({
        "userId": "u1",
        "email": "user@example.com",
        "accessToken": "access",
        "refreshToken": "refresh"
    });
    assert_eq!(roundtrip::<AuthResult>(value.clone()), value);
}

#[test]
fn tool_definition_roundtrips_and_enforces_object_schema() {
    let value = json!({
        "name": "shell::exec",
        "description": "run a command",
        "inputSchema": {
            "type": "object",
            "properties": {"command": {"type": "string"}},
            "required": ["command"]
        },
        "source": "builtin",
        "pluginId": "p1",
        "pluginName": "P",
        "category": "shell",
        "usage": "use sparingly",
        "scope": "workspace",
        "remoteHandler": true
    });
    assert_eq!(roundtrip::<ToolDefinition>(value.clone()), value);

    // `type: 'object'` is the frozen TS literal, not arbitrary text.
    let wrong_type = json!({"name": "x", "inputSchema": {"type": "string"}});
    assert!(serde_json::from_value::<ToolDefinition>(wrong_type).is_err());

    let entry = json!({
        "name": "shell::exec",
        "displayName": "exec",
        "category": "shell",
        "description": "run a command",
        "source": "builtin"
    });
    assert_eq!(roundtrip::<ToolCatalogEntry>(entry.clone()), entry);
}

#[test]
fn session_plan_goal_and_runtime_meta_roundtrip() {
    let plan = json!({
        "id": "plan1",
        "sessionId": "s1",
        "kind": "feature",
        "weight": "deep",
        "title": "Migration",
        "objective": "port",
        "status": "active",
        "todos": [
            {"id": "t1", "order": 1, "title": "locate", "mustComplete": true, "status": "completed", "scaffoldStep": "blast-radius", "detailAnchor": "locate", "stage": "locate"},
            {"id": "t2", "order": 2, "title": "group", "mustComplete": false, "status": "pending", "scaffoldStep": "implement", "detailAnchor": "group", "parentId": "t1", "kind": "group"},
            {"id": "t3", "order": 3, "title": "verify", "mustComplete": true, "status": "in_progress", "scaffoldStep": "test-verify", "detailAnchor": "verify", "stage": "verify", "kind": "task"}
        ],
        "planDir": ".waw/plans/plan1",
        "createdAt": "2026-01-01T00:00:00.000Z",
        "updatedAt": "2026-01-01T00:00:00.000Z"
    });
    assert_eq!(roundtrip::<SessionPlan>(plan.clone()), plan);

    let goal = json!({
        "objective": "finish",
        "status": "paused",
        "startedAt": "2026-01-01T00:00:00.000Z",
        "updatedAt": "2026-01-01T00:00:10.000Z",
        "tokensUsed": 1234,
        "timeUsedSeconds": 10.5,
        "tokenBudget": 100000,
        "iterationCount": 2,
        "clarifiedObjective": "finish the port",
        "pauseReason": "user",
        "pursuitPhase": "audit"
    });
    assert_eq!(roundtrip::<SessionGoal>(goal.clone()), goal);

    let session = json!({
        "id": "s1",
        "userId": "u1",
        "title": "Chat",
        "createdAt": "2026-01-01T00:00:00.000Z",
        "updatedAt": "2026-01-01T00:00:00.000Z",
        "archived": false,
        "activeModelId": "m1",
        "reasoningEffort": "high",
        "gitBranch": "main",
        "gitRemote": "origin",
        "boundWorkflowTemplateId": "wf1",
        "remoteTargetId": "rt1",
        "workspaceId": "w1"
    });
    assert_eq!(roundtrip::<Session>(session.clone()), session);

    let meta = json!({
        "activeModelId": "m1",
        "reasoningEffort": "high",
        "defaultReasoningEffort": "medium",
        "supportedReasoningEfforts": ["off", "medium", "high"],
        "gitBranch": "main",
        "gitRemote": "origin",
        "remoteTargetId": "rt1",
        "remoteLabel": "build box",
        "remoteWorkspaceRoot": "/srv/waw",
        "remoteStatus": "online",
        "workspaceId": "w1",
        "workspaceName": "waw",
        "primaryRoot": "/home/u/waw",
        "writableRoots": ["/home/u/waw"],
        "usedTokens": 100,
        "limitTokens": 1000,
        "thresholdTokens": 850,
        "compressed": false,
        "compressing": false
    });
    assert_eq!(roundtrip::<SessionRuntimeMeta>(meta.clone()), meta);

    let message = json!({
        "id": "m1",
        "role": "system",
        "text": "notice",
        "createdAt": "2026-01-01T00:00:00.000Z",
        "attachments": [{"id": "a1", "filename": "f.txt", "contentType": "text/plain", "size": 1, "url": "/u"}],
        "blocks": [{"kind": "thinking", "id": "th1", "text": "hm", "status": "streaming", "startedAt": 1}]
    });
    assert_eq!(roundtrip::<SessionMessage>(message.clone()), message);
}
