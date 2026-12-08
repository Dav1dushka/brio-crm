# Brio CRM

A sales CRM for a small team, end to end: companies and contacts, a pipeline you drag deals across, tasks, team roles and invites, an audit log and a revenue dashboard. When a colleague moves a deal, your board moves it too; when two people edit the same deal, nobody silently overwrites the other. Every organisation's data is walled off by PostgreSQL itself, not by `WHERE` clauses the code might forget.

**[Live demo →](https://dav1dushka.github.io/brio-crm/)** · pick Elena (owner), Marco (manager) or Sofia (sales rep): each role sees different buttons. Open the demo in two tabs to see changes arrive live; two simulated colleagues also keep working in the background.

![Dashboard: weighted forecast, pipeline by stage, won revenue by month, funnel and leaderboard](docs/dashboard.png)

| Pipeline board | Edit conflict, resolved | Phone |
|---|---|---|
| <img src="docs/pipeline.png" width="380" alt="Kanban pipeline with deal cards per stage"> | <img src="docs/conflict.png" width="380" alt="Banner showing what a colleague changed, with merge buttons"> | <img src="docs/phone.png" width="260" alt="Dashboard and deal on a phone"> |

## What it does

- **Pipeline**: deals on a board by stage (Lead → Qualified → Proposal → Negotiation → Won / Lost), drag and drop with optimistic moves that roll back if the server refuses. Moving to *Lost* asks for a reason. On a phone each card has a stage picker; with a keyboard, `Alt + ←/→` moves the focused card. Filter by text or "only mine".
- **Deal drawer**: edit the deal, click through stages, log calls, meetings, emails, tasks and notes, see the full stage history.
- **Companies and contacts** with search and paging, a company page with its people and deals, **CSV import** (upsert by email, line-by-line errors) and export.
- **Tasks**: today, overdue, upcoming and done, yours or the whole team's.
- **Dashboard**: weighted forecast (open value × stage probability), open pipeline, won this month, 90-day win rate and days to win, revenue by month, a stage funnel with conversion, this quarter's leaderboard.
- **Team**: four roles, invite links, role changes and deactivation. **Audit log** of every change with before → after values, naming the record even after it was deleted.
- **Search everywhere** with `Ctrl K` / `⌘K`: companies, people and deals, best matches first.

## How it works

```
 browser ──── fetch (JSON, Bearer JWT) ───► FastAPI routers ──► asyncpg pool ──► PostgreSQL 16
    ▲                                         │  every request: BEGIN; SET LOCAL ROLE brio_app;          │ row-level security
    │                                         │  set_config('app.org_id', <from the token>)               │ on every tenant table
    └──── WebSocket /api/live ◄── hub ◄──────── LISTEN brio_events ◄── pg_notify(...) in the same transaction
```

- **Multi-tenancy in the database.** Every tenant table has a row-level security policy `org_id = current_org()`. Each request runs as the non-privileged `brio_app` role with the organisation taken from the verified token, so a forgotten filter returns *nothing*, never another company's data. Foreign keys skip RLS, so ids that come from the client (a deal's company, contact, owner) are checked against the caller's organisation before writing. A test signs up two organisations and proves neither can read, update, link to or receive live events about the other's records.
- **Live updates** with PostgreSQL `LISTEN/NOTIFY`: the event is sent in the same transaction as the change, so a rolled-back write never announces itself, and it works across several API processes. Events carry ids and short labels, not records; each screen refetches through the normal authorised endpoints. The WebSocket only delivers events of the caller's own organisation.
- **No lost updates.** Deals carry a `version`. A save with a stale version gets `409 Conflict` with the current deal; the UI shows what the other person changed and offers *use theirs* or *keep my edits and take the rest*, a field-by-field merge.
- **Auth**: 15-minute JWT access tokens and rotating refresh tokens stored as hashes. Reusing a refresh token that was already rotated (a stolen copy) revokes the whole family. Passwords are hashed with scrypt; login does the same work for unknown emails, so timing reveals nothing. Login and signup are rate-limited (`429` with `Retry-After`).
- **Roles** are enforced on the server: a rep edits only their own deals and can't give them away; managers handle any record and see the audit log; admins manage the team and settings but can't touch owners or create one; an organisation always keeps an active owner.
- **Audit log** is append-only: `UPDATE` and `DELETE` are revoked from the application role, so not even a bug in the API can rewrite history.
- **SQL does the reporting**: aggregates with `FILTER`, months from `generate_series` so empty months show as zero, the funnel from stage history. Search runs on `pg_trgm` trigram indexes and ranks hits by similarity.
- **CSV import** is defensive: size limit, header checks, per-line errors, upsert by email (`ON CONFLICT … RETURNING (xmax = 0)` tells inserts from updates), companies created on the fly. Export neutralises cells starting with `=`, `+`, `-`, `@` so a spreadsheet won't run them as formulas.
- **Migrations** are plain SQL files applied once each, under an advisory lock so two starting containers don't race.
- **Frontend**: React 19 + TypeScript, bundled with esbuild, no UI framework. One `Api` interface with two implementations: `httpApi` (silent token refresh, WebSocket with reconnect) and `demoApi`, which runs the same rules in the browser on `localStorage` and `BroadcastChannel`, which is what powers the GitHub Pages demo without a server.

