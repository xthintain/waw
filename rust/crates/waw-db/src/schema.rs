//! Runtime schema resolution and identifier safety.
//!
//! `agent-service` always uses the fixed `waw` schema. The auth-service `User`
//! table is different: Prisma creates it in whatever PostgreSQL schema the
//! `DATABASE_URL` selects (`?schema=auth` in `.env.example`, `?schema=public`
//! in the local dev-runtime, and deployments may override it). The effective
//! schema is therefore resolved at runtime, never hardcoded:
//!
//! 1. an explicit `schema` query parameter in `DATABASE_URL`;
//! 2. otherwise `current_schema()` if it contains `"User"`;
//! 3. otherwise the schemas on `current_schemas(true)` (the search path);
//! 4. otherwise a unique non-system schema that owns a relation named `User`.
//!
//! Every lookup is checked with `to_regclass`, so a configured schema that
//! does not exist fails loudly instead of silently reading from `public`.

use sqlx::PgPool;

use crate::error::DbError;

/// PostgreSQL schema that owns the 14 `waw_*` tables (`@@schema("waw")`).
pub const WAW_SCHEMA: &str = "waw";

/// Auth relation name as Prisma created it (case-sensitive, quoted).
pub const AUTH_USER_TABLE: &str = "User";

/// The 14 tables declared in `services/agent-service/prisma/schema.prisma`.
pub const WAW_TABLES: [&str; 14] = [
    "waw_llm_providers",
    "waw_llm_models",
    "waw_llm_hub_settings",
    "waw_workspace_settings",
    "waw_workspace_projects",
    "waw_sessions",
    "waw_session_memory",
    "waw_session_runs",
    "waw_workflow_runs",
    "waw_workflow_templates",
    "waw_remote_targets",
    "waw_plugin_hub_entries",
    "waw_plugin_slot_settings",
    "waw_e2b_sandbox_history",
];

/// A Prisma connection URL split into the part sqlx understands and the
/// Prisma-only `schema` parameter.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrismaUrlParts {
    /// URL with the `schema` query parameter removed (other parameters are
    /// preserved verbatim and in order). This value may contain credentials;
    /// never log it.
    pub connection_url: String,
    /// Decoded value of the first `schema` query parameter, if any.
    pub schema: Option<String>,
}

/// Split `?schema=<name>` off a Prisma PostgreSQL URL.
///
/// sqlx ignores unknown query parameters and does not apply `schema` as a
/// search path, so the parameter is extracted here and stripped before the URL
/// is handed to `PgConnectOptions`.
pub fn split_prisma_url(database_url: &str) -> Result<PrismaUrlParts, DbError> {
    let (without_fragment, fragment) = match database_url.split_once('#') {
        Some((head, tail)) => (head, Some(tail)),
        None => (database_url, None),
    };
    let (base, query) = match without_fragment.split_once('?') {
        Some((head, tail)) => (head, Some(tail)),
        None => (without_fragment, None),
    };

    let mut schema = None;
    let mut kept = Vec::new();
    if let Some(query) = query {
        for pair in query.split('&') {
            if pair.is_empty() {
                continue;
            }
            let (raw_key, raw_value) = match pair.split_once('=') {
                Some((key, value)) => (key, value),
                None => (pair, ""),
            };
            let key = percent_decode(raw_key)?;
            if key == "schema" {
                let value = percent_decode(raw_value)?;
                // `URLSearchParams.get()` returns the first value.
                if schema.is_none() {
                    schema = Some(value);
                }
            } else {
                kept.push(pair.to_owned());
            }
        }
    }

    let mut connection_url = base.to_owned();
    if !kept.is_empty() {
        connection_url.push('?');
        connection_url.push_str(&kept.join("&"));
    }
    if let Some(fragment) = fragment {
        connection_url.push('#');
        connection_url.push_str(fragment);
    }
    Ok(PrismaUrlParts {
        connection_url,
        schema,
    })
}

/// Validate an identifier this crate may quote. Prisma schema names are plain
/// PostgreSQL identifiers; rejecting anything else keeps `format!`-built
/// `"schema"."table"` SQL safe.
pub fn validate_identifier(name: &str) -> Result<(), DbError> {
    let mut bytes = name.bytes();
    let valid_first = matches!(bytes.next(), Some(b) if b.is_ascii_alphabetic() || b == b'_');
    let valid_rest = bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_');
    if name.is_empty() || name.len() > 63 || !valid_first || !valid_rest {
        return Err(DbError::InvalidIdentifier(name.to_owned()));
    }
    Ok(())
}

