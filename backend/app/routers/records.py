"""Companies and contacts: list with search and paging, create, read with related records, update, delete,
plus CSV export and import for contacts."""

import csv
import io
from uuid import UUID

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from pydantic import ValidationError

from ..db import diff
from ..deps import Ctx, check_refs, ctx
from ..schemas import CompanyIn, CompanyPatch, ContactIn, ContactPatch

router = APIRouter(prefix="/api", tags=["companies & contacts"])

CONTACT_COLUMNS = "c.id, c.first_name, c.last_name, c.email, c.phone, c.title, c.company_id, c.owner_id, c.created_at, c.updated_at"


def like(q: str) -> str:
    """A LIKE pattern for "contains q", with the user's % and _ taken literally."""
    return "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def conflict(e: asyncpg.UniqueViolationError) -> HTTPException:
    return HTTPException(409, "a contact with this email already exists" if "email" in str(e) else "already exists")


async def update_row(conn: asyncpg.Connection, table: str, row_id: UUID, changes: dict, columns: str) -> tuple[dict, dict]:
    before = await conn.fetchrow(f"SELECT * FROM {table} WHERE id = $1 FOR UPDATE", row_id)
    if not before:
        raise HTTPException(404, f"{table[:-1]} not found")
    sets = ", ".join(f"{k} = ${i}" for i, k in enumerate(changes, start=2))
    after = await conn.fetchrow(f"UPDATE {table} c SET {sets}, updated_at = now() WHERE id = $1 RETURNING {columns}", row_id, *changes.values())
    return dict(before), dict(after)


# -- companies -------------------------------------------------------------------------


@router.get("/companies")
async def list_companies(q: str = "", limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0), c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        rows = await conn.fetch(
            """SELECT co.id, co.name, co.domain, co.industry, co.city, co.owner_id, co.created_at,
                      count(*) OVER () AS total,
                      (SELECT count(*) FROM contacts ct WHERE ct.company_id = co.id) AS contacts,
                      (SELECT coalesce(sum(d.value_cents), 0)::bigint FROM deals d JOIN stages s ON s.id = d.stage_id
                        WHERE d.company_id = co.id AND s.kind = 'open') AS open_value_cents
               FROM companies co
               WHERE $1 = '' OR co.name ILIKE $2 OR co.domain ILIKE $2
               ORDER BY co.name LIMIT $3 OFFSET $4""",
            q,
            like(q),
            limit,
            offset,
        )
    return {"items": [{k: v for k, v in r.items() if k != "total"} for r in rows], "total": rows[0]["total"] if rows else 0}


