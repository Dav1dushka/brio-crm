"""Companies, contacts, CSV, deals and the board, activities, search, reports, audit, live events."""

from conftest import invite, register


def test_companies_search_and_paging(owner):
    for name in ["Helios Solar", "Helix Labs", "Nordlicht", "100% Pure"]:
        owner.ok("post", "/api/companies", {"name": name, "city": "Milan"}, status=201)
    page = owner.ok("get", "/api/companies?q=hel&limit=1")
    assert page["total"] == 2 and len(page["items"]) == 1
    assert owner.ok("get", "/api/companies?q=100%25")["total"] == 1  # % is taken literally, not as a wildcard
    assert owner.ok("get", "/api/companies?q=%25")["total"] == 1


def test_company_page_shows_contacts_and_deals(owner):
    co = owner.ok("post", "/api/companies", {"name": "Bottega"}, status=201)
    owner.ok("post", "/api/contacts", {"first_name": "Anna", "last_name": "Ferri", "company_id": co["id"]}, status=201)
    owner.ok("post", "/api/deals", {"title": "Shop", "value_cents": 500_00, "company_id": co["id"]}, status=201)
    page = owner.ok("get", f"/api/companies/{co['id']}")
    assert [c["first_name"] for c in page["contacts"]] == ["Anna"]
    assert [d["title"] for d in page["deals"]] == ["Shop"]
    listed = owner.ok("get", "/api/companies")["items"][0]
    assert listed["contacts"] == 1 and listed["open_value_cents"] == 500_00


def test_contact_patch_can_clear_a_field(owner):
    co = owner.ok("post", "/api/companies", {"name": "X"}, status=201)
    ct = owner.ok("post", "/api/contacts", {"first_name": "Jo", "company_id": co["id"], "phone": "123"}, status=201)
    updated = owner.ok("patch", f"/api/contacts/{ct['id']}", {"company_id": None, "phone": None})
    assert updated["company_id"] is None and updated["phone"] is None


def test_csv_import_creates_updates_and_reports_errors(owner):
    owner.ok("post", "/api/contacts", {"first_name": "Old", "email": "anna@bottega.example"}, status=201)
    csv_text = (
        "first_name,last_name,email,company,title\n"
        "Anna,Ferri,ANNA@bottega.example,Bottega Verde,CEO\n"  # existing email (any case): updated
        "Paolo,Greco,paolo@bottega.example,Bottega Verde,\n"  # new, same new company
        ",Nobody,nobody@example.com,,\n"  # no first name: error
        "Bad,Email,not-an-email,,\n"  # bad email: error
    )
    r = owner.post("/api/contacts/import", content=csv_text.encode(), headers={"Content-Type": "text/csv"})
    assert r.status_code == 200, r.text
    result = r.json()
    assert (result["created"], result["updated"]) == (1, 1)
    assert [e["line"] for e in result["errors"]] == [4, 5]
    companies = owner.ok("get", "/api/companies?q=Bottega")
    assert companies["total"] == 1  # created once, reused for the second row
    anna = owner.ok("get", "/api/contacts?q=anna")["items"][0]
    assert anna["first_name"] == "Anna" and anna["company"] == "Bottega Verde"


def test_csv_export_neutralises_formulas(owner):
    owner.ok("post", "/api/contacts", {"first_name": '=HYPERLINK("http://evil")', "last_name": "X"}, status=201)
    r = owner.get("/api/contacts.csv")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert "'=HYPERLINK" in r.text


def test_deal_lifecycle_history_and_closing(owner, stages):
    deal = owner.ok("post", "/api/deals", {"title": "Booking system", "value_cents": 12_000_00}, status=201)
    assert deal["stage"] == "Lead" and deal["version"] == 1 and deal["closed_at"] is None
    moved = owner.ok("post", f"/api/deals/{deal['id']}/move", {"version": 1, "stage_id": stages["Proposal"]["id"], "position": 5})
    assert moved["stage"] == "Proposal" and moved["version"] == 2
    won = owner.ok("post", f"/api/deals/{deal['id']}/move", {"version": 2, "stage_id": stages["Won"]["id"], "position": 0})
    assert won["closed_at"] is not None
    reopened = owner.ok("post", f"/api/deals/{deal['id']}/move", {"version": 3, "stage_id": stages["Negotiation"]["id"], "position": 0})
    assert reopened["closed_at"] is None
    full = owner.ok("get", f"/api/deals/{deal['id']}")
    assert [h["to_stage"] for h in full["history"]] == ["Negotiation", "Won", "Proposal", "Lead"]