/// Quote a validated `"schema"."table"` pair for fully-qualified SQL.
pub fn quote_relation(schema: &str, table: &str) -> Result<String, DbError> {
    validate_identifier(schema)?;
    validate_identifier(table)?;
    Ok(format!("\"{schema}\".\"{table}\""))
}

/// Resolve the effective auth `User` schema.
///
/// `requested` is the decoded `?schema=` value from `DATABASE_URL`. When it is
/// present it wins, but the relation must still exist. Otherwise resolution
/// follows `current_schema()` → search path → unique `pg_class` owner.
pub async fn resolve_auth_schema(
    pool: &PgPool,
    requested: Option<&str>,
) -> Result<String, DbError> {
    if let Some(schema) = requested {
        validate_identifier(schema)?;
        if relation_exists(pool, schema, AUTH_USER_TABLE).await? {
            return Ok(schema.to_owned());
        }
        return Err(DbError::AuthSchemaMissing {
            schema: schema.to_owned(),
        });
    }

    if let Some(current) = query_current_schema(pool).await? {
        if !is_system_schema(&current) && relation_exists(pool, &current, AUTH_USER_TABLE).await? {
            return Ok(current);
        }
    }

    for schema in search_path_schemas(pool).await? {
        if is_system_schema(&schema) {
            continue;
        }
        validate_identifier(&schema)?;
        if relation_exists(pool, &schema, AUTH_USER_TABLE).await? {
            return Ok(schema);
        }
    }

    let candidates = schemas_with_relation(pool, AUTH_USER_TABLE).await?;
    match candidates.len() {
        0 => Err(DbError::AuthSchemaUnresolved(
            "no relation \"User\" in the configured schema, current_schema(), the search path, \
             or any non-system schema"
                .to_owned(),
        )),
        1 => Ok(candidates.into_iter().next().expect("one candidate")),
        _ => Err(DbError::AuthSchemaUnresolved(format!(
            "multiple schemas contain a relation named \"User\": {}",
            candidates.join(", ")
        ))),
    }
}

/// `SELECT current_schema()`; `None` when PostgreSQL reports no valid schema.
pub async fn query_current_schema(pool: &PgPool) -> Result<Option<String>, DbError> {
    let schema: Option<String> = sqlx::query_scalar("SELECT current_schema()::text")
        .fetch_one(pool)
        .await?;
    Ok(schema.filter(|value| !value.is_empty()))
}

/// Whether `"schema"."relation"` exists, evaluated with `to_regclass`.
pub async fn relation_exists(pool: &PgPool, schema: &str, relation: &str) -> Result<bool, DbError> {
    let qualified = quote_relation(schema, relation)?;
    let found: Option<String> = sqlx::query_scalar("SELECT to_regclass($1)::text")
        .bind(qualified)
        .fetch_one(pool)
        .await?;
    Ok(found.is_some())
}

/// The 14 `waw_*` tables that are missing from `schema`.
pub async fn missing_waw_tables(pool: &PgPool, schema: &str) -> Result<Vec<&'static str>, DbError> {
    validate_identifier(schema)?;
    let mut missing = Vec::new();
    for table in WAW_TABLES {
        if !relation_exists(pool, schema, table).await? {
            missing.push(table);
        }
    }
    Ok(missing)
}

async fn search_path_schemas(pool: &PgPool) -> Result<Vec<String>, DbError> {
    let schemas: Vec<String> = sqlx::query_scalar("SELECT current_schemas(true)::text[]")
        .fetch_one(pool)
        .await?;
    Ok(schemas)
}

async fn schemas_with_relation(pool: &PgPool, relation: &str) -> Result<Vec<String>, DbError> {
    let schemas: Vec<String> = sqlx::query_scalar(
        r#"
        SELECT n.nspname::text
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relname = $1
          AND c.relkind IN ('r', 'p')
          AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND n.nspname NOT LIKE 'pg\_%' ESCAPE '\'
        ORDER BY n.nspname
        "#,
    )
    .bind(relation)
    .fetch_all(pool)
    .await?;
    Ok(schemas)
}

fn is_system_schema(schema: &str) -> bool {
    schema == "information_schema" || schema.starts_with("pg_")
}

