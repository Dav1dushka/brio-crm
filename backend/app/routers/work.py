"""Activities (calls, meetings, tasks, notes), global search, the dashboard report and the audit log."""

from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query

from ..db import diff
from ..deps import Ctx, check_refs, ctx
from ..schemas import ActivityIn, ActivityPatch
from .records import like

router = APIRouter(prefix="/api", tags=["activities, search, reports"])

ACTIVITY_SELECT = """
    SELECT a.id, a.kind, a.subject, a.body, a.due_at, a.done_at, a.created_at,
           a.deal_id, d.title AS deal, a.contact_id, nullif(trim(ct.first_name || ' ' || ct.last_name), '') AS contact,
           a.company_id, co.name AS company, a.assignee_id, u.name AS assignee
    FROM activities a
    LEFT JOIN deals d ON d.id = a.deal_id
    LEFT JOIN contacts ct ON ct.id = a.contact_id
    LEFT JOIN companies co ON co.id = a.company_id
    LEFT JOIN users u ON u.id = a.assignee_id
"""


@router.get("/activities")
async def list_activities(
    when: Literal["open", "today", "overdue", "upcoming", "done", "all"] = "open",
    mine: bool = False,
    deal_id: UUID | None = None,
    limit: int = Query(100, ge=1, le=500),
    c: Ctx = Depends(ctx),
):
    filters = {
        "open": "a.done_at IS NULL",
        "today": "a.done_at IS NULL AND a.due_at::date = current_date",
        "overdue": "a.done_at IS NULL AND a.due_at < date_trunc('day', now())",
        "upcoming": "a.done_at IS NULL AND a.due_at >= date_trunc('day', now()) + interval '1 day'",
        "done": "a.done_at IS NOT NULL",
        "all": "true",
    }
    async with c.tx() as conn:
        rows = await conn.fetch(
            ACTIVITY_SELECT
            + f""" WHERE {filters[when]} AND (NOT $1 OR a.assignee_id = $2) AND ($3::uuid IS NULL OR a.deal_id = $3)
                   ORDER BY a.done_at IS NOT NULL, a.due_at NULLS LAST, a.created_at DESC LIMIT $4""",
            mine,
            c.user_id,
            deal_id,
            limit,
        )
    return [dict(r) for r in rows]


