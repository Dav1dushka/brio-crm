"""Two organisations on one database must never see each other; roles limit what members can do."""

from conftest import invite, register


def test_other_organisation_sees_nothing(client):
    acme, globex = register(client, "Acme"), register(client, "Globex")
    company = acme.ok("post", "/api/companies", {"name": "Acme Secret Client"}, status=201)
    contact = acme.ok("post", "/api/contacts", {"first_name": "Secret", "company_id": company["id"]}, status=201)
    deal = acme.ok("post", "/api/deals", {"title": "Secret Deal", "value_cents": 100_00, "company_id": company["id"]}, status=201)

    assert globex.get(f"/api/companies/{company['id']}").status_code == 404
    assert globex.get(f"/api/contacts/{contact['id']}").status_code == 404
    assert globex.get(f"/api/deals/{deal['id']}").status_code == 404
    assert globex.patch(f"/api/companies/{company['id']}", {"name": "pwned"}).status_code == 404
    assert globex.ok("get", "/api/companies")["total"] == 0
    assert globex.ok("get", "/api/deals") == []
    assert globex.ok("get", "/api/search?q=Secret") == []
    assert all(e["entity_id"] not in (company["id"], deal["id"]) for e in globex.ok("get", "/api/audit"))
    assert acme.ok("get", f"/api/companies/{company['id']}")["name"] == "Acme Secret Client"


def test_cannot_link_to_another_organisations_records(client):
    # PostgreSQL checks foreign keys without row-level security, so the API checks references itself
    acme, globex = register(client, "Acme"), register(client, "Globex")
    company = acme.ok("post", "/api/companies", {"name": "Acme Client"}, status=201)
    r = globex.post("/api/deals", {"title": "Sneaky", "company_id": company["id"]})
    assert r.status_code == 422
    r = globex.post("/api/contacts", {"first_name": "Sneaky", "company_id": company["id"]})
    assert r.status_code == 422
    r = globex.post("/api/deals", {"title": "Sneaky", "owner_id": acme.user["id"]})
    assert r.status_code == 422


def test_same_email_can_be_a_contact_in_two_organisations(client):
    acme, globex = register(client, "Acme"), register(client, "Globex")
    body = {"first_name": "Shared", "email": "shared.person@example.com"}
    acme.ok("post", "/api/contacts", body, status=201)
    globex.ok("post", "/api/contacts", body, status=201)
    assert acme.post("/api/contacts", body).status_code == 409  # but unique inside one


def test_rep_limits(client, owner):
    rep = invite(owner, "rep", "Rep")
    company = owner.ok("post", "/api/companies", {"name": "Client"}, status=201)
    owners_deal = owner.ok("post", "/api/deals", {"title": "Owner's deal"}, status=201)
    reps_deal = rep.ok("post", "/api/deals", {"title": "Rep's deal"}, status=201)

    assert rep.delete(f"/api/companies/{company['id']}").status_code == 403
    assert rep.patch(f"/api/deals/{owners_deal['id']}", {"version": 1, "title": "mine now"}).status_code == 403
    assert rep.patch(f"/api/deals/{reps_deal['id']}", {"version": 1, "title": "Renamed"}).status_code == 200
    assert rep.post("/api/invites", {"email": "x@example.com", "role": "rep"}).status_code == 403
    assert rep.get("/api/audit").status_code == 403
    assert rep.patch(f"/api/deals/{reps_deal['id']}", {"version": 2, "owner_id": owner.user["id"]}).status_code == 403


def test_admin_cannot_create_owners_and_last_owner_stays(client, owner):
    admin = invite(owner, "admin", "Admin")
    rep = invite(owner, "rep", "Rep")
    assert admin.patch(f"/api/members/{rep.user['id']}", {"role": "manager"}).status_code == 200
    assert admin.patch(f"/api/members/{rep.user['id']}", {"role": "owner"}).status_code == 403
    assert admin.patch(f"/api/members/{owner.user['id']}", {"active": False}).status_code == 403
    assert owner.patch(f"/api/members/{owner.user['id']}", {"role": "admin"}).status_code == 409
    members = owner.ok("get", "/api/members")
    assert {m["role"] for m in members} == {"owner", "admin", "manager"}


def test_cannot_invite_an_existing_member(client, owner):
    assert owner.post("/api/invites", {"email": owner.user["email"], "role": "rep"}).status_code == 409
