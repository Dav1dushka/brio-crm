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


JOINED_DAYS_AGO = [420, 380, 250, 120]  # the owner started the company, the others came later
LOST_REASONS = ["Too expensive", "Chose a competitor", "Project postponed", "No budget this year"]
OPEN_TASKS = [("call", "Follow-up call"), ("meeting", "Demo meeting"), ("email", "Send proposal"), ("task", "Prepare quote")]
DONE_TASKS = [("call", "Discovery call"), ("meeting", "Kick-off meeting"), ("email", "Sent the proposal")]
TODAY_TASKS = [("call", "Call back about the quote"), ("email", "Send the case studies"), ("task", "Update the proposal deck")]


def today_slot(now: datetime, j: int, n: int) -> datetime:
    """Later today if there is time left, otherwise earlier today (then it shows as due, slightly late)."""
    later = now + timedelta(hours=1 + j * 2, minutes=15 * n)
    return later if later.date() == now.date() else now - timedelta(hours=1 + j, minutes=15 * n)


def plan_deal(rnd: random.Random, now: datetime) -> tuple[datetime, int, list[int], datetime | None]:
    """When a deal was created, where it is now (stage index) and which stages it passed through.
    Recent deals are mostly still open; older ones were won or lost, and lost ones drop out at any stage."""
    recent = rnd.random() < 0.42
    created = now - timedelta(days=rnd.randint(2, 75) if recent else rnd.randint(76, 365))
    if recent:
        target = rnd.choices([0, 1, 2, 3, 4, 5], weights=[3, 3, 3, 3, 1, 1])[0]
    else:
        target = rnd.choices([4, 5, 3], weights=[6, 4, 1])[0]
    if target == 5:
        path = list(range(rnd.randint(0, 3) + 1)) + [5]
    elif target == 4:
        path = [0, 1, 2, 3, 4]
    else:
        path = list(range(target + 1))
    closed = None
    if target >= 4:  # recent deals closed in the last couple of weeks, older ones a few weeks after they came in
        closed = now - timedelta(days=rnd.randint(0, 12), hours=rnd.randint(2, 20)) if recent else created + timedelta(days=rnd.randint(7, 45))
        closed = max(min(closed, now - timedelta(hours=2)), created + timedelta(days=1))
    return created, target, path, closed


