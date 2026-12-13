//! Real-PostgreSQL round-trip tests for every repository.
//!
//! These tests are `#[ignore]`d and additionally skip at runtime unless an
//! explicit test database is configured:
//!
//! ```bash
//! WAW_RUST_TEST_DATABASE_URL='postgresql://...' \
//!   cargo test -p waw-db --test db_roundtrip -- --ignored
//! ```
//!
//! `TEST_DATABASE_URL` is accepted as a fallback. The URL is never printed.
//! Each run creates uniquely named `waw_t3_*` / `auth_t3_*` schemas, applies
//! the checked-in DDL fixtures (rewritten to those schemas), and drops them
//! afterwards. The production schemas (`waw` / `auth` / `public`) are never
//! touched.

use std::env;
use std::error::Error;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use waw_contracts::{SessionGoal, SessionPlan};
use waw_db::datetime;
use waw_db::json::json_structurally_eq;
use waw_db::{
    AuthUserRepository, CreateRemoteTarget, CreateSessionInput, CreateUserInput, CreateWorkflowRun,
    CreateWorkflowTemplate, CreateWorkspaceProject, Db, DbOptions, E2bHistoryRepository,
    LlmHubRepository, LlmModelRecord, LlmProviderRecord, MemorySnapshot, PluginHubEntryRecord,
    PluginHubRepository, RecordE2bSandbox, RemoteTargetRecord, RemoteTargetsRepository,
    SessionMemoryService, SessionMemoryUpsert, SessionMetaPatch, SessionRepository,
    StartSessionRun, UpdateWorkflowTemplate, WorkflowRepository, WorkflowRunPatch,
    WorkspaceProjectPatch, WorkspaceProjectRepository, WorkspaceSettingsRepository,
};

const WAW_SQL: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../docx/fixtures/schema/waw.sql"
));

const AUTH_SQL: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../docx/fixtures/schema/auth.sql"
));

fn test_url() -> Option<String> {
    for key in ["WAW_RUST_TEST_DATABASE_URL", "TEST_DATABASE_URL"] {
        if let Ok(value) = env::var(key) {
            if !value.trim().is_empty() {
                return Some(value);
            }
        }
    }
    None
}

struct TestDb {
    db: Db,
    waw_schema: String,
    auth_schema: String,
}

impl TestDb {
    /// Connect, create both isolated schemas, apply the fixtures. Returns
    /// `None` (skip) when no explicit test URL is configured.
    async fn create() -> Result<Option<Self>, Box<dyn Error>> {
        let Some(url) = test_url() else {
            eprintln!("skipping: set WAW_RUST_TEST_DATABASE_URL or TEST_DATABASE_URL to run");
            return Ok(None);
        };

        let suffix = unique_suffix();
        let waw_schema = format!("waw_t3_{suffix}");
        let auth_schema = format!("auth_t3_{suffix}");
        waw_db::schema::validate_identifier(&waw_schema)?;
        waw_db::schema::validate_identifier(&auth_schema)?;

        let base = Db::connect_with(
            &url,
            DbOptions {
                max_connections: 5,
                acquire_timeout: Duration::from_secs(15),
            },
        )
        .await?;
        let db = Db::from_pool(base.pool().clone(), &waw_schema, Some(auth_schema.clone()))?;

        let waw_ddl = WAW_SQL
            .replace(
                "CREATE SCHEMA IF NOT EXISTS \"waw\";",
                &format!("CREATE SCHEMA \"{waw_schema}\";"),
            )
            .replace("\"waw\".", &format!("\"{waw_schema}\"."));
        // The auth fixture is unqualified; create the isolated schema and
        // qualify the relation so the fixture text itself stays
        // runtime-schema-neutral.
        let auth_ddl = format!(
            "CREATE SCHEMA \"{auth_schema}\";\n{}",
            AUTH_SQL.replace("\"User\"", &format!("\"{auth_schema}\".\"User\""))
        );

        sqlx::raw_sql(&waw_ddl).execute(db.pool()).await?;
        sqlx::raw_sql(&auth_ddl).execute(db.pool()).await?;

        Ok(Some(Self {
            db,
            waw_schema,
            auth_schema,
        }))
    }

