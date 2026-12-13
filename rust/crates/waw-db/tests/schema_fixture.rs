//! Static checks over the canonical DDL fixtures in `docx/fixtures/schema/`.
//!
//! These tests run without a database and pin the Prisma shapes the Rust
//! repositories depend on: table/column case, `TIMESTAMP(3)`, explicit
//! `updatedAt`, JSON defaults, and the unqualified auth `"User"` relation.

const WAW_SQL: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../docx/fixtures/schema/waw.sql"
));

const AUTH_SQL: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../docx/fixtures/schema/auth.sql"
));

fn waw_table_blocks() -> Vec<&'static str> {
    WAW_SQL
        .split("CREATE TABLE ")
        .skip(1)
        .map(|block| {
            // Cut at the next statement so per-table assertions cannot see a
            // neighbouring table's columns.
            block.split("\n);").next().unwrap_or(block)
        })
        .collect()
}

#[test]
fn waw_fixture_declares_the_schema() {
    assert!(WAW_SQL.contains("CREATE SCHEMA IF NOT EXISTS \"waw\";"));
}

#[test]
fn waw_fixture_matches_the_known_table_list() {
    let expected = waw_db::schema::WAW_TABLES;
    assert_eq!(expected.len(), 14);
    for table in expected {
        let needle = format!("\"waw\".\"{table}\"");
        assert!(
            WAW_SQL.contains(&needle),
            "fixture is missing CREATE TABLE for {table}"
        );
    }
    assert_eq!(
        WAW_SQL.matches("CREATE TABLE \"waw\".").count(),
        expected.len(),
        "fixture declares a table outside WAW_TABLES"
    );
}

#[test]
fn every_waw_table_has_not_null_updated_at_without_default() {
    let blocks = waw_table_blocks();
    assert_eq!(blocks.len(), 14);
    let mut with_updated_at = 0;
    for block in blocks {
        let table = block.lines().next().expect("table block has a header line");
        // `waw_session_runs` and `waw_workflow_runs` are append-only metric /
        // run tables and deliberately have no `updatedAt` column.
        if !block.contains("\"updatedAt\"") {
            assert!(
                table.starts_with("\"waw\".\"waw_session_runs\"")
                    || table.starts_with("\"waw\".\"waw_workflow_runs\""),
                "{table} unexpectedly lacks updatedAt"
            );
            continue;
        }
        with_updated_at += 1;
        assert!(
            block.contains("\"updatedAt\" TIMESTAMP(3) NOT NULL,"),
            "{table} must declare updatedAt TIMESTAMP(3) NOT NULL"
        );
        assert!(
            !block.contains("\"updatedAt\" TIMESTAMP(3) NOT NULL DEFAULT"),
            "{table} must not give updatedAt a database default"
        );
    }
    assert_eq!(with_updated_at, 12);
}

#[test]
fn timestamps_are_millisecond_precision() {
    assert!(WAW_SQL.contains("TIMESTAMP(3)"));
    // Prisma emits TIMESTAMP(3) only; a bare TIMESTAMP or TIMESTAMP(6) would
    // break millisecond round-tripping.
    let timestamp_count = WAW_SQL.matches("TIMESTAMP(").count();
    let millis_count = WAW_SQL.matches("TIMESTAMP(3)").count();
    assert_eq!(timestamp_count, millis_count);
}

#[test]
fn json_columns_keep_prisma_defaults() {
    for needle in [
        "\"extraRoots\" JSONB NOT NULL DEFAULT '[]'",
        "\"llmMessages\" JSONB NOT NULL DEFAULT '[]'",
        "\"uiMessages\" JSONB NOT NULL DEFAULT '[]'",
        "\"queue\" JSONB NOT NULL DEFAULT '[]'",
        "\"usage\" JSONB NOT NULL DEFAULT '{}'",
        "\"shellPolicy\" JSONB NOT NULL,",
        "\"auth\" JSONB NOT NULL,",
        "\"config\" JSONB NOT NULL,",
    ] {
        assert!(WAW_SQL.contains(needle), "fixture is missing {needle}");
    }
}

#[test]
fn foreign_keys_keep_prisma_delete_actions() {
    assert!(WAW_SQL.contains(
        "FOREIGN KEY (\"providerId\") REFERENCES \"waw\".\"waw_llm_providers\"(\"id\") ON DELETE CASCADE"
    ));
    assert!(WAW_SQL.contains(
        "FOREIGN KEY (\"workspaceId\") REFERENCES \"waw\".\"waw_workspace_projects\"(\"id\") ON DELETE SET NULL"
    ));
    assert!(WAW_SQL.contains(
        "FOREIGN KEY (\"sessionId\") REFERENCES \"waw\".\"waw_sessions\"(\"id\") ON DELETE CASCADE"
    ));
}

#[test]
fn auth_fixture_is_unqualified_and_runtime_placed() {
    // The fixture must not pin a schema: production uses auth, local dev uses
    // public, and the Rust layer resolves the schema at runtime.
    assert!(AUTH_SQL.contains("CREATE TABLE \"User\" ("));
    assert!(!AUTH_SQL.contains("\"waw\""));
    assert!(!AUTH_SQL.contains("CREATE SCHEMA"));
    assert!(AUTH_SQL.contains("\"User_email_key\""));
    assert!(AUTH_SQL.contains("ON \"User\"(\"email\")"));
}

#[test]
fn auth_user_has_expected_columns_and_constraints() {
    for column in [
        "\"id\" TEXT NOT NULL",
        "\"email\" TEXT NOT NULL",
        "\"passwordHash\" TEXT,",
        "\"provider\" TEXT,",
        "\"providerId\" TEXT,",
        "\"refreshTokenHash\" TEXT,",
        "\"createdAt\" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP",
        "\"updatedAt\" TIMESTAMP(3) NOT NULL,",
    ] {
        assert!(
            AUTH_SQL.contains(column),
            "auth fixture is missing {column}"
        );
    }
    assert!(!AUTH_SQL.contains("\"updatedAt\" TIMESTAMP(3) NOT NULL DEFAULT"));
    assert!(AUTH_SQL.contains("CONSTRAINT \"User_pkey\" PRIMARY KEY (\"id\")"));
    assert!(AUTH_SQL.contains(
        "CREATE INDEX \"User_provider_providerId_idx\" ON \"User\"(\"provider\", \"providerId\")"
    ));
}
