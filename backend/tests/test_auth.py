from conftest import PASSWORD, email, invite, register


def test_register_creates_org_owner_and_default_pipeline(client):
    acc = register(client, "Globex")
    me = acc.ok("get", "/api/auth/me")
    assert me["org"]["name"] == "Globex"
    assert me["user"]["role"] == "owner"
    names = [s["name"] for s in acc.ok("get", "/api/stages")]
    assert names == ["Lead", "Qualified", "Proposal", "Negotiation", "Won", "Lost"]


def test_email_is_unique_and_case_insensitive(client):
    address = email()
    body = {"org_name": "A", "name": "A", "email": address, "password": PASSWORD}
    assert client.post("/api/auth/register", json=body).status_code == 201
    assert client.post("/api/auth/register", json={**body, "email": address.upper()}).status_code == 409


def test_login_does_not_reveal_which_emails_exist(client, owner):
    wrong_password = client.post("/api/auth/login", json={"email": owner.user["email"], "password": "nope-nope"})
    unknown_email = client.post("/api/auth/login", json={"email": email(), "password": "nope-nope"})
    assert wrong_password.status_code == unknown_email.status_code == 401
    assert wrong_password.json() == unknown_email.json()
    ok = client.post("/api/auth/login", json={"email": owner.user["email"], "password": PASSWORD})
    assert ok.status_code == 200 and ok.json()["access_token"]


def test_weak_input_is_rejected(client):
    r = client.post("/api/auth/register", json={"org_name": "A", "name": "A", "email": "not-an-email", "password": "short"})
    assert r.status_code == 422


def test_requests_need_a_valid_token(client):
    assert client.get("/api/companies").status_code == 401
    assert client.get("/api/companies", headers={"Authorization": "Bearer nonsense"}).status_code == 401


def test_refresh_rotates_and_detects_reuse(client, owner):
    first = owner.tokens["refresh_token"]
    r = client.post("/api/auth/refresh", json={"refresh_token": first})
    assert r.status_code == 200
    second = r.json()["refresh_token"]
    assert second != first
    # someone replays the old token: refused, and the whole chain is revoked
    assert client.post("/api/auth/refresh", json={"refresh_token": first}).status_code == 401
    assert client.post("/api/auth/refresh", json={"refresh_token": second}).status_code == 401


def test_logout_revokes_refresh_token(client, owner):
    token = owner.tokens["refresh_token"]
    assert client.post("/api/auth/logout", json={"refresh_token": token}).status_code == 204
    assert client.post("/api/auth/refresh", json={"refresh_token": token}).status_code == 401


def test_invite_is_single_use(client, owner):
    inv = owner.ok("post", "/api/invites", {"email": email(), "role": "rep"}, status=201)
    body = {"token": inv["token"], "name": "New rep", "password": PASSWORD}
    first = client.post("/api/auth/accept-invite", json=body)
    assert first.status_code == 201 and first.json()["user"]["role"] == "rep"
    assert client.post("/api/auth/accept-invite", json=body).status_code == 410


def test_deactivated_member_is_locked_out_at_once(client, owner):
    rep = invite(owner, "rep")
    assert rep.get("/api/companies").status_code == 200
    owner.ok("patch", f"/api/members/{rep.user['id']}", {"active": False})
    assert rep.get("/api/companies").status_code == 401  # even with an unexpired access token
    assert client.post("/api/auth/refresh", json={"refresh_token": rep.tokens["refresh_token"]}).status_code == 401
