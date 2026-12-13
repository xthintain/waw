# Schema fixtures (Rust migration, Batch 1)

These files are the canonical DDL snapshots the Rust repositories are written
against. Batch 1 deliberately adds **no** `rust/migrations` and no live DDL:
the Prisma schemas remain the single source of truth and the Node services
remain the only schema writers while the migration is strangled.

| File       | Source datamodel                              | Tables                                              |
| ---------- | --------------------------------------------- | --------------------------------------------------- |
| `auth.sql` | `services/auth-service/prisma/schema.prisma`  | `"User"` (unqualified; effective schema is runtime) |
| `waw.sql`  | `services/agent-service/prisma/schema.prisma` | `"waw"` schema with the 14 `waw_*` tables           |

Generated with Prisma **5.22.0** (the version in both services' lockfiles).

## Generation commands

Run from the repository root. The `DATABASE_URL` only satisfies the datasource
block — `migrate diff` does not connect to it for `--from-empty` /
`--to-schema-datamodel`.

```bash
# Auth "User"
(cd services/auth-service && \
  DATABASE_URL='postgresql://prisma:prisma@127.0.0.1:5432/prisma?schema=auth' \
  ./node_modules/.bin/prisma migrate diff \
    --from-empty \
    --to-schema-datamodel prisma/schema.prisma \
    --script) > docx/fixtures/schema/auth.sql

# agent-service waw schema (14 tables)
(cd services/agent-service && \
  DATABASE_URL='postgresql://prisma:prisma@127.0.0.1:5432/prisma?schema=public' \
  ./node_modules/.bin/prisma migrate diff \
    --from-empty \
    --to-schema-datamodel prisma/schema.prisma \
    --script) > docx/fixtures/schema/waw.sql
```

The `?schema=` parameter does not change either output: `auth.sql` is
unqualified and byte-identical for `?schema=auth` and `?schema=public`, and
`waw.sql` fully qualifies everything with `"waw"`.

Current hashes:

```
225e6d323fd045f76f0803df705f76c52bd9b891aa0a53d1c45b5191a88a0ae7  auth.sql
688437ca811ad2d75f17e793adb340fce829fbf314f00379b054a641b03c4177  waw.sql
```

## Auth schema resolution (do not hardcode `auth.User`)

`User` is created in whichever schema `DATABASE_URL` selects. Production uses
`?schema=auth`, local dev-runtime uses `?schema=public`, and both are valid.
The Rust layer resolves the effective schema at runtime, in order:

1. explicit `?schema=` in `DATABASE_URL` (after verifying `to_regclass` finds
   `"<schema>"."User"`);
2. `current_schema()`;
3. the first existing entry of `current_schemas(true)`;
4. a unique non-system `pg_class` relation named `User`;
5. otherwise `DbError::AuthSchemaUnresolved` / `AuthSchemaMissing`.

All SQL is emitted as `"<resolved schema>"."User"`; nothing assumes `auth`.

## Using the fixtures in tests

`waw.sql` contains `CREATE SCHEMA IF NOT EXISTS "waw";` and fully qualified
`"waw"."..."` relations. Isolated tests should rewrite the schema name before
executing, e.g. replace `"waw".` with `"waw_t3_<unique>".` and drop/replace the
`CREATE SCHEMA` statement.

`auth.sql` is unqualified. Apply it either inside a transaction/connection
whose `search_path` is set to the test schema, or textually qualify the
relation: replace the exact token `"User"` with `"<test schema>"."User"`
(index and constraint names such as `"User_email_key"` are different tokens
and stay untouched).

## Drift gate

`check-drift.sh` runs two independent checks:

1. **Fixture freshness (no database required).** Regenerates both fixtures
   into a temporary directory with the commands above and diffs them against
   the checked-in files. A non-zero exit means the Prisma datamodel changed
   and the fixtures/tests must be regenerated in the same change.
2. **Live zero-drift (only when a database is provided).** When
   `WAW_RUST_TEST_DATABASE_URL` or `TEST_DATABASE_URL` is set, runs
   `prisma migrate diff` from the live datasource to the datamodel in each
   service:

   ```bash
   prisma migrate diff \
     --from-schema-datasource prisma/schema.prisma \
     --to-schema-datamodel prisma/schema.prisma \
     --exit-code
   ```

   Prisma exits `0` when the live schema matches the datamodel and `2` when it
   drifts; the script relays that code. For auth-service the URL's `?schema=`
   selects which schema is compared, so point it at the schema that actually
   holds `User` (`auth` or `public`). For agent-service the datasource's
   `schemas = ["waw"]` selects `waw` regardless of the URL parameter. Without
   an explicit URL the live check is skipped (Batch 1 has no DDL of its own).
   The script never prints the URL.

```bash
bash docx/fixtures/schema/check-drift.sh
```

## Notes for the Rust repositories

- `TIMESTAMP(3)` maps to `chrono::NaiveDateTime`; serialize explicitly as UTC
  ISO-8601 with a trailing `Z`, millisecond precision.
- `updatedAt` is `TIMESTAMP(3) NOT NULL` with **no database default** in every
  table; every write supplies it.
- `jsonb` canonicalizes object key order — compare JSON structurally, never by
  serialized bytes. `_prisma_migrations` is intentionally not part of these
  fixtures (no Rust migration tooling in Batch 1).
