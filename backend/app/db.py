"""PostgreSQL access: connection pool, migrations, and the per-request tenant transaction."""

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from uuid import UUID

import asyncpg

MIGRATIONS = Path(__file__).parent / "migrations"
MIGRATION_LOCK = 727274  # any constant; serialises migrations when several API instances start together


def _json(value) -> str:
    return json.dumps(value, default=str)  # uuids, dates and decimals in audit diffs


async def _init_connection(conn: asyncpg.Connection) -> None:
    for kind in ("json", "jsonb"):
        await conn.set_type_codec(kind, encoder=_json, decoder=json.loads, schema="pg_catalog")


async def create_pool(dsn: str) -> asyncpg.Pool:
    return await asyncpg.create_pool(dsn, min_size=1, max_size=10, init=_init_connection)


async def migrate(pool: asyncpg.Pool) -> list[str]:
    """Apply every migrations/*.sql not applied yet, each in its own transaction. Returns what ran."""
    applied: list[str] = []
    async with pool.acquire() as conn:
        await conn.execute("SELECT pg_advisory_lock($1)", MIGRATION_LOCK)
        try:
            await conn.execute(
                "CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
            )
            done = {r["version"] for r in await conn.fetch("SELECT version FROM schema_migrations")}
            for path in sorted(MIGRATIONS.glob("*.sql")):
                if path.stem in done:
                    continue
                async with conn.transaction():
                    await conn.execute(path.read_text())
                    await conn.execute("INSERT INTO schema_migrations (version) VALUES ($1)", path.stem)
                applied.append(path.stem)
        finally:
            await conn.execute("SELECT pg_advisory_unlock($1)", MIGRATION_LOCK)
    return applied


@asynccontextmanager
async def tenant(pool: asyncpg.Pool, org_id: UUID) -> AsyncIterator[asyncpg.Connection]:
    """A transaction in which PostgreSQL only lets this organisation's rows through (see 002_security.sql)."""
    async with pool.acquire() as conn, conn.transaction():
        await conn.execute("SET LOCAL ROLE brio_app")
        await conn.execute("SELECT set_config('app.org_id', $1, true)", str(org_id))
        yield conn


@asynccontextmanager
async def system(pool: asyncpg.Pool) -> AsyncIterator[asyncpg.Connection]:
    """A transaction outside any tenant, for the few things that must look across organisations:
    finding a user by email at login, and checking a token."""
    async with pool.acquire() as conn, conn.transaction():
        yield conn


async def notify(conn: asyncpg.Connection, org_id: UUID, event: dict) -> None:
    """Queue a live event. PostgreSQL delivers it only if the transaction commits,
    to every API instance listening, which forwards it to that organisation's browsers."""
    await conn.execute("SELECT pg_notify('brio_events', $1)", _json({"org_id": str(org_id), **event}))


async def audit(
    conn: asyncpg.Connection, org_id: UUID, user_id: UUID, entity: str, entity_id: UUID, action: str, changes: dict | None = None
) -> None:
    await conn.execute(
        "INSERT INTO audit_log (org_id, user_id, entity, entity_id, action, changes) VALUES ($1, $2, $3, $4, $5, $6)",
        org_id,
        user_id,
        entity,
        entity_id,
        action,
        changes or {},
    )


def diff(before: dict, after: dict) -> dict:
    """{field: [old, new]} for the fields that changed, ready for the audit log."""
    return {k: [before.get(k), after.get(k)] for k in after if before.get(k) != after.get(k)}
