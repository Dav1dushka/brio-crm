"""Deals and the pipeline board. Every change checks the version the client saw (optimistic locking),
so two people editing the same deal can't silently overwrite each other."""

from uuid import UUID

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, Query

from ..db import diff
from ..deps import Ctx, check_refs, ctx
from ..schemas import DealIn, DealMove, DealPatch

router = APIRouter(prefix="/api/deals", tags=["deals"])

DEAL_SELECT = """
    SELECT d.id, d.title, d.value_cents, d.stage_id, d.position, d.company_id, d.contact_id, d.owner_id,
           d.expected_close, d.closed_at, d.lost_reason, d.version, d.created_at, d.updated_at,
           s.name AS stage, s.kind AS stage_kind, s.probability,
           co.name AS company, nullif(trim(ct.first_name || ' ' || ct.last_name), '') AS contact, u.name AS owner,
           (SELECT max(h.changed_at) FROM deal_stage_history h WHERE h.deal_id = d.id) AS stage_since
    FROM deals d
    JOIN stages s ON s.id = d.stage_id
    LEFT JOIN companies co ON co.id = d.company_id
    LEFT JOIN contacts ct ON ct.id = d.contact_id
    LEFT JOIN users u ON u.id = d.owner_id
"""


async def load(conn: asyncpg.Connection, deal_id: UUID) -> dict:
    row = await conn.fetchrow(DEAL_SELECT + " WHERE d.id = $1", deal_id)
    if not row:
        raise HTTPException(404, "deal not found")
    return dict(row)


async def lock_for_change(conn: asyncpg.Connection, c: Ctx, deal_id: UUID, version: int) -> asyncpg.Record:
    row = await conn.fetchrow("SELECT * FROM deals WHERE id = $1 FOR UPDATE", deal_id)
    if not row:
        raise HTTPException(404, "deal not found")
    if not c.at_least("manager") and row["owner_id"] != c.user_id:
        raise HTTPException(403, "sales reps can change only their own deals")
    if row["version"] != version:
        current = await load(conn, deal_id)
        raise HTTPException(409, {"message": "someone changed this deal while you were editing it", "current": _json_ready(current)})
    return row


def _json_ready(d: dict) -> dict:
    return {k: (str(v) if not isinstance(v, int | float | bool | str | type(None)) else v) for k, v in d.items()}


