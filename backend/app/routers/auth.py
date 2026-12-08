"""Sign up (creates an organisation), sign in, refresh with rotation, sign out, accept an invite."""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, Request

from .. import db
from ..config import settings
from ..deps import Ctx, ctx, pool
from ..ratelimit import limiter
from ..schemas import AcceptInviteIn, LoginIn, RefreshIn, RegisterIn
from ..security import DUMMY_HASH, create_access_token, hash_password, new_secret_token, token_hash, verify_password

router = APIRouter(prefix="/api/auth", tags=["auth"])

DEFAULT_STAGES = [  # name, probability %, kind
    ("Lead", 10, "open"),
    ("Qualified", 25, "open"),
    ("Proposal", 50, "open"),
    ("Negotiation", 75, "open"),
    ("Won", 100, "won"),
    ("Lost", 0, "lost"),
]


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


async def issue_tokens(conn: asyncpg.Connection, user: asyncpg.Record, family: UUID | None = None) -> dict:
    refresh, refresh_hash = new_secret_token()
    await conn.execute(
        "INSERT INTO refresh_tokens (user_id, family, token_hash, expires_at) VALUES ($1, $2, $3, $4)",
        user["id"],
        family or uuid4(),
        refresh_hash,
        datetime.now(UTC) + timedelta(days=settings.refresh_ttl_days),
    )
    return {
        "access_token": create_access_token(user["id"], user["org_id"], user["role"]),
        "refresh_token": refresh,
        "token_type": "bearer",
        "expires_in": settings.access_ttl_seconds,
        "user": {"id": user["id"], "name": user["name"], "email": user["email"], "role": user["role"], "org_id": user["org_id"]},
    }


@router.post("/register", status_code=201, summary="Create an organisation and its owner")
async def register(body: RegisterIn, request: Request, p: asyncpg.Pool = Depends(pool)):
    limiter.hit(f"register:{client_ip(request)}", limit=10, window=3600)
    org_id = uuid4()
    try:
        async with db.tenant(p, org_id) as conn:
            await conn.execute("INSERT INTO orgs (id, name) VALUES ($1, $2)", org_id, body.org_name)
            await conn.executemany(
                "INSERT INTO stages (org_id, name, position, probability, kind) VALUES ($1, $2, $3, $4, $5)",
                [(org_id, name, i, prob, kind) for i, (name, prob, kind) in enumerate(DEFAULT_STAGES)],
            )
            user = await conn.fetchrow(
                "INSERT INTO users (org_id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, 'owner') RETURNING *",
                org_id,
                body.email,
                body.name,
                hash_password(body.password),
            )
            await db.audit(conn, org_id, user["id"], "org", org_id, "created", {"name": body.org_name})
        async with db.system(p) as conn:
            return await issue_tokens(conn, user)
    except asyncpg.UniqueViolationError:
        raise HTTPException(409, "an account with this email already exists") from None


@router.post("/login", summary="Sign in with email and password")
async def login(body: LoginIn, request: Request, p: asyncpg.Pool = Depends(pool)):
    limiter.hit(f"login:{client_ip(request)}:{body.email.lower()}", limit=5, window=60)
    async with db.system(p) as conn:
        user = await conn.fetchrow("SELECT * FROM users WHERE email = $1", body.email)
        ok = verify_password(body.password, user["password_hash"] if user else DUMMY_HASH)
        if not user or not ok or not user["active"]:
            raise HTTPException(401, "wrong email or password")
        return await issue_tokens(conn, user)


@router.post("/refresh", summary="Swap a refresh token for a new pair (the old one stops working)")
async def refresh(body: RefreshIn, p: asyncpg.Pool = Depends(pool)):
    async with db.system(p) as conn:
        row = await conn.fetchrow(
            "SELECT t.*, u.active FROM refresh_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = $1 FOR UPDATE OF t",
            token_hash(body.refresh_token),
        )
        if not row or row["expires_at"] < datetime.now(UTC) or not row["active"]:
            raise HTTPException(401, "sign in again")
        reused = row["revoked_at"] is not None
        if reused:
            # a token that was already swapped is being used again: it was stolen, or the client is confused.
            # Revoke the whole family so whoever holds the newest token has to sign in again too.
            # (No raise inside the transaction: that would roll the revocation back.)
            await conn.execute("UPDATE refresh_tokens SET revoked_at = now() WHERE family = $1 AND revoked_at IS NULL", row["family"])
        else:
            await conn.execute("UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1", row["id"])
            user = await conn.fetchrow("SELECT * FROM users WHERE id = $1", row["user_id"])
            tokens = await issue_tokens(conn, user, family=row["family"])
    if reused:
        raise HTTPException(401, "sign in again")
    return tokens


@router.post("/logout", status_code=204, summary="Revoke this device's refresh tokens")
async def logout(body: RefreshIn, p: asyncpg.Pool = Depends(pool)):
    async with db.system(p) as conn:
        await conn.execute(
            "UPDATE refresh_tokens SET revoked_at = now() WHERE revoked_at IS NULL AND family = "
            "(SELECT family FROM refresh_tokens WHERE token_hash = $1)",
            token_hash(body.refresh_token),
        )


@router.post("/accept-invite", status_code=201, summary="Join an organisation with an invite link")
async def accept_invite(body: AcceptInviteIn, p: asyncpg.Pool = Depends(pool)):
    async with db.system(p) as conn:
        invite = await conn.fetchrow("SELECT * FROM invites WHERE token_hash = $1", token_hash(body.token))
    if not invite or invite["accepted_at"] or invite["expires_at"] < datetime.now(UTC):
        raise HTTPException(410, "this invite has expired or was already used")
    try:
        # one transaction: the invite is used up only if the account really gets created
        async with db.tenant(p, invite["org_id"]) as conn:
            taken = await conn.fetchval("UPDATE invites SET accepted_at = now() WHERE id = $1 AND accepted_at IS NULL RETURNING id", invite["id"])
            if not taken:
                raise HTTPException(410, "this invite has expired or was already used")
            user = await conn.fetchrow(
                "INSERT INTO users (org_id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, $5) RETURNING *",
                invite["org_id"],
                invite["email"],
                body.name,
                hash_password(body.password),
                invite["role"],
            )
            await db.audit(conn, invite["org_id"], user["id"], "user", user["id"], "joined", {"role": invite["role"]})
            await db.notify(conn, invite["org_id"], {"type": "member.joined", "by": body.name, "id": str(user["id"])})
    except asyncpg.UniqueViolationError:
        raise HTTPException(409, "an account with this email already exists") from None
    async with db.system(p) as conn:
        return await issue_tokens(conn, user)


@router.get("/me", summary="The signed-in user and their organisation")
async def me(c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        user = await conn.fetchrow("SELECT id, name, email, role, org_id FROM users WHERE id = $1", c.user_id)
        org = await conn.fetchrow("SELECT id, name, currency FROM orgs WHERE id = $1", c.org_id)
    return {"user": dict(user), "org": dict(org)}