@router.post("/companies", status_code=201)
async def create_company(body: CompanyIn, c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        await check_refs(conn, owner_id=body.owner_id)
        row = await conn.fetchrow(
            "INSERT INTO companies (org_id, name, domain, industry, city, owner_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
            c.org_id,
            body.name,
            body.domain,
            body.industry,
            body.city,
            body.owner_id or c.user_id,
        )
        await c.audit(conn, "company", row["id"], "created", {"name": body.name})
        await c.notify(conn, "company.created", id=str(row["id"]), title=body.name)
    return dict(row)


@router.get("/companies/{company_id}")
async def get_company(company_id: UUID, c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        company = await conn.fetchrow("SELECT * FROM companies WHERE id = $1", company_id)
        if not company:
            raise HTTPException(404, "company not found")
        contacts = await conn.fetch(f"SELECT {CONTACT_COLUMNS} FROM contacts c WHERE c.company_id = $1 ORDER BY c.first_name", company_id)
        deals = await conn.fetch(
            "SELECT d.id, d.title, d.value_cents, d.stage_id, s.name AS stage, s.kind FROM deals d JOIN stages s ON s.id = d.stage_id "
            "WHERE d.company_id = $1 ORDER BY d.created_at DESC",
            company_id,
        )
    return {**dict(company), "contacts": [dict(r) for r in contacts], "deals": [dict(r) for r in deals]}


@router.patch("/companies/{company_id}")
async def update_company(company_id: UUID, body: CompanyPatch, c: Ctx = Depends(ctx)):
    changes = body.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(422, "nothing to change")
    async with c.tx() as conn:
        await check_refs(conn, owner_id=changes.get("owner_id"))
        before, after = await update_row(conn, "companies", company_id, changes, "*")
        await c.audit(conn, "company", company_id, "updated", diff(before, changes))
        await c.notify(conn, "company.updated", id=str(company_id), title=after["name"])
    return after


@router.delete("/companies/{company_id}", status_code=204)
async def delete_company(company_id: UUID, c: Ctx = Depends(ctx)):
    c.require("manager")
    async with c.tx() as conn:
        name = await conn.fetchval("DELETE FROM companies WHERE id = $1 RETURNING name", company_id)
        if not name:
            raise HTTPException(404, "company not found")
        await c.audit(conn, "company", company_id, "deleted", {"name": name})
        await c.notify(conn, "company.deleted", id=str(company_id), title=name)


# -- contacts --------------------------------------------------------------------------


@router.get("/contacts")
async def list_contacts(
    q: str = "", company_id: UUID | None = None, limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0), c: Ctx = Depends(ctx)
):
    async with c.tx() as conn:
        rows = await conn.fetch(
            f"""SELECT {CONTACT_COLUMNS}, co.name AS company, count(*) OVER () AS total
                FROM contacts c LEFT JOIN companies co ON co.id = c.company_id
                WHERE ($1 = '' OR (c.first_name || ' ' || c.last_name || ' ' || coalesce(c.email::text, '')) ILIKE $2)
                  AND ($3::uuid IS NULL OR c.company_id = $3)
                ORDER BY c.first_name, c.last_name LIMIT $4 OFFSET $5""",
            q,
            like(q),
            company_id,
            limit,
            offset,
        )
    return {"items": [{k: v for k, v in r.items() if k != "total"} for r in rows], "total": rows[0]["total"] if rows else 0}


@router.post("/contacts", status_code=201)
async def create_contact(body: ContactIn, c: Ctx = Depends(ctx)):
    try:
        async with c.tx() as conn:
            await check_refs(conn, company_id=body.company_id, owner_id=body.owner_id)
            row = await conn.fetchrow(
                f"""INSERT INTO contacts AS c (org_id, first_name, last_name, email, phone, title, company_id, owner_id)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING {CONTACT_COLUMNS}""",
                c.org_id,
                body.first_name,
                body.last_name,
                body.email,
                body.phone,
                body.title,
                body.company_id,
                body.owner_id or c.user_id,
            )
            await c.audit(conn, "contact", row["id"], "created", {"name": f"{body.first_name} {body.last_name}".strip()})
            await c.notify(conn, "contact.created", id=str(row["id"]), title=f"{body.first_name} {body.last_name}".strip())
    except asyncpg.UniqueViolationError as e:
        raise conflict(e) from None
    except asyncpg.ForeignKeyViolationError:
        raise HTTPException(422, "company not found") from None
    return dict(row)


@router.get("/contacts.csv", summary="All contacts as a CSV file")
async def export_contacts(c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        rows = await conn.fetch(
            "SELECT c.first_name, c.last_name, c.email, c.phone, c.title, co.name AS company "
            "FROM contacts c LEFT JOIN companies co ON co.id = c.company_id ORDER BY c.first_name, c.last_name"
        )
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["first_name", "last_name", "email", "phone", "title", "company"])
    for r in rows:
        # a cell starting with = + - @ would run as a formula in Excel: neutralise it
        writer.writerow([("'" + v) if isinstance(v, str) and v[:1] in "=+-@" else v for v in r.values()])
    return Response(out.getvalue(), media_type="text/csv", headers={"Content-Disposition": 'attachment; filename="contacts.csv"'})


@router.post("/contacts/import", summary="Import contacts from CSV (send the file as the request body)")
async def import_contacts(request: Request, c: Ctx = Depends(ctx)):
    raw = await request.body()
    if len(raw) > 2_000_000:
        raise HTTPException(413, "file is larger than 2 MB")
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(422, "the file must be UTF-8 CSV") from None
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames or "first_name" not in reader.fieldnames:
        raise HTTPException(422, "the first row must contain at least a first_name column")
    created, updated, errors = 0, 0, []
    async with c.tx() as conn:
        companies = {r["name"].lower(): r["id"] for r in await conn.fetch("SELECT id, name FROM companies")}
        for line, raw_row in enumerate(reader, start=2):
            fields = {k: (v or "").strip() for k, v in raw_row.items() if k in {"first_name", "last_name", "email", "phone", "title"}}
            try:
                contact = ContactIn(**{k: v or None for k, v in fields.items() if k != "last_name"}, last_name=fields.get("last_name", ""))
            except ValidationError as e:
                errors.append({"line": line, "error": e.errors()[0]["msg"]})
                continue
            company_name = (raw_row.get("company") or "").strip()
            company_id = None
            if company_name:
                company_id = companies.get(company_name.lower())
                if not company_id:
                    company_id = await conn.fetchval(
                        "INSERT INTO companies (org_id, name, owner_id) VALUES ($1, $2, $3) RETURNING id", c.org_id, company_name, c.user_id
                    )
                    companies[company_name.lower()] = company_id
            # same email = same person: update instead of creating a duplicate
            inserted = await conn.fetchval(
                """INSERT INTO contacts (org_id, first_name, last_name, email, phone, title, company_id, owner_id)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                   ON CONFLICT (org_id, email) DO UPDATE SET first_name = EXCLUDED.first_name, last_name = EXCLUDED.last_name,
                       phone = coalesce(EXCLUDED.phone, contacts.phone), title = coalesce(EXCLUDED.title, contacts.title),
                       company_id = coalesce(EXCLUDED.company_id, contacts.company_id), updated_at = now()
                   RETURNING (xmax = 0)""",
                c.org_id,
                contact.first_name,
                contact.last_name,
                contact.email,
                contact.phone,
                contact.title,
                company_id,
                c.user_id,
            )
            created, updated = (created + 1, updated) if inserted else (created, updated + 1)
        await c.audit(conn, "contact", c.org_id, "imported", {"created": created, "updated": updated, "errors": len(errors)})
        await c.notify(conn, "contact.imported", title=f"{created} new, {updated} updated")
    return {"created": created, "updated": updated, "errors": errors[:50]}


@router.get("/contacts/{contact_id}")
async def get_contact(contact_id: UUID, c: Ctx = Depends(ctx)):
    async with c.tx() as conn:
        row = await conn.fetchrow(
            f"SELECT {CONTACT_COLUMNS}, co.name AS company FROM contacts c LEFT JOIN companies co ON co.id = c.company_id WHERE c.id = $1",
            contact_id,
        )
        if not row:
            raise HTTPException(404, "contact not found")
        deals = await conn.fetch(
            "SELECT d.id, d.title, d.value_cents, s.name AS stage, s.kind FROM deals d JOIN stages s ON s.id = d.stage_id WHERE d.contact_id = $1",
            contact_id,
        )
    return {**dict(row), "deals": [dict(r) for r in deals]}


@router.patch("/contacts/{contact_id}")
async def update_contact(contact_id: UUID, body: ContactPatch, c: Ctx = Depends(ctx)):
    changes = body.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(422, "nothing to change")
    try:
        async with c.tx() as conn:
            await check_refs(conn, company_id=changes.get("company_id"), owner_id=changes.get("owner_id"))
            before, after = await update_row(conn, "contacts", contact_id, changes, CONTACT_COLUMNS)
            await c.audit(conn, "contact", contact_id, "updated", diff(before, changes))
            await c.notify(conn, "contact.updated", id=str(contact_id), title=f"{after['first_name']} {after['last_name']}".strip())
    except asyncpg.UniqueViolationError as e:
        raise conflict(e) from None
    return after


@router.delete("/contacts/{contact_id}", status_code=204)
async def delete_contact(contact_id: UUID, c: Ctx = Depends(ctx)):
    c.require("manager")
    async with c.tx() as conn:
        name = await conn.fetchval("DELETE FROM contacts WHERE id = $1 RETURNING first_name || ' ' || last_name", contact_id)
        if not name:
            raise HTTPException(404, "contact not found")
        await c.audit(conn, "contact", contact_id, "deleted", {"name": name.strip()})
        await c.notify(conn, "contact.deleted", id=str(contact_id), title=name.strip())