async def seed(pool, org_name: str = "Aurora Digital", email_domain: str = "brio.demo") -> dict:
    rnd = random.Random(7)
    org_id = uuid4()
    now = datetime.now(UTC)
    started = now - timedelta(days=JOINED_DAYS_AGO[0])
    async with db.tenant(pool, org_id) as conn:
        await conn.execute("INSERT INTO orgs (id, name, created_at) VALUES ($1, $2, $3)", org_id, org_name, started)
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
                "INSERT INTO users (org_id, email, name, password_hash, role, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
                org_id,
                email,
                name,
                hash_password(PASSWORD),
                role,
                now - timedelta(days=days_ago),
            )
            for (name, email, role), days_ago in zip(team, JOINED_DAYS_AGO, strict=True)
        ]
        companies, contacts = [], []
        for name, domain, industry, city in COMPANIES:
            since = now - timedelta(days=rnd.randint(30, 400))
            cid = await conn.fetchval(
                "INSERT INTO companies (org_id, name, domain, industry, city, owner_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
                org_id,
                name,
                domain,
                industry,
                city,
                rnd.choice(users),
                since,
            )
            companies.append(cid)
            for _ in range(rnd.randint(1, 3)):
                first, last = rnd.choice(FIRST), rnd.choice(LAST)
                contacts.append(
                    (
                        cid,
                        await conn.fetchval(
                            "INSERT INTO contacts (org_id, company_id, first_name, last_name, email, phone, title, owner_id, created_at, updated_at) "
                            "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING id",
                            org_id,
                            cid,
                            first,
                            last,
                            f"{first.lower()}.{last.lower()}{rnd.randint(1, 99)}@{domain}",
                            f"+39 3{rnd.randint(10, 99)} {rnd.randint(100, 999)} {rnd.randint(1000, 9999)}",
                            rnd.choice(["CEO", "Marketing lead", "Head of IT", "Operations", "Founder"]),
                            rnd.choice(users),
                            since,
                        ),
                    )
                )
        open_deals = []
        recent_log = []  # the last two weeks of the team's work, for the audit log
        for i in range(64):
            cid, contact_id = rnd.choice(contacts)
            created, target, path, closed = plan_deal(rnd, now)
            owner = rnd.choice(users)
            if i < len(users) + 2:  # a few fresh wins, so this month and this quarter are never empty
                owner = users[i % len(users)]
                target, path = 4, [0, 1, 2, 3, 4]
                closed = now - timedelta(days=[0, min(3, now.day - 1), 12, 20, 33, 45][i], hours=2)
                created = closed - timedelta(days=rnd.randint(14, 50))
            kind = stages[target]["kind"]
            title = rnd.choice(DEALS)
            deal_id = await conn.fetchval(
                """INSERT INTO deals (org_id, title, value_cents, stage_id, position, company_id, contact_id, owner_id,
                                      expected_close, closed_at, lost_reason, created_at, updated_at)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id""",
                org_id,
                title,
                rnd.choice([2, 3, 5, 8, 12, 15, 20, 30, 45]) * 100_000 + rnd.randint(0, 9) * 10_000,
                stages[target]["id"],
                i * 1000.0,
                cid,
                contact_id,
                owner,
                (created + timedelta(days=rnd.randint(20, 90))).date(),
                closed,
                rnd.choice(LOST_REASONS) if kind == "lost" else None,
                created,
                closed or created,
            )
            # stage history spread between creation and today (or the close date)
            end = closed or now
            step = (end - created) / max(len(path), 1)
            if now - created < timedelta(days=14):
                recent_log.append((created, owner, deal_id, "created", {"title": title}))
            prev = None
            for n, s in enumerate(path):
                at = closed if (closed and s == target) else created + step * n
                if n and now - at < timedelta(days=14):
                    moved = {"stage": [DEFAULT_STAGES[path[n - 1]][0], DEFAULT_STAGES[s][0]]}
                    recent_log.append((min(at, now), owner, deal_id, "moved", moved))
                await conn.execute(
                    "INSERT INTO deal_stage_history (org_id, deal_id, from_stage, to_stage, changed_by, changed_at) VALUES ($1, $2, $3, $4, $5, $6)",
                    org_id,
                    deal_id,
                    prev,
                    stages[s]["id"],
                    owner,
                    min(at, now),
                )
                prev = stages[s]["id"]
            if kind == "open":
                open_deals.append((deal_id, contact_id, owner))
                todo = rnd.sample(OPEN_TASKS, 2)
                done = [rnd.choice(DONE_TASKS)]
            else:
                todo, done = [], rnd.sample(DONE_TASKS, 2)
            for k, subject in todo:
                await conn.execute(
                    "INSERT INTO activities (org_id, kind, subject, due_at, deal_id, contact_id, assignee_id, created_by, created_at) "
                    "VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8)",
                    org_id,
                    k,
                    subject,
                    now + timedelta(days=rnd.randint(-2, 12), hours=rnd.randint(-4, 4)),
                    deal_id,
                    contact_id,
                    owner,
                    created,
                )
            for k, subject in done:
                at = min(created + timedelta(days=rnd.randint(1, 6)), now - timedelta(hours=3))
                await conn.execute(
                    "INSERT INTO activities (org_id, kind, subject, due_at, done_at, deal_id, contact_id, assignee_id, created_by, created_at) "
                    "VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $7, $8)",
                    org_id,
                    k,
                    subject,
                    at,
                    deal_id,
                    contact_id,
                    owner,
                    created,
                )
        # everybody has something on today's list when they sign in
        for n, user in enumerate(users):
            mine = [d for d in open_deals if d[2] == user] or open_deals
            for j, (k, subject) in enumerate(TODAY_TASKS[:2]):
                deal_id, contact_id, _ = mine[(n + j) % len(mine)]
                await conn.execute(
                    "INSERT INTO activities (org_id, kind, subject, due_at, deal_id, contact_id, assignee_id, created_by) "
                    "VALUES ($1, $2, $3, $4, $5, $6, $7, $7)",
                    org_id,
                    k,
                    subject,
                    today_slot(now, j, n),
                    deal_id,
                    contact_id,
                    user,
                )
        await conn.execute(
            "INSERT INTO audit_log (org_id, user_id, entity, entity_id, action, changes, at) VALUES ($1, $2, 'org', $1, 'created', $3, $4)",
            org_id,
            users[0],
            {"name": org_name, "seed": True},
            started,
        )
        for at, user, entity_id, action, changes in sorted(recent_log, key=lambda e: e[0]):
            await conn.execute(
                "INSERT INTO audit_log (org_id, user_id, entity, entity_id, action, changes, at) VALUES ($1, $2, 'deal', $3, $4, $5, $6)",
                org_id,
                user,
                entity_id,
                action,
                changes,
                at,
            )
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