fn percent_decode(raw: &str) -> Result<String, DbError> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'%' => {
                if index + 2 >= bytes.len() {
                    return Err(DbError::InvalidUrlEncoding);
                }
                let high = hex_value(bytes[index + 1]).ok_or(DbError::InvalidUrlEncoding)?;
                let low = hex_value(bytes[index + 2]).ok_or(DbError::InvalidUrlEncoding)?;
                out.push(high * 16 + low);
                index += 3;
            }
            b'+' => {
                out.push(b' ');
                index += 1;
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8(out).map_err(|_| DbError::InvalidUrlEncoding)
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_schema_parameter_and_preserves_other_parameters() {
        let parts =
            split_prisma_url("postgresql://u:p@localhost:5432/db?schema=auth&sslmode=disable")
                .expect("valid url");
        assert_eq!(parts.schema.as_deref(), Some("auth"));
        assert_eq!(
            parts.connection_url,
            "postgresql://u:p@localhost:5432/db?sslmode=disable"
        );
    }

    #[test]
    fn strips_middle_schema_parameter_without_reordering() {
        let parts =
            split_prisma_url("postgresql://u:p@localhost:5432/db?sslmode=disable&schema=auth&x=1")
                .expect("valid url");
        assert_eq!(parts.schema.as_deref(), Some("auth"));
        assert_eq!(
            parts.connection_url,
            "postgresql://u:p@localhost:5432/db?sslmode=disable&x=1"
        );
    }

    #[test]
    fn drops_question_mark_when_schema_was_the_only_parameter() {
        let parts =
            split_prisma_url("postgresql://u:p@localhost:5432/db?schema=auth").expect("valid url");
        assert_eq!(parts.connection_url, "postgresql://u:p@localhost:5432/db");
    }

    #[test]
    fn keeps_url_without_query_unchanged() {
        let url = "postgresql://u:p@localhost:5432/db";
        let parts = split_prisma_url(url).expect("valid url");
        assert_eq!(parts.schema, None);
        assert_eq!(parts.connection_url, url);
    }

    #[test]
    fn decodes_percent_encoded_schema_and_key() {
        let parts = split_prisma_url("postgresql://h/db?%73chema=%61uth").expect("valid url");
        assert_eq!(parts.schema.as_deref(), Some("auth"));
        assert_eq!(parts.connection_url, "postgresql://h/db");
    }

    #[test]
    fn first_schema_parameter_wins_and_all_are_removed() {
        let parts =
            split_prisma_url("postgresql://h/db?schema=auth&schema=public").expect("valid url");
        assert_eq!(parts.schema.as_deref(), Some("auth"));
        assert_eq!(parts.connection_url, "postgresql://h/db");
    }

    #[test]
    fn preserves_fragment() {
        let parts = split_prisma_url("postgresql://h/db?schema=auth#frag").expect("valid url");
        assert_eq!(parts.connection_url, "postgresql://h/db#frag");
    }

    #[test]
    fn rejects_broken_percent_encoding() {
        assert!(matches!(
            split_prisma_url("postgresql://h/db?schema=%zz"),
            Err(DbError::InvalidUrlEncoding)
        ));
        assert!(matches!(
            split_prisma_url("postgresql://h/db?schema=%4"),
            Err(DbError::InvalidUrlEncoding)
        ));
    }

    #[test]
    fn validates_plain_identifiers_only() {
        assert!(validate_identifier("auth").is_ok());
        assert!(validate_identifier("_conformance_1").is_ok());
        assert!(validate_identifier("WawMixed").is_ok());
        assert!(validate_identifier("").is_err());
        assert!(validate_identifier("1auth").is_err());
        assert!(validate_identifier("auth-x").is_err());
        assert!(validate_identifier("auth user").is_err());
        assert!(validate_identifier(&"a".repeat(64)).is_err());
    }

    #[test]
    fn quotes_relations() {
        assert_eq!(
            quote_relation("auth", "User").expect("valid"),
            "\"auth\".\"User\""
        );
        assert!(quote_relation("bad-name", "User").is_err());
    }

    #[test]
    fn lists_all_fourteen_waw_tables() {
        assert_eq!(WAW_TABLES.len(), 14);
        let mut sorted = WAW_TABLES;
        sorted.sort_unstable();
        let mut deduped = sorted.to_vec();
        deduped.dedup();
        assert_eq!(deduped.len(), 14);
    }
}
