"""Demo data: one organisation with a team, customers and a year of sales history.

python -m app.seed            # creates "Aurora Digital" with owner@brio.demo / demo-password
"""

import asyncio
import random
from datetime import UTC, datetime, timedelta
from uuid import uuid4

from . import db
from .config import settings
from .routers.auth import DEFAULT_STAGES
from .security import hash_password

PASSWORD = "demo-password"
TEAM = [
    ("Elena Rossi", "owner@brio.demo", "owner"),
    ("Marco Bianchi", "manager@brio.demo", "manager"),
    ("Sofia Conti", "sofia@brio.demo", "rep"),
    ("Luca Moretti", "luca@brio.demo", "rep"),
]
COMPANIES = [  # name, domain, industry, city
    ("Bottega Verde Foods", "bottegaverde.example", "Food & drink", "Milan"),
    ("Nordlicht Logistik", "nordlicht.example", "Logistics", "Hamburg"),
    ("Kyiv Coffee Lab", "kyivcoffee.example", "Food & drink", "Kyiv"),
    ("Atelier Lumière", "atelier-lumiere.example", "Design", "Lyon"),
    ("Porto Bike Rentals", "portobike.example", "Travel", "Porto"),
    ("Helios Solar", "helios-solar.example", "Energy", "Valencia"),
    ("Vela Yachting", "velayachting.example", "Travel", "Genoa"),
    ("Brightside Dental", "brightside.example", "Health", "Dublin"),
    ("Fjord Fitness", "fjordfitness.example", "Health", "Oslo"),
    ("Mosaic Architects", "mosaic-arch.example", "Design", "Barcelona"),
    ("Tatra Outdoor", "tatra.example", "Retail", "Kraków"),
    ("Oliva Hotels", "olivahotels.example", "Hospitality", "Naples"),
]
FIRST = ["Anna", "Paolo", "Giulia", "Jonas", "Olena", "Claire", "Mateus", "Irene", "Ole", "Nuria", "Piotr", "Chiara", "Taras", "Léa"]
LAST = ["Ferri", "Schmidt", "Kovalenko", "Martin", "Silva", "Garcia", "Hansen", "Nowak", "Greco", "Dubois", "Lindqvist", "Romano"]
DEALS = [
    "Website redesign",
    "Online shop",
    "Booking system",
    "Mobile app",
    "Loyalty programme",
    "SEO audit",
    "CRM integration",
    "Analytics dashboard",
    "Brand refresh",
    "Support retainer",
    "Newsletter automation",
    "Payment integration",
]


