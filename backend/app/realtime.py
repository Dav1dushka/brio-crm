"""Live updates. Each API instance LISTENs on one PostgreSQL channel; every committed change is
NOTIFYed there (see db.notify) and forwarded to the WebSockets of the organisation it belongs to.
Because the fan-out goes through PostgreSQL, it works the same with one API instance or ten."""

import asyncio
import json
from collections import defaultdict
from uuid import UUID

import asyncpg
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from .deps import user_from_token

router = APIRouter()


class Hub:
    def __init__(self) -> None:
        self.rooms: dict[UUID, set[WebSocket]] = defaultdict(set)
        self.conn: asyncpg.Connection | None = None
        self._tasks: set[asyncio.Task] = set()  # keep sends referenced until they finish

    async def start(self, dsn: str) -> None:
        self.conn = await asyncpg.connect(dsn)
        await self.conn.add_listener("brio_events", self._on_event)

    async def stop(self) -> None:
        if self.conn:
            await self.conn.close()

    def _on_event(self, _conn, _pid, _channel, payload: str) -> None:
        event = json.loads(payload)
        org = UUID(event.pop("org_id"))
        for ws in list(self.rooms.get(org, ())):
            task = asyncio.create_task(self._send(org, ws, event))
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)

    async def _send(self, org: UUID, ws: WebSocket, event: dict) -> None:
        try:
            await asyncio.wait_for(ws.send_json(event), timeout=5)
        except Exception:  # a dead or stuck browser must not hold up the others
            self.rooms[org].discard(ws)

    def online(self, org: UUID) -> int:
        return len(self.rooms.get(org, ()))


hub = Hub()


@router.websocket("/api/live")
async def live(ws: WebSocket, token: str = ""):
    # browsers can't set headers on a WebSocket, so the access token comes as ?token=
    try:
        c = await user_from_token(ws.app.state.pool, token)
    except Exception:
        await ws.close(code=4401)
        return
    await ws.accept()
    hub.rooms[c.org_id].add(ws)
    await ws.send_json({"type": "hello", "online": hub.online(c.org_id)})
    try:
        while True:
            message = await ws.receive_text()
            if message == "ping":
                await ws.send_text("pong")
    except WebSocketDisconnect:
        pass
    finally:
        hub.rooms[c.org_id].discard(ws)
