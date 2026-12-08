"""Tests run against a real PostgreSQL (CI starts one; locally: docker compose up db).
Each test signs up its own organisation, so tests are isolated by the very tenancy they check."""

import os
import uuid

os.environ.setdefault("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/brio_test")
os.environ["RATE_LIMITS"] = "off"
os.environ["JWT_SECRET"] = "test-secret-that-is-long-enough-for-hs256-0123456789"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

PASSWORD = "correct horse battery"


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:  # runs the lifespan: pool, migrations, live listener
        yield c


class Account:
    """A signed-in user, with request helpers that send their token."""

    def __init__(self, client: TestClient, tokens: dict):
        self.client = client
        self.tokens = tokens
        self.user = tokens["user"]
        self.headers = {"Authorization": f"Bearer {tokens['access_token']}"}

    def get(self, url, **kw):
        return self.client.get(url, headers=self.headers, **kw)

    def post(self, url, json=None, **kw):
        return self.client.post(url, json=json, headers={**self.headers, **kw.pop("headers", {})}, **kw)

    def patch(self, url, json=None):
        return self.client.patch(url, json=json, headers=self.headers)

    def delete(self, url):
        return self.client.delete(url, headers=self.headers)

    def ok(self, method: str, url: str, json=None, status=200):
        r = getattr(self, method)(url, json) if method in ("post", "patch") else getattr(self, method)(url)
        assert r.status_code == status, f"{method.upper()} {url} -> {r.status_code}: {r.text}"
        return r.json() if r.content else None


def email() -> str:
    return f"{uuid.uuid4().hex[:12]}@test.example"


def register(client: TestClient, org: str = "Acme") -> Account:
    r = client.post("/api/auth/register", json={"org_name": org, "name": f"{org} Owner", "email": email(), "password": PASSWORD})
    assert r.status_code == 201, r.text
    return Account(client, r.json())


def invite(owner: Account, role: str, name: str = "Colleague") -> Account:
    address = email()
    inv = owner.ok("post", "/api/invites", {"email": address, "role": role}, status=201)
    r = owner.client.post("/api/auth/accept-invite", json={"token": inv["token"], "name": name, "password": PASSWORD})
    assert r.status_code == 201, r.text
    return Account(owner.client, r.json())


@pytest.fixture()
def owner(client) -> Account:
    return register(client)


@pytest.fixture()
def stages(owner) -> dict[str, dict]:
    return {s["name"]: s for s in owner.ok("get", "/api/stages")}