    async fn cleanup(&self) {
        for schema in [&self.waw_schema, &self.auth_schema] {
            let sql = format!("DROP SCHEMA IF EXISTS \"{schema}\" CASCADE");
            let _ = sqlx::query(&sql).execute(self.db.pool()).await;
        }
    }
}

fn unique_suffix() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock after epoch")
        .as_nanos();
    format!(
        "{}_{}_{}",
        std::process::id(),
        nanos % 1_000_000_000_000,
        SEQ.fetch_add(1, Ordering::Relaxed)
    )
}

#[tokio::test]
#[ignore = "requires WAW_RUST_TEST_DATABASE_URL or TEST_DATABASE_URL"]
async fn schema_resolution_and_auth_user_roundtrip() -> Result<(), Box<dyn Error>> {
    let Some(test) = TestDb::create().await? else {
        return Ok(());
    };
    let result = run_auth_checks(&test).await;
    test.cleanup().await;
    result
}

async fn run_auth_checks(test: &TestDb) -> Result<(), Box<dyn Error>> {
    test.db.assert_waw_schema().await?;
    assert_eq!(test.db.resolve_auth_schema().await?, test.auth_schema);

    let users = AuthUserRepository::connect(test.db.clone()).await?;
    assert_eq!(users.auth_schema(), test.auth_schema);

    let created = users
        .create(CreateUserInput::local("alice@example.com", "bcrypt-hash"))
        .await?;
    assert_eq!(created.email, "alice@example.com");
    assert_eq!(created.provider.as_deref(), Some("local"));
    assert!(created.password_hash.is_some());
    assert!(created.refresh_token_hash.is_none());
    assert_eq!(created.created_at, created.updated_at);

    let found = users
        .find_by_email("alice@example.com")
        .await?
        .expect("user was inserted");
    assert_eq!(found.id, created.id);
    assert_eq!(users.find_by_id(&created.id).await?.as_ref(), Some(&found));

    let duplicate = users
        .create(CreateUserInput::local("alice@example.com", "other"))
        .await
        .unwrap_err();
    assert!(
        duplicate.is_unique_violation(),
        "expected SQLSTATE 23505, got {duplicate}"
    );

    assert!(
        users
            .update_refresh_token_hash(&created.id, Some("hash-2"))
            .await?
    );
    let rotated = users.find_by_id(&created.id).await?.expect("still there");
    assert_eq!(rotated.refresh_token_hash.as_deref(), Some("hash-2"));
    assert!(rotated.updated_at >= found.updated_at);

    assert!(users.update_refresh_token_hash(&created.id, None).await?);
    let cleared = users.find_by_id(&created.id).await?.expect("still there");
    assert!(cleared.refresh_token_hash.is_none());

    Ok(())
}

#[tokio::test]
#[ignore = "requires WAW_RUST_TEST_DATABASE_URL or TEST_DATABASE_URL"]
async fn waw_repositories_roundtrip() -> Result<(), Box<dyn Error>> {
    let Some(test) = TestDb::create().await? else {
        return Ok(());
    };
    let result = run_waw_checks(&test).await;
    test.cleanup().await;
    result
}

