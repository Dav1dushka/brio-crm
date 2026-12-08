"""The organisation, its members and invites, the pipeline stages."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from ..config import settings
from ..deps import ROLE_RANK, Ctx, ctx
from ..schemas import InviteIn, MemberPatch, OrgPatch
from ..security import new_secret_token

router = APIRouter(prefix="/api", tags=["team"])


@router.get("/org")
async def get_org(c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        return dict(await conn.fetchrow("SELECT id, name, currency, created_at FROM orgs WHERE id = $1", c.org_id))


@router.patch("/org")
async def update_org(body: OrgPatch, c: Ctx = Depends(ctx)):
    c.require("admin")
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if not changes:
        raise HTTPException(422, "nothing to change")
    async with c.tx() as conn:
        before = dict(await conn.fetchrow("SELECT name, currency FROM orgs WHERE id = $1", c.org_id))
        sets = ", ".join(f"{k} = ${i}" for i, k in enumerate(changes, start=2))
        row = await conn.fetchrow(f"UPDATE orgs SET {sets} WHERE id = $1 RETURNING id, name, currency, created_at", c.org_id, *changes.values())
        await c.audit(conn, "org", c.org_id, "updated", {k: [before[k], v] for k, v in changes.items() if before[k] != v})
        await c.notify(conn, "org.updated")
    return dict(row)


@router.get("/stages")
async def stages(c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        return [dict(r) for r in await conn.fetch("SELECT id, name, position, probability, kind FROM stages ORDER BY position")]


@router.get("/members")
async def members(c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        rows = await conn.fetch(
            """SELECT u.id, u.name, u.email, u.role, u.active, u.created_at,
                      (SELECT count(*) FROM deals d JOIN stages s ON s.id = d.stage_id WHERE d.owner_id = u.id AND s.kind = 'open') AS open_deals
               FROM users u ORDER BY u.active DESC, u.name"""
        )
    return [dict(r) for r in rows]


@router.patch("/members/{user_id}")
async def update_member(user_id: UUID, body: MemberPatch, c: Ctx = Depends(ctx)):
    c.require("admin")
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if not changes:
        raise HTTPException(422, "nothing to change")
    async with c.tx() as conn:
        target = await conn.fetchrow("SELECT id, role, active FROM users WHERE id = $1 FOR UPDATE", user_id)
        if not target:
            raise HTTPException(404, "member not found")
        # nobody manages someone above them, or makes someone more powerful than themselves
        if ROLE_RANK[target["role"]] > ROLE_RANK[c.role] or ROLE_RANK.get(changes.get("role", "rep"), 0) > ROLE_RANK[c.role]:
            raise HTTPException(403, "you can't change a member with more rights than you")
        losing_owner = target["role"] == "owner" and (changes.get("role", "owner") != "owner" or changes.get("active") is False)
        if losing_owner:
            owners = await conn.fetchval("SELECT count(*) FROM users WHERE role = 'owner' AND active")
            if owners <= 1:
                raise HTTPException(409, "the organisation needs at least one active owner")
        sets = ", ".join(f"{k} = ${i}" for i, k in enumerate(changes, start=2))
        row = await conn.fetchrow(f"UPDATE users SET {sets} WHERE id = $1 RETURNING id, name, email, role, active", user_id, *changes.values())
        if changes.get("active") is False:  # sign them out everywhere
            await conn.execute("SET LOCAL ROLE NONE")  # refresh tokens are outside the tenant tables
            await conn.execute("UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", user_id)
            await conn.execute("SET LOCAL ROLE brio_app")
        await c.audit(conn, "user", user_id, "updated", {k: [target[k], v] for k, v in changes.items() if target[k] != v})
        await c.notify(conn, "member.updated", id=str(user_id))
    return dict(row)


@router.get("/invites")
async def invites(c: Ctx = Depends(ctx)):
    c.require("admin")
    async with c.tx() as conn:
        rows = await conn.fetch(
            "SELECT id, email, role, expires_at, created_at FROM invites WHERE accepted_at IS NULL AND expires_at > now() ORDER BY created_at DESC"
        )
    return [dict(r) for r in rows]


@router.post("/invites", status_code=201, summary="Invite a colleague; returns a one-time link to send them")
async def invite(body: InviteIn, c: Ctx = Depends(ctx)):
    c.require("admin")
    token, digest = new_secret_token()
    async with c.tx() as conn:
        if await conn.fetchval("SELECT 1 FROM users WHERE email = $1", body.email):
            raise HTTPException(409, "this person is already a member")
        row = await conn.fetchrow(
            "INSERT INTO invites (org_id, email, role, token_hash, invited_by, expires_at) VALUES ($1, $2, $3, $4, $5, $6) "
            "RETURNING id, email, role, expires_at",
            c.org_id,
            body.email,
            body.role,
            digest,
            c.user_id,
            datetime.now(UTC) + timedelta(days=settings.invite_ttl_days),
        )
        await c.audit(conn, "invite", row["id"], "created", {"email": body.email, "role": body.role})
    # no email server in this project: the admin copies the link; the token is shown only this once
    return {**dict(row), "token": token}


@router.delete("/invites/{invite_id}", status_code=204)
async def cancel_invite(invite_id: UUID, c: Ctx = Depends(ctx)):
    c.require("admin")
    async with c.tx() as conn:
        if not await conn.fetchval("DELETE FROM invites WHERE id = $1 AND accepted_at IS NULL RETURNING id", invite_id):
            raise HTTPException(404, "invite not found")
        await c.audit(conn, "invite", invite_id, "cancelled")