@router.get("", summary="The board: open deals, plus deals closed in the last 30 days")
async def board(owner_id: UUID | None = None, q: str = "", limit: int = Query(500, ge=1, le=2000), c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        rows = await conn.fetch(
            DEAL_SELECT
            + """ WHERE (s.kind = 'open' OR d.closed_at > now() - interval '30 days')
                    AND ($1::uuid IS NULL OR d.owner_id = $1)
                    AND ($2 = '' OR d.title ILIKE '%' || $2 || '%' OR co.name ILIKE '%' || $2 || '%')
                  ORDER BY s.position, d.position, d.created_at LIMIT $3""",
            owner_id,
            q,
            limit,
        )
    return [dict(r) for r in rows]


@router.post("", status_code=201)
async def create_deal(body: DealIn, c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        await check_refs(conn, company_id=body.company_id, contact_id=body.contact_id, owner_id=body.owner_id)
        stage = await conn.fetchrow("SELECT id, kind FROM stages WHERE ($1::uuid IS NULL OR id = $1) ORDER BY position LIMIT 1", body.stage_id)
        if not stage:
            raise HTTPException(422, "stage not found")
        position = await conn.fetchval("SELECT coalesce(min(position), 1000) - 1000 FROM deals WHERE stage_id = $1", stage["id"])
        try:
            deal_id = await conn.fetchval(
                """INSERT INTO deals (org_id, title, value_cents, stage_id, position, company_id, contact_id, owner_id, expected_close, closed_at)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $10 = 'open' THEN NULL ELSE now() END) RETURNING id""",
                c.org_id,
                body.title,
                body.value_cents,
                stage["id"],
                position,
                body.company_id,
                body.contact_id,
                body.owner_id or c.user_id,
                body.expected_close,
                stage["kind"],
            )
        except asyncpg.ForeignKeyViolationError:
            raise HTTPException(422, "company, contact or owner not found") from None
        await conn.execute(
            "INSERT INTO deal_stage_history (org_id, deal_id, from_stage, to_stage, changed_by) VALUES ($1, $2, NULL, $3, $4)",
            c.org_id,
            deal_id,
            stage["id"],
            c.user_id,
        )
        deal = await load(conn, deal_id)
        await c.audit(conn, "deal", deal_id, "created", {"title": body.title, "value_cents": body.value_cents})
        await c.notify(conn, "deal.created", id=str(deal_id), title=body.title)
    return deal


@router.get("/{deal_id}")
async def get_deal(deal_id: UUID, c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        deal = await load(conn, deal_id)
        history = await conn.fetch(
            """SELECT h.changed_at, fs.name AS from_stage, ts.name AS to_stage, u.name AS by
               FROM deal_stage_history h LEFT JOIN stages fs ON fs.id = h.from_stage JOIN stages ts ON ts.id = h.to_stage
               LEFT JOIN users u ON u.id = h.changed_by WHERE h.deal_id = $1 ORDER BY h.changed_at DESC, h.id DESC""",
            deal_id,
        )
        activities = await conn.fetch(
            """SELECT a.id, a.kind, a.subject, a.body, a.due_at, a.done_at, a.created_at, u.name AS assignee
               FROM activities a LEFT JOIN users u ON u.id = a.assignee_id WHERE a.deal_id = $1 ORDER BY a.created_at DESC""",
            deal_id,
        )
    return {**deal, "history": [dict(r) for r in history], "activities": [dict(r) for r in activities]}


@router.patch("/{deal_id}")
async def update_deal(deal_id: UUID, body: DealPatch, c: Ctx = Depends(ctx)):
    changes = body.model_dump(exclude_unset=True, exclude={"version"})
    if not changes:
        raise HTTPException(422, "nothing to change")
    if "owner_id" in changes and changes["owner_id"] != c.user_id and not c.at_least("manager"):
        raise HTTPException(403, "only a manager can give a deal to someone else")
    async with c.tx() as conn:
        before = await lock_for_change(conn, c, deal_id, body.version)
        await check_refs(conn, **{k: changes[k] for k in ("company_id", "contact_id", "owner_id") if k in changes})
        sets = ", ".join(f"{k} = ${i}" for i, k in enumerate(changes, start=2))
        try:
            await conn.execute(f"UPDATE deals SET {sets}, version = version + 1, updated_at = now() WHERE id = $1", deal_id, *changes.values())
        except asyncpg.ForeignKeyViolationError:
            raise HTTPException(422, "company, contact or owner not found") from None
        deal = await load(conn, deal_id)
        await c.audit(conn, "deal", deal_id, "updated", diff(dict(before), changes))
        await c.notify(conn, "deal.updated", id=str(deal_id), title=deal["title"], version=deal["version"])
    return deal


@router.post("/{deal_id}/move", summary="Drag on the board: change stage and/or position")
async def move_deal(deal_id: UUID, body: DealMove, c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        before = await lock_for_change(conn, c, deal_id, body.version)
        stage = await conn.fetchrow("SELECT id, name, kind FROM stages WHERE id = $1", body.stage_id)
        if not stage:
            raise HTTPException(422, "stage not found")
        moved = stage["id"] != before["stage_id"]
        await conn.execute(
            """UPDATE deals SET stage_id = $2, position = $3, version = version + 1, updated_at = now(),
                   closed_at = CASE WHEN $4 = 'open' THEN NULL WHEN $5 THEN now() ELSE closed_at END,
                   lost_reason = CASE WHEN $4 = 'lost' THEN coalesce($6, lost_reason) ELSE NULL END
               WHERE id = $1""",
            deal_id,
            stage["id"],
            body.position,
            stage["kind"],
            moved,
            body.lost_reason,
        )
        if moved:
            await conn.execute(
                "INSERT INTO deal_stage_history (org_id, deal_id, from_stage, to_stage, changed_by) VALUES ($1, $2, $3, $4, $5)",
                c.org_id,
                deal_id,
                before["stage_id"],
                stage["id"],
                c.user_id,
            )
            from_name = await conn.fetchval("SELECT name FROM stages WHERE id = $1", before["stage_id"])
            await c.audit(conn, "deal", deal_id, "moved", {"stage": [from_name, stage["name"]]})
        deal = await load(conn, deal_id)
        await c.notify(
            conn, "deal.moved", id=str(deal_id), title=deal["title"], stage=stage["name"], stage_kind=stage["kind"], version=deal["version"]
        )
    return deal


@router.delete("/{deal_id}", status_code=204)
async def delete_deal(deal_id: UUID, c: Ctx = Depends(ctx)):
    c.require("manager")
    async with c.tx() as conn:
        title = await conn.fetchval("DELETE FROM deals WHERE id = $1 RETURNING title", deal_id)
        if not title:
            raise HTTPException(404, "deal not found")
        await c.audit(conn, "deal", deal_id, "deleted", {"title": title})
        await c.notify(conn, "deal.deleted", id=str(deal_id), title=title)