@router.post("/activities", status_code=201)
async def create_activity(body: ActivityIn, c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        await check_refs(conn, deal_id=body.deal_id, contact_id=body.contact_id, company_id=body.company_id, assignee_id=body.assignee_id)
        activity_id = await conn.fetchval(
            """INSERT INTO activities (org_id, kind, subject, body, due_at, deal_id, contact_id, company_id, assignee_id, created_by, done_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id""",
            c.org_id,
            body.kind,
            body.subject,
            body.body,
            body.due_at,
            body.deal_id,
            body.contact_id,
            body.company_id,
            body.assignee_id or c.user_id,
            c.user_id,
            datetime.now(UTC) if body.kind == "note" else None,  # a note is done when written
        )
        row = await conn.fetchrow(ACTIVITY_SELECT + " WHERE a.id = $1", activity_id)
        await c.audit(conn, "activity", activity_id, "created", {"kind": body.kind, "subject": body.subject})
        await c.notify(conn, "activity.created", id=str(activity_id), title=body.subject, deal_id=str(body.deal_id) if body.deal_id else None)
    return dict(row)


@router.patch("/activities/{activity_id}")
async def update_activity(activity_id: UUID, body: ActivityPatch, c: Ctx = Depends(ctx)):
    changes = body.model_dump(exclude_unset=True)
    if "done" in changes:
        changes["done_at"] = datetime.now(UTC) if changes.pop("done") else None
    if not changes:
        raise HTTPException(422, "nothing to change")
    async with c.tx() as conn:
        before = await conn.fetchrow("SELECT * FROM activities WHERE id = $1 FOR UPDATE", activity_id)
        if not before:
            raise HTTPException(404, "activity not found")
        await check_refs(conn, assignee_id=changes.get("assignee_id"))
        sets = ", ".join(f"{k} = ${i}" for i, k in enumerate(changes, start=2))
        await conn.execute(f"UPDATE activities SET {sets} WHERE id = $1", activity_id, *changes.values())
        row = await conn.fetchrow(ACTIVITY_SELECT + " WHERE a.id = $1", activity_id)
        await c.audit(conn, "activity", activity_id, "completed" if changes.get("done_at") else "updated", diff(dict(before), changes))
        await c.notify(conn, "activity.updated", id=str(activity_id), title=row["subject"])
    return dict(row)


@router.delete("/activities/{activity_id}", status_code=204)
async def delete_activity(activity_id: UUID, c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        row = await conn.fetchrow("SELECT subject, created_by FROM activities WHERE id = $1", activity_id)
        if not row:
            raise HTTPException(404, "activity not found")
        if row["created_by"] != c.user_id and not c.at_least("manager"):
            raise HTTPException(403, "you can delete only what you created")
        await conn.execute("DELETE FROM activities WHERE id = $1", activity_id)
        await c.audit(conn, "activity", activity_id, "deleted", {"subject": row["subject"]})
        await c.notify(conn, "activity.deleted", id=str(activity_id), title=row["subject"])


@router.get("/search", summary="Companies, contacts and deals matching the text, best matches first")
async def search(q: str = Query(min_length=1, max_length=100), c: Ctx = Depends(ctx)):
    pattern = like(q)
    async with c.tx() as conn:
        rows = await conn.fetch(
            """(SELECT 'company' AS type, id, name AS title, coalesce(city, domain, '') AS subtitle, similarity(name, $1) AS score
                FROM companies WHERE name ILIKE $2 OR domain ILIKE $2 ORDER BY score DESC LIMIT 5)
               UNION ALL
               (SELECT 'contact', c.id, trim(c.first_name || ' ' || c.last_name), coalesce(c.email::text, ''),
                       similarity(c.first_name || ' ' || c.last_name, $1)
                FROM contacts c WHERE (c.first_name || ' ' || c.last_name || ' ' || coalesce(c.email::text, '')) ILIKE $2
                ORDER BY 5 DESC LIMIT 5)
               UNION ALL
               (SELECT 'deal', d.id, d.title, s.name, similarity(d.title, $1)
                FROM deals d JOIN stages s ON s.id = d.stage_id WHERE d.title ILIKE $2 ORDER BY 5 DESC LIMIT 5)""",
            q,
            pattern,
        )
    return [dict(r) for r in rows]


@router.get("/reports/dashboard", summary="Pipeline, forecast, revenue by month, win rate, leaderboard")
async def dashboard(c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        pipeline = await conn.fetch(
            """SELECT s.id, s.name, s.kind, s.probability, count(d.id) AS deals, coalesce(sum(d.value_cents), 0)::bigint AS value_cents
               FROM stages s LEFT JOIN deals d ON d.stage_id = s.id GROUP BY s.id ORDER BY s.position"""
        )
        kpi = await conn.fetchrow(
            """SELECT
                 coalesce(sum(d.value_cents) FILTER (WHERE s.kind = 'open'), 0)::bigint AS open_value_cents,
                 coalesce(sum(d.value_cents * s.probability / 100) FILTER (WHERE s.kind = 'open'), 0)::bigint AS forecast_cents,
                 count(*) FILTER (WHERE s.kind = 'open') AS open_deals,
                 coalesce(sum(d.value_cents) FILTER (WHERE s.kind = 'won' AND d.closed_at >= date_trunc('month', now())), 0)::bigint
                     AS won_this_month_cents,
                 count(*) FILTER (WHERE s.kind = 'won' AND d.closed_at > now() - interval '90 days') AS won_90,
                 count(*) FILTER (WHERE s.kind = 'lost' AND d.closed_at > now() - interval '90 days') AS lost_90,
                 avg(extract(epoch FROM d.closed_at - d.created_at) / 86400) FILTER (WHERE s.kind = 'won') AS avg_days_to_win
               FROM deals d JOIN stages s ON s.id = d.stage_id"""
        )
        months = await conn.fetch(
            """SELECT to_char(m, 'YYYY-MM') AS month,
                      coalesce(sum(d.value_cents) FILTER (WHERE s.kind = 'won'), 0)::bigint AS won_cents,
                      count(d.id) FILTER (WHERE s.kind = 'won') AS won_deals
               FROM generate_series(date_trunc('month', now()) - interval '11 months', date_trunc('month', now()), interval '1 month') AS m
               LEFT JOIN deals d ON date_trunc('month', d.closed_at) = m
               LEFT JOIN stages s ON s.id = d.stage_id
               GROUP BY m ORDER BY m"""
        )
        leaders = await conn.fetch(
            """SELECT u.id, u.name,
                      coalesce(sum(d.value_cents) FILTER (WHERE s.kind = 'won' AND d.closed_at >= date_trunc('quarter', now())), 0)::bigint
                          AS won_cents,
                      count(d.id) FILTER (WHERE s.kind = 'open') AS open_deals
               FROM users u LEFT JOIN deals d ON d.owner_id = u.id LEFT JOIN stages s ON s.id = d.stage_id
               WHERE u.active GROUP BY u.id ORDER BY won_cents DESC, open_deals DESC LIMIT 8"""
        )
        # how many deals ever reached each stage: the funnel
        funnel = await conn.fetch(
            """SELECT s.name, s.position, count(DISTINCT h.deal_id) AS reached
               FROM stages s LEFT JOIN deal_stage_history h ON h.to_stage = s.id
               WHERE s.kind = 'open' OR s.kind = 'won' GROUP BY s.id ORDER BY s.position"""
        )
        tasks = await conn.fetchrow(
            """SELECT count(*) FILTER (WHERE due_at::date = current_date) AS today,
                      count(*) FILTER (WHERE due_at < date_trunc('day', now())) AS overdue
               FROM activities WHERE done_at IS NULL AND assignee_id = $1""",
            c.user_id,
        )
    won, lost = kpi["won_90"], kpi["lost_90"]
    return {
        "kpi": {
            **{k: kpi[k] for k in ("open_value_cents", "forecast_cents", "open_deals", "won_this_month_cents")},
            "win_rate": round(won / (won + lost), 3) if won + lost else None,
            "avg_days_to_win": round(float(kpi["avg_days_to_win"]), 1) if kpi["avg_days_to_win"] is not None else None,
            "my_tasks_today": tasks["today"],
            "my_tasks_overdue": tasks["overdue"],
        },
        "pipeline": [dict(r) for r in pipeline],
        "months": [dict(r) for r in months],
        "leaders": [dict(r) for r in leaders],
        "funnel": [dict(r) for r in funnel],
    }


@router.get("/audit")
async def audit_log(entity: str | None = None, entity_id: UUID | None = None, limit: int = Query(100, ge=1, le=500), c: Ctx = Depends(ctx)):
    c.require("manager")
    async with c.tx() as conn:
        rows = await conn.fetch(
            """SELECT a.id, a.entity, a.entity_id, a.action, a.changes, a.at, u.name AS user_name,
                      -- what the entry is about: the record's current name, or the name it had when it was deleted
                      coalesce(d.title, co.name, nullif(trim(ct.first_name || ' ' || ct.last_name), ''), ac.subject, tu.name, ti.email, gone.name)
                          AS label
               FROM audit_log a
               LEFT JOIN users u ON u.id = a.user_id
               LEFT JOIN deals d ON a.entity = 'deal' AND d.id = a.entity_id
               LEFT JOIN companies co ON a.entity = 'company' AND co.id = a.entity_id
               LEFT JOIN contacts ct ON a.entity = 'contact' AND a.action <> 'imported' AND ct.id = a.entity_id
               LEFT JOIN activities ac ON a.entity = 'activity' AND ac.id = a.entity_id
               LEFT JOIN users tu ON a.entity = 'user' AND tu.id = a.entity_id
               LEFT JOIN invites ti ON a.entity = 'invite' AND ti.id = a.entity_id
               LEFT JOIN LATERAL (
                   SELECT coalesce(x.changes->>'title', x.changes->>'name', x.changes->>'subject', x.changes->>'email') AS name
                   FROM audit_log x
                   WHERE x.entity_id = a.entity_id AND x.entity = a.entity AND x.action IN ('created', 'deleted')
                   ORDER BY x.id DESC LIMIT 1
               ) gone ON true
               WHERE ($1::text IS NULL OR a.entity = $1) AND ($2::uuid IS NULL OR a.entity_id = $2)
               ORDER BY a.at DESC, a.id DESC LIMIT $3""",
            entity,
            entity_id,
            limit,
        )
    return [dict(r) for r in rows]
