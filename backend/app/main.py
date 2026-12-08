"""Brio CRM API.

FastAPI on PostgreSQL. Open http://localhost:8000/docs for the interactive API documentation.
"""

import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from . import db
from .config import settings
from .realtime import hub
from .realtime import router as live_router
from .routers import auth, deals, records, team, work


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.pool = await db.create_pool(settings.database_url)
    await db.migrate(app.state.pool)
    await hub.start(settings.database_url)
    try:
        yield
    finally:
        await hub.stop()
        await app.state.pool.close()


app = FastAPI(
    title="Brio CRM",
    version="1.0.0",
    description="Multi-tenant CRM: companies, contacts, a deal pipeline, activities and reports, with live updates.",
    lifespan=lifespan,
)
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_methods=["*"], allow_headers=["authorization", "content-type"])

for r in (auth.router, team.router, records.router, deals.router, work.router, live_router):
    app.include_router(r)


@app.get("/api/health", tags=["meta"])
async def health():
    async with db.system(app.state.pool) as conn:
        await conn.fetchval("SELECT 1")
    return {"ok": True}


# in Docker the built React app is served by the same process: one url, no CORS
if settings.web_dir and os.path.isdir(settings.web_dir):
    app.mount("/", StaticFiles(directory=settings.web_dir, html=True), name="web")
