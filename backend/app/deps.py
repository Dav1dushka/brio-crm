"""Who is calling, what they may do, and a transaction scoped to their organisation."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from uuid import UUID

import asyncpg
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from . import db
from .security import decode_access_token

ROLE_RANK = {"rep": 1, "manager": 2, "admin": 3, "owner": 4}

bearer = HTTPBearer(auto_error=False)


@dataclass
class Ctx:
    """The caller and a way to open a transaction in their organisation."""

    user_id: UUID
    org_id: UUID
    role: str
    name: str
    pool: asyncpg.Pool

    @asynccontextmanager
    async def tx(self) -> AsyncIterator[asyncpg.Connection]:
        async with db.tenant(self.pool, self.org_id) as conn:
            yield conn

    def at_least(self, role: str) -> bool:
        return ROLE_RANK[self.role] >= ROLE_RANK[role]

    def require(self, role: str) -> None:
        if not self.at_least(role):
            raise HTTPException(403, f"needs the {role} role or higher")

    async def audit(self, conn: asyncpg.Connection, entity: str, entity_id: UUID, action: str, changes: dict | None = None) -> None:
        await db.audit(conn, self.org_id, self.user_id, entity, entity_id, action, changes)

    async def notify(self, conn: asyncpg.Connection, event_type: str, **data) -> None:
        await db.notify(conn, self.org_id, {"type": event_type, "by": self.name, "by_id": str(self.user_id), **data})


REF_TABLES = {"company_id": "companies", "contact_id": "contacts", "deal_id": "deals", "owner_id": "users", "assignee_id": "users"}


async def check_refs(conn: asyncpg.Connection, **refs: UUID | None) -> None:
    """Make sure every referenced record belongs to the caller's organisation.

    Needed even with row-level security: PostgreSQL checks foreign keys without the policies,
    so a deal could otherwise point at another organisation's company."""
    for key, value in refs.items():
        if value is not None and not await conn.fetchval(f"SELECT 1 FROM {REF_TABLES[key]} WHERE id = $1", value):
            raise HTTPException(422, f"{key.removesuffix('_id')} not found")


def pool(request: Request) -> asyncpg.Pool:
    return request.app.state.pool


async def user_from_token(p: asyncpg.Pool, token: str | None) -> Ctx:
    claims = decode_access_token(token) if token else None
    if not claims:
        raise HTTPException(401, "sign in again", headers={"WWW-Authenticate": "Bearer"})
    # the token is short-lived, but a fired employee or a changed role should count at once
    async with db.system(p) as conn:
        user = await conn.fetchrow("SELECT id, org_id, role, name, active FROM users WHERE id = $1", UUID(claims["sub"]))
    if not user or not user["active"]:
        raise HTTPException(401, "this account is no longer active")
    return Ctx(user["id"], user["org_id"], user["role"], user["name"], p)


async def ctx(request: Request, creds: HTTPAuthorizationCredentials | None = Depends(bearer)) -> Ctx:
    return await user_from_token(pool(request), creds.credentials if creds else None)