async def seed(pool, org_name: str = "Aurora Digital", email_domain: str = "brio.demo") -> dict:
    rnd = random.Random(7)
    org_id = uuid4()
    now = datetime.now(UTC)
    async with db.tenant(pool, org_id) as conn:
        await conn.execute("INSERT INTO orgs (id, name) VALUES ($1, $2)", org_id, org_name)
        stages = []
        for i, (name, prob, kind) in enumerate(DEFAULT_STAGES):
            stages.append(
                await conn.fetchrow(
                    "INSERT INTO stages (org_id, name, position, probability, kind) VALUES ($1, $2, $3, $4, $5) RETURNING id, kind",
                    org_id,
                    name,
                    i,
                    prob,
                    kind,
                )
            )
        team = [(name, email.replace("brio.demo", email_domain), role) for name, email, role in TEAM]
        users = [
            await conn.fetchval(
                "INSERT INTO users (org_id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, $5) RETURNING id",
                org_id,
                email,
                name,
                hash_password(PASSWORD),
                role,
            )
            for name, email, role in team
        ]
        companies, contacts = [], []
        for name, domain, industry, city in COMPANIES:
            cid = await conn.fetchval(
                "INSERT INTO companies (org_id, name, domain, industry, city, owner_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
                org_id,
                name,
                domain,
                industry,
                city,
                rnd.choice(users),
            )
            companies.append(cid)
            for _ in range(rnd.randint(1, 3)):
                first, last = rnd.choice(FIRST), rnd.choice(LAST)
                contacts.append(
                    (
                        cid,
                        await conn.fetchval(
                            "INSERT INTO contacts (org_id, company_id, first_name, last_name, email, phone, title, owner_id) "
                            "VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
                            org_id,
                            cid,
                            first,
                            last,
                            f"{first.lower()}.{last.lower()}{rnd.randint(1, 99)}@{domain}",
                            f"+39 3{rnd.randint(10, 99)} {rnd.randint(100, 999)} {rnd.randint(1000, 9999)}",
                            rnd.choice(["CEO", "Marketing lead", "Head of IT", "Operations", "Founder"]),
                            rnd.choice(users),
                        ),
                    )
                )
        # a year of deals: older ones mostly closed, recent ones spread over the open stages
        for i in range(46):
            cid, contact_id = rnd.choice(contacts)
            created = now - timedelta(days=rnd.randint(3, 360))
            age = (now - created).days
            if age > 60:
                target = rnd.choices([4, 5, 3], weights=[6, 3, 1])[0]
            else:
                target = rnd.choices([0, 1, 2, 3, 4], weights=[3, 3, 3, 2, 1])[0]
            path = list(range(0, min(target, 3) + 1)) + ([target] if target > 3 else [])
            closed = created + timedelta(days=rnd.randint(7, 45)) if stages[target]["kind"] != "open" else None
            if closed and closed > now:
                closed = now - timedelta(days=1)
            deal_id = await conn.fetchval(
                """INSERT INTO deals (org_id, title, value_cents, stage_id, position, company_id, contact_id, owner_id,
                                      expected_close, closed_at, created_at, updated_at)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11) RETURNING id""",
                org_id,
                f"{rnd.choice(DEALS)}",
                rnd.choice([2, 3, 5, 8, 12, 15, 20, 30, 45]) * 100_000 + rnd.randint(0, 9) * 10_000,
                stages[target]["id"],
                i * 1000.0,
                cid,
                contact_id,
                rnd.choice(users),
                (created + timedelta(days=rnd.randint(20, 90))).date(),
                closed,
                created,
            )
            step_time = created
            prev = None
            for s in path:
                await conn.execute(
                    "INSERT INTO deal_stage_history (org_id, deal_id, from_stage, to_stage, changed_by, changed_at) VALUES ($1, $2, $3, $4, $5, $6)",
                    org_id,
                    deal_id,
                    prev,
                    stages[s]["id"],
                    rnd.choice(users),
                    min(step_time, now),
                )
                prev = stages[s]["id"]
                step_time += timedelta(days=rnd.randint(2, 10))
            if stages[target]["kind"] == "open":
                for kind, subject in rnd.sample(
                    [("call", "Follow-up call"), ("meeting", "Demo meeting"), ("email", "Send proposal"), ("task", "Prepare quote")], 2
                ):
                    await conn.execute(
                        "INSERT INTO activities (org_id, kind, subject, due_at, deal_id, contact_id, assignee_id, created_by) "
                        "VALUES ($1, $2, $3, $4, $5, $6, $7, $7)",
                        org_id,
                        kind,
                        subject,
                        now + timedelta(days=rnd.randint(-3, 10), hours=rnd.randint(-4, 4)),
                        deal_id,
                        contact_id,
                        rnd.choice(users),
                    )
        await db.audit(conn, org_id, users[0], "org", org_id, "created", {"name": org_name, "seed": True})
    return {"org_id": org_id, "users": users, "login": team[0][1], "password": PASSWORD}


async def main() -> None:
    pool = await db.create_pool(settings.database_url)
    await db.migrate(pool)
    async with db.system(pool) as conn:
        exists = await conn.fetchval("SELECT 1 FROM users WHERE email = $1", TEAM[0][1])
    if exists:
        print("demo data already there")
    else:
        result = await seed(pool)
        print(f"demo organisation created: sign in as {result['login']} / {result['password']}")
    await pool.close()


if __name__ == "__main__":
    asyncio.run(main())