async fn run_waw_checks(test: &TestDb) -> Result<(), Box<dyn Error>> {
    let user_id = "user-1";
    let db = test.db.clone();
    let sessions = SessionRepository::new(db.clone());
    let session = sessions
        .create(CreateSessionInput {
            user_id: user_id.to_owned(),
            title: Some("hello".to_owned()),
            git_branch: Some("main".to_owned()),
            git_remote: None,
            workspace_id: None,
        })
        .await?;
    assert!(session.id.starts_with('s'));
    assert_eq!(session.id.len(), 11);
    assert_eq!(
        sessions.owner_user_id(&session.id).await?,
        Some(user_id.to_owned())
    );
    assert_eq!(sessions.list(user_id, false).await?.len(), 1);

    let patched = sessions
        .update_meta(
            user_id,
            &session.id,
            SessionMetaPatch {
                active_model_id: Some(Some("model-1".to_owned())),
                git_remote: Some(None),
                ..Default::default()
            },
        )
        .await?
        .expect("session exists");
    assert_eq!(patched.active_model_id.as_deref(), Some("model-1"));
    assert!(patched.git_remote.is_none());
    assert!(sessions.rename(user_id, &session.id, "renamed").await?);
    assert!(sessions.touch(user_id, &session.id).await?);

    let memory = SessionMemoryUpsert {
        session_id: session.id.clone(),
        user_id: user_id.to_owned(),
        llm_messages: json!([
            {"role": "user", "content": "hi"},
            {"role": "assistant", "content": "yo", "meta": {"tokens": 3}}
        ]),
        ui_messages: json!([]),
        checkpoint: Some(json!({"z": 1, "a": [2, 3]})),
    };
    let memory_row = sessions.memory().upsert(memory.clone()).await?;
    assert!(json_structurally_eq(
        &memory_row.llm_messages,
        &memory.llm_messages
    ));
    let fetched_memory = sessions
        .memory()
        .get(&session.id, user_id)
        .await?
        .expect("memory row");
    assert!(json_structurally_eq(
        &fetched_memory.checkpoint.expect("checkpoint"),
        &json!({"a": [2, 3], "z": 1})
    ));

    let run = sessions
        .runs()
        .start(StartSessionRun {
            session_id: session.id.clone(),
            user_id: user_id.to_owned(),
            request_id: "request-1".to_owned(),
            context_limit: Some(100_000),
        })
        .await?;
    assert!(!run.compressed);
    assert!(
        sessions
            .runs()
            .finish("request-1", 120, Some(42), true, "completed")
            .await?
    );
    let since = run.started_at - chrono::Duration::seconds(1);
    let outcomes = sessions.runs().recent_outcomes(user_id, since).await?;
    assert_eq!(outcomes.len(), 1);
    assert_eq!(outcomes[0].outcome, "completed");

    // Workspace settings singleton and projects.
    let settings = WorkspaceSettingsRepository::new(db.clone());
    assert!(settings.get_global().await?.is_none());
    let first_settings = settings
        .upsert_global(
            "/srv/ws",
            &json!({"mode": "allow"}),
            Some(&json!({"url": "http://proxy"})),
        )
        .await?;
    assert_eq!(first_settings.id, "global");
    let second_settings = settings
        .upsert_global("/srv/ws2", &json!({"mode": "deny"}), None)
        .await?;
    assert_eq!(second_settings.workspace_root, "/srv/ws2");
    assert!(second_settings.shell_proxy.is_none());

    let projects = WorkspaceProjectRepository::new(db.clone());
    let project = projects
        .create(CreateWorkspaceProject {
            user_id: user_id.to_owned(),
            name: "demo".to_owned(),
            primary_root: "/srv/demo".to_owned(),
            extra_roots: vec!["/srv/extra".to_owned()],
            remote_target_id: None,
        })
        .await?;
    assert!(project.id.starts_with("wp"));
    assert_eq!(project.id.len(), 14);
    assert_eq!(projects.list(user_id, false).await?[0].session_count, 0);

    let attached = sessions
        .create(CreateSessionInput {
            user_id: user_id.to_owned(),
            workspace_id: Some(project.id.clone()),
            ..Default::default()
        })
        .await?;
    assert_eq!(
        projects
            .get(user_id, &project.id)
            .await?
            .expect("project")
            .session_count,
        1
    );
    let updated_project = projects
        .update(
            user_id,
            &project.id,
            WorkspaceProjectPatch {
                name: Some("demo2".to_owned()),
                extra_roots: Some(vec!["/srv/other".to_owned()]),
                remote_target_id: Some(Some("rt-x".to_owned())),
                archived: Some(true),
                ..Default::default()
            },
        )
        .await?
        .expect("project");
    assert_eq!(updated_project.name, "demo2");
    assert_eq!(updated_project.extra_roots, json!(["/srv/other"]));
    assert!(updated_project.archived);
    assert!(projects.list(user_id, false).await?.is_empty());
    assert_eq!(projects.list(user_id, true).await?.len(), 1);
    assert!(projects.delete(user_id, &project.id).await?);
    assert!(sessions
        .get(user_id, &attached.id)
        .await?
        .expect("session survives project delete")
        .workspace_id
        .is_none());

    // LLM Hub.
    let llm = LlmHubRepository::new(db.clone());
    let created_at = datetime::now_utc();
    let provider = LlmProviderRecord {
        id: waw_db::new_uuid(),
        name: "Provider".to_owned(),
        preset_id: None,
        base_url: "http://llm".to_owned(),
        api_key: Some("key".to_owned()),
        wire_format: "openai_chat".to_owned(),
        auth_strategy: "bearer".to_owned(),
        temperature: 0.2,
        website_url: None,
        category: None,
        dsml_compat: false,
        created_at,
        updated_at: created_at,
    };
    let stored_provider = llm.upsert_provider(&provider).await?;
    assert_eq!(stored_provider.created_at, created_at);
    let mut renamed_provider = provider.clone();
    renamed_provider.name = "Provider 2".to_owned();
    renamed_provider.updated_at = datetime::now_utc();
    let updated_provider = llm.upsert_provider(&renamed_provider).await?;
    assert_eq!(updated_provider.name, "Provider 2");
    assert_eq!(updated_provider.created_at, created_at);

    let model = LlmModelRecord {
        id: waw_db::new_uuid(),
        provider_id: provider.id.clone(),
        model_id: "model-x".to_owned(),
        label: Some("Model X".to_owned()),
        enabled: true,
        capabilities: Some(json!({"vision": true})),
        context_tokens: 128_000,
        compress_threshold_tokens: 64_000,
        max_output_tokens: 8_192,
        reasoning_enabled: true,
        reasoning_dialect: "auto".to_owned(),
        supported_reasoning_efforts: vec!["low".to_owned(), "high".to_owned()],
        default_reasoning_effort: "medium".to_owned(),
        reasoning_effort_map: None,
        created_at,
        updated_at: created_at,
    };
    let stored_model = llm.upsert_model(&model).await?;
    assert_eq!(
        stored_model.supported_reasoning_efforts,
        vec!["low".to_owned(), "high".to_owned()]
    );
    llm.set_active_model(Some(&model.id)).await?;
    assert_eq!(llm.active_model_id().await?, Some(model.id.clone()));
    let snapshot = llm.load().await?;
    assert_eq!(snapshot.providers.len(), 1);
    assert_eq!(snapshot.models.len(), 1);
    assert!(llm.remove_provider(&provider.id).await?);
    assert!(llm.find_model(&model.id).await?.is_none());
    assert!(llm.active_model_id().await?.is_none());

    // Workflow runs and templates.
    let workflow = WorkflowRepository::new(db.clone());
    let workflow_run = workflow
        .create_run(CreateWorkflowRun {
            id: None,
            session_id: session.id.clone(),
            user_id: user_id.to_owned(),
            status: "running".to_owned(),
            sandbox_mode: "inline".to_owned(),
            prompt_json: json!({"nodes": [], "edges": []}),
            resources: Some(json!({"cpu": 1})),
        })
        .await?;
    assert_eq!(workflow_run.status, "running");
    assert!(
        workflow
            .update_run_status(
                &workflow_run.id,
                WorkflowRunPatch {
                    status: "completed".to_owned(),
                    ended_at: Some(datetime::now_utc()),
                    error: Some(None),
                    result_json: Some(json!({"ok": true})),
                },
            )
            .await?
    );
    let stored_run = workflow
        .get_run(user_id, &workflow_run.id)
        .await?
        .expect("workflow run");
    assert_eq!(stored_run.status, "completed");
    assert!(stored_run.ended_at.is_some());
    assert_eq!(
        workflow.get_run_prompt(user_id, &workflow_run.id).await?,
        Some(json!({"nodes": [], "edges": []}))
    );
    assert_eq!(
        workflow
            .list_runs(user_id, 10, Some(&session.id))
            .await?
            .len(),
        1
    );

    let template = workflow
        .create_template(CreateWorkflowTemplate {
            user_id: user_id.to_owned(),
            name: "template".to_owned(),
            description: None,
            prompt_json: json!({"nodes": [1]}),
            resources: None,
        })
        .await?;
    assert_eq!(template.description, "");
    let renamed_template = workflow
        .update_template(
            user_id,
            &template.id,
            UpdateWorkflowTemplate {
                name: Some("template 2".to_owned()),
                ..Default::default()
            },
        )
        .await?
        .expect("template");
    assert_eq!(renamed_template.name, "template 2");
    assert_eq!(workflow.list_templates(user_id).await?.len(), 1);
    assert!(workflow.delete_template(user_id, &template.id).await?);
    assert!(workflow.list_templates(user_id).await?.is_empty());

    // Remote targets.
    let targets = RemoteTargetsRepository::new(db.clone());
    assert_eq!(targets.count().await?, 0);
    let target = targets
        .create(CreateRemoteTarget {
            name: "local".to_owned(),
            host: Some("local".to_owned()),
            port: None,
            user: None,
            auth: json!({"kind": "local"}),
            remote_workspace_root: "/srv/remote".to_owned(),
        })
        .await?;
    assert!(target.id.starts_with("rt-"));
    assert_eq!(target.id.len(), 13);

    let record = RemoteTargetRecord {
        id: target.id.clone(),
        name: "renamed".to_owned(),
        host: None,
        port: Some(2222),
        user: Some("root".to_owned()),
        auth: json!({"kind": "privateKey", "privateKeyPath": "/key"}),
        remote_workspace_root: "/srv/remote2".to_owned(),
        created_at: target.created_at,
        updated_at: datetime::now_utc(),
    };
    let upserted = targets.upsert(&record).await?;
    assert_eq!(upserted.name, "renamed");
    assert_eq!(upserted.created_at, target.created_at);

    let extra = targets
        .create(CreateRemoteTarget {
            name: "extra".to_owned(),
            host: None,
            port: None,
            user: None,
            auth: json!({"kind": "sshConfig", "sshConfigHost": "h"}),
            remote_workspace_root: "/srv/extra".to_owned(),
        })
        .await?;
    targets.replace_all(std::slice::from_ref(&record)).await?;
    assert_eq!(targets.count().await?, 1);
    assert!(targets.get(&extra.id).await?.is_none());
    assert!(targets.delete(&record.id).await?);
    assert_eq!(targets.count().await?, 0);

    // Plugin Hub entries and slots.
    let plugin_hub = PluginHubRepository::new(db.clone());
    assert!(plugin_hub.slot_settings().await?.is_none());
    let slot = plugin_hub
        .save_slot_settings(&json!(["plugin-a"]), &json!({"plugin-a": 3}))
        .await?;
    assert_eq!(slot.id, "global");
    let slot = plugin_hub
        .save_slot_settings(&json!(["plugin-b"]), &json!({}))
        .await?;
    assert_eq!(slot.queue, json!(["plugin-b"]));
    assert_eq!(slot.usage, json!({}));

    let installed_at = datetime::now_utc();
    let entry = PluginHubEntryRecord {
        id: waw_db::new_uuid(),
        kind: "mcp".to_owned(),
        name: "plugin-a".to_owned(),
        description: None,
        config: json!({"command": "node"}),
        installed_at,
        updated_at: installed_at,
    };
    let stored_entry = plugin_hub.upsert_entry(&entry).await?;
    assert_eq!(stored_entry.installed_at, installed_at);
    let mut renamed_entry = entry.clone();
    renamed_entry.name = "plugin-b".to_owned();
    renamed_entry.updated_at = datetime::now_utc();
    let stored_entry = plugin_hub.upsert_entry(&renamed_entry).await?;
    assert_eq!(stored_entry.installed_at, installed_at);
    assert_eq!(stored_entry.name, "plugin-b");
    assert!(plugin_hub.find_entry_by_name("plugin-b").await?.is_some());
    assert_eq!(plugin_hub.count_entries().await?, 1);
    plugin_hub.replace_all_entries(&[]).await?;
    assert_eq!(plugin_hub.count_entries().await?, 0);

    // E2B history: sandbox-id match, URL-pair match, and update semantics.
    let e2b = E2bHistoryRepository::new(db.clone());
    let config = RecordE2bSandbox {
        api_url: Some("http://api".to_owned()),
        sandbox_url: Some("http://sandbox".to_owned()),
        api_key: Some("secret".to_owned()),
        domain: Some("domain".to_owned()),
        template: Some("template".to_owned()),
        debug: false,
        sandbox_id: Some("sandbox-1".to_owned()),
    };
    let first = e2b.record(&config).await?;
    assert!(first.name.is_none());

    let mut update = config.clone();
    update.api_key = Some("rotated".to_owned());
    update.debug = true;
    update.domain = None; // must leave the stored value untouched
    let second = e2b.record(&update).await?;
    assert_eq!(second.id, first.id);
    assert_eq!(second.api_key.as_deref(), Some("rotated"));
    assert!(second.debug);
    assert_eq!(second.domain.as_deref(), Some("domain"));
    assert_eq!(second.created_at, first.created_at);
    assert_eq!(
        e2b.get_by_sandbox_id("sandbox-1")
            .await?
            .expect("by sandbox id")
            .id,
        first.id
    );
    assert_eq!(
        e2b.get_by_id(&first.id).await?.expect("by primary key").id,
        first.id
    );
    assert_eq!(e2b.list(50).await?.len(), 1);

    let url_only = RecordE2bSandbox {
        api_url: Some("http://api".to_owned()),
        sandbox_url: Some("http://sandbox".to_owned()),
        ..Default::default()
    };
    assert_eq!(e2b.record(&url_only).await?.id, first.id);

    let distinct = RecordE2bSandbox {
        sandbox_id: Some("sandbox-2".to_owned()),
        ..Default::default()
    };
    let distinct_row = e2b.record(&distinct).await?;
    assert_ne!(distinct_row.id, first.id);
    assert_eq!(e2b.list(50).await?.len(), 2);
    assert_eq!(e2b.count().await?, 2);

    // Cleanup cascades and JSON helpers once more.
    assert!(sessions.delete(user_id, &session.id).await?);
    assert!(sessions.memory().get(&session.id, user_id).await?.is_none());
    assert!(sessions
        .runs()
        .recent_outcomes(user_id, since)
        .await?
        .is_empty());
    assert_eq!(
        waw_db::json::as_array_or_empty(Some(Value::Array(vec![json!(1)]))),
        json!([1])
    );

    Ok(())
}