def test_lost_deal_keeps_reason(owner, stages):
    deal = owner.ok("post", "/api/deals", {"title": "Lost one"}, status=201)
    lost = owner.ok(
        "post", f"/api/deals/{deal['id']}/move", {"version": 1, "stage_id": stages["Lost"]["id"], "position": 0, "lost_reason": "Too expensive"}
    )
    assert lost["lost_reason"] == "Too expensive" and lost["closed_at"]


def test_concurrent_edit_is_detected(client, owner):
    manager = invite(owner, "manager", "Manager")
    deal = owner.ok("post", "/api/deals", {"title": "Website", "value_cents": 100}, status=201)
    owner.ok("patch", f"/api/deals/{deal['id']}", {"version": 1, "value_cents": 200})
    # the manager still has version 1 open in their browser
    r = manager.patch(f"/api/deals/{deal['id']}", {"version": 1, "title": "Website v2"})
    assert r.status_code == 409
    detail = r.json()["detail"]
    assert detail["current"]["value_cents"] == 200 and detail["current"]["version"] == 2
    assert manager.patch(f"/api/deals/{deal['id']}", {"version": 2, "title": "Website v2"}).status_code == 200


def test_board_lists_open_and_recently_closed(owner, stages):
    a = owner.ok("post", "/api/deals", {"title": "Open"}, status=201)
    b = owner.ok("post", "/api/deals", {"title": "Won"}, status=201)
    owner.ok("post", f"/api/deals/{b['id']}/move", {"version": 1, "stage_id": stages["Won"]["id"], "position": 0})
    titles = {d["title"] for d in owner.ok("get", "/api/deals")}
    assert titles == {"Open", "Won"}
    assert [d["id"] for d in owner.ok("get", "/api/deals?q=ope")] == [a["id"]]


def test_activities_filters_and_completion(owner):
    deal = owner.ok("post", "/api/deals", {"title": "Deal"}, status=201)
    from datetime import UTC, datetime, timedelta

    today = datetime.now(UTC).replace(hour=12, minute=0, second=0, microsecond=0)
    call = owner.ok(
        "post", "/api/activities", {"kind": "call", "subject": "Call Anna", "due_at": today.isoformat(), "deal_id": deal["id"]}, status=201
    )
    owner.ok("post", "/api/activities", {"kind": "task", "subject": "Old task", "due_at": (today - timedelta(days=3)).isoformat()}, status=201)
    note = owner.ok("post", "/api/activities", {"kind": "note", "subject": "Likes blue", "deal_id": deal["id"]}, status=201)
    assert note["done_at"] is not None  # a note is done the moment it's written
    assert [a["subject"] for a in owner.ok("get", "/api/activities?when=overdue&mine=true")] == ["Old task"]
    done = owner.ok("patch", f"/api/activities/{call['id']}", {"done": True})
    assert done["done_at"] is not None
    assert {a["subject"] for a in owner.ok("get", f"/api/deals/{deal['id']}")["activities"]} == {"Call Anna", "Likes blue"}


def test_search_across_entities(owner):
    co = owner.ok("post", "/api/companies", {"name": "Vela Yachting"}, status=201)
    owner.ok("post", "/api/contacts", {"first_name": "Velina", "last_name": "Rossi"}, status=201)
    owner.ok("post", "/api/deals", {"title": "Vela website", "company_id": co["id"]}, status=201)
    found = owner.ok("get", "/api/search?q=vel")
    assert {r["type"] for r in found} == {"company", "contact", "deal"}


def test_dashboard_numbers(owner, stages):
    for title, value, stage in [("A", 1000_00, "Proposal"), ("B", 2000_00, "Negotiation"), ("C", 500_00, "Won"), ("D", 700_00, "Lost")]:
        d = owner.ok("post", "/api/deals", {"title": title, "value_cents": value}, status=201)
        owner.ok("post", f"/api/deals/{d['id']}/move", {"version": 1, "stage_id": stages[stage]["id"], "position": 0})
    report = owner.ok("get", "/api/reports/dashboard")
    kpi = report["kpi"]
    assert kpi["open_value_cents"] == 3000_00
    assert kpi["forecast_cents"] == 1000_00 * 50 // 100 + 2000_00 * 75 // 100
    assert kpi["won_this_month_cents"] == 500_00
    assert kpi["win_rate"] == 0.5
    assert len(report["months"]) == 12 and report["months"][-1]["won_cents"] == 500_00
    by_stage = {s["name"]: s for s in report["pipeline"]}
    assert by_stage["Negotiation"]["deals"] == 1 and by_stage["Negotiation"]["value_cents"] == 2000_00
    funnel = {f["name"]: f["reached"] for f in report["funnel"]}
    assert funnel["Lead"] == 4 and funnel["Won"] == 1