## Run it

```bash
docker compose up --build
# http://localhost:8000  ·  owner@brio.demo / demo-password  (also manager@, sofia@, luca@)
# http://localhost:8000/docs  ·  interactive API documentation
```

Set `JWT_SECRET` to a long random string before using it for real, and `BRIO_SEED=0` to start without the demo organisation.

Without Docker: PostgreSQL 16, Python 3.12+ and Node 22.

```bash
cd backend
pip install -r requirements-dev.txt
export DATABASE_URL=postgresql://user:pass@localhost:5432/brio
python -m app.seed                      # optional demo data
uvicorn app.main:app --reload           # API on :8000, migrations run on start

cd ../web
npm install
npm run dev                             # http://localhost:5173, talks to :8000
npm run dev:demo                        # or: everything in the browser, no backend
```

## Tests

```bash
cd backend && pytest        # 34 tests against a real PostgreSQL: auth, tenancy isolation, roles, conflicts, CSV, live events
cd web && npm test          # 16 tests: helpers, CSV parser, the demo API's business rules
cd web && npm run e2e       # 14-step browser run: drag & drop, a conflict between two tabs, live updates, search, roles, keyboard and phone moves
```

CI runs ruff, the backend tests on PostgreSQL 16, typecheck, web tests and the build, then starts the whole `docker compose` stack and signs in through it.

## API

| | |
|---|---|
| `POST /api/auth/register` · `login` · `refresh` · `logout` · `accept-invite` · `GET /api/auth/me` | accounts and sessions |
| `GET/PATCH /api/org` · `GET /api/stages` · `GET/PATCH /api/members` · `GET/POST/DELETE /api/invites` | organisation and team |
| `GET/POST/PATCH/DELETE /api/companies`, `/api/contacts` · `GET /api/contacts.csv` · `POST /api/contacts/import` | records |
| `GET/POST/PATCH/DELETE /api/deals` · `POST /api/deals/{id}/move` | pipeline |
| `GET/POST/PATCH/DELETE /api/activities` · `GET /api/search` · `GET /api/reports/dashboard` · `GET /api/audit` | work and reports |
| `WS /api/live?token=…` | live events for your organisation |

Full schemas at `/docs` when the API is running.

## Layout

```
backend/app/
  migrations/   001_schema.sql, 002_security.sql (roles, RLS policies, audit grants)
  routers/      auth, team, records (companies, contacts, CSV), deals, work (activities, search, reports, audit)
  db.py         pool, migrations, tenant transactions, notify, audit
  deps.py       request context: user, role checks, cross-tenant reference checks
  realtime.py   LISTEN/NOTIFY → WebSocket hub
  seed.py       a year of an agency's sales
web/src/
  api/          types, http client, in-browser demo backend
  views/        Dashboard, Pipeline, DealDrawer, Records, Work, Login
```

MIT licence · built by [Davyd Velychko](https://dav1dushka.github.io)