#[tokio::test]
#[ignore = "requires WAW_RUST_TEST_DATABASE_URL or TEST_DATABASE_URL"]
async fn session_memory_snapshot_roundtrip() -> Result<(), Box<dyn Error>> {
    let Some(test) = TestDb::create().await? else {
        return Ok(());
    };
    let result = run_memory_checks(&test).await;
    test.cleanup().await;
    result
}

async fn run_memory_checks(test: &TestDb) -> Result<(), Box<dyn Error>> {
    let user_id = "memory-user";
    let sessions = SessionRepository::new(test.db.clone());
    let session = sessions
        .create(CreateSessionInput {
            user_id: user_id.to_owned(),
            title: Some("memory".to_owned()),
            git_branch: None,
            git_remote: None,
            workspace_id: None,
        })
        .await?;
    let memory = SessionMemoryService::new(test.db.clone());

    let goal: SessionGoal = serde_json::from_value(json!({
        "objective": "ship",
        "status": "active",
        "startedAt": "2026-12-13T00:00:00.000Z",
        "updatedAt": "2026-12-13T00:00:00.000Z",
        "tokensUsed": 3,
        "timeUsedSeconds": 0.25,
        "iterationCount": 1
    }))?;
    let plan: SessionPlan = serde_json::from_value(json!({
        "id": "p1",
        "sessionId": session.id,
        "kind": "project",
        "title": "memory",
        "objective": "port",
        "status": "active",
        "todos": [],
        "planDir": ".waw/plans/p1",
        "createdAt": "2026-12-13T00:00:00.000Z",
        "updatedAt": "2026-12-13T00:00:00.000Z"
    }))?;
    let checkpoint = json!({
        "requestId": "req-1",
        "sessionId": session.id,
        "userId": user_id,
        "status": "interrupted",
        "messages": [],
        "updatedAt": "2026-12-13T00:00:00.000Z"
    });
    let snapshot = MemorySnapshot {
        llm_messages: vec![],
        ui_messages: vec![],
        checkpoint: Some(checkpoint.clone()),
        goal: Some(goal),
        plan: Some(plan),
    };
    assert!(memory.write(&session.id, &snapshot, true).await?);

    let loaded = memory
        .read(&session.id, user_id)
        .await?
        .expect("memory row");
    assert_eq!(loaded.checkpoint.as_ref(), Some(&checkpoint));
    assert_eq!(loaded.goal.expect("goal").objective, "ship");
    assert_eq!(loaded.plan.expect("plan").id, "p1");

    assert!(memory.purge(&session.id, user_id).await?);
    assert!(memory.read(&session.id, user_id).await?.is_none());

    Ok(())
}