def test_audit_log_records_who_changed_what(owner):
    co = owner.ok("post", "/api/companies", {"name": "Before"}, status=201)
    owner.ok("patch", f"/api/companies/{co['id']}", {"name": "After"})
    entries = owner.ok("get", f"/api/audit?entity_id={co['id']}")
    assert [e["action"] for e in entries] == ["updated", "created"]
    assert entries[0]["changes"] == {"name": ["Before", "After"]}
    assert entries[0]["user_name"] == owner.user["name"]
    assert entries[0]["label"] == "After", "entries name the record they are about"


def test_audit_log_reads_like_a_story(owner, stages):
    deal = owner.ok("post", "/api/deals", {"title": "Mobile app", "value_cents": 9_000_00}, status=201)
    owner.ok("post", f"/api/deals/{deal['id']}/move", {"version": 1, "stage_id": stages["Proposal"]["id"], "position": 0})
    moved = owner.ok("get", f"/api/audit?entity_id={deal['id']}")[0]
    assert moved["action"] == "moved" and moved["changes"] == {"stage": ["Lead", "Proposal"]}, "stage names, not ids"
    assert moved["label"] == "Mobile app"
    owner.ok("delete", f"/api/deals/{deal['id']}", status=204)
    gone = owner.ok("get", f"/api/audit?entity_id={deal['id']}")
    assert {e["label"] for e in gone} == {"Mobile app"}, "a deleted record keeps its name in the log"


def test_live_events_reach_only_the_same_organisation(client):
    acme, globex = register(client, "Acme"), register(client, "Globex")
    with (
        client.websocket_connect(f"/api/live?token={acme.tokens['access_token']}") as acme_ws,
        client.websocket_connect(f"/api/live?token={globex.tokens['access_token']}") as globex_ws,
    ):
        assert acme_ws.receive_json()["type"] == "hello"
        assert globex_ws.receive_json()["type"] == "hello"
        acme.ok("post", "/api/deals", {"title": "Acme only"}, status=201)
        globex.ok("post", "/api/deals", {"title": "Globex only"}, status=201)
        acme_event = acme_ws.receive_json()
        globex_event = globex_ws.receive_json()
        assert (acme_event["type"], acme_event["title"], acme_event["by"]) == ("deal.created", "Acme only", "Acme Owner")
        # globex's first event is its own: acme's never reached it
        assert globex_event["title"] == "Globex only"


def test_live_rejects_bad_token(client):
    import pytest
    from starlette.websockets import WebSocketDisconnect

    with pytest.raises(WebSocketDisconnect), client.websocket_connect("/api/live?token=nonsense") as ws:
        ws.receive_json()


def test_rate_limiter_window():
    from fastapi import HTTPException

    from app.ratelimit import RateLimiter

    now = [0.0]
    limiter = RateLimiter(clock=lambda: now[0], enabled=True)
    limiter.hit("k", 2, 10)
    limiter.hit("k", 2, 10)
    try:
        limiter.hit("k", 2, 10)
        raise AssertionError("the third attempt should be refused")
    except HTTPException as e:
        assert e.status_code == 429 and e.headers["Retry-After"] == "11"
    now[0] = 10.5
    limiter.hit("k", 2, 10)


def test_org_settings_admin_only(client, owner):
    rep = invite(owner, "rep")
    assert rep.patch("/api/org", {"name": "Hacked"}).status_code == 403
    assert owner.ok("patch", "/api/org", {"name": "Renamed", "currency": "USD"})["currency"] == "USD"
    assert owner.patch("/api/org", {"currency": "dollars"}).status_code == 422


def test_seed_builds_a_believable_org(client):
    import uuid

    from conftest import Account

    from app.seed import seed

    async def run():
        return await seed(client.app.state.pool, "Seed Test Org", email_domain=f"{uuid.uuid4().hex[:8]}.example")

    result = client.portal.call(run)  # on the app's own event loop, where its connection pool lives
    r = client.post("/api/auth/login", json={"email": result["login"], "password": result["password"]})
    assert r.status_code == 200, r.text
    acc = Account(client, r.json())
    report = acc.ok("get", "/api/reports/dashboard")
    assert report["kpi"]["open_deals"] > 5
    assert sum(m["won_cents"] for m in report["months"]) > 0
    assert report["kpi"]["won_this_month_cents"] > 0, "a few fresh wins so the month is never empty"
    assert report["kpi"]["my_tasks_today"] > 0, "everyone has something on today's list"
    reached = [f["reached"] for f in report["funnel"]]
    assert reached == sorted(reached, reverse=True), "the funnel only narrows"
    members = acc.ok("get", "/api/members")
    assert len(members) == 4
    assert len({m["created_at"][:10] for m in members}) == 4, "people joined on different days"
