// The in-browser demo follows the same rules as the FastAPI backend; these tests pin them down.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { resetStorage } from "./setup";
import { demoApi, resetDemo } from "../src/api/demo";
import { Api, ApiError } from "../src/api/types";

let api: Api;
beforeEach(() => { resetStorage(); resetDemo(); api = demoApi(); });

const as = (who: "owner" | "manager" | "sofia" | "luca") => api.login(`${who}@brio.demo`, "demo-password");
const rejects = async (p: Promise<unknown>, status: number) => {
  await assert.rejects(p, (e: unknown) => e instanceof ApiError && e.status === status);
};

test("the demo opens on the sign-in screen and rejects a wrong password", async () => {
  assert.equal(await api.restore(), null);
  await rejects(api.login("owner@brio.demo", "nope"), 401);
  const s = await as("owner");
  assert.equal(s.user.role, "owner");
  assert.equal(s.org.name, "Aurora Digital");
});

test("the seed tells a believable story", async () => {
  await as("owner");
  const d = await api.dashboard();
  assert.ok(d.kpi.open_deals >= 10, "an open pipeline worth looking at");
  assert.ok(d.kpi.won_this_month_cents > 0, "something was won this month");
  assert.ok(d.kpi.my_tasks_today > 0, "the owner has work today");
  assert.ok(d.leaders.some((l) => l.won_cents > 0), "somebody leads this quarter");
  const reached = d.funnel.map((f) => f.reached);
  assert.deepEqual([...reached].sort((a, b) => b - a), reached, "the funnel only narrows");
  const members = await api.members();
  assert.equal(new Set(members.map((m) => m.created_at.slice(0, 10))).size, members.length, "people joined on different days");
});

test("dashboard maths: forecast is value × stage probability", async () => {
  await as("owner");
  const [d, deals, stages] = await Promise.all([api.dashboard(), api.deals(), api.stages()]);
  const prob = new Map(stages.map((s) => [s.id, s]));
  const open = deals.filter((x) => prob.get(x.stage_id)!.kind === "open");
  assert.equal(d.kpi.open_value_cents, open.reduce((a, x) => a + x.value_cents, 0));
  assert.equal(d.kpi.forecast_cents, open.reduce((a, x) => a + Math.floor((x.value_cents * prob.get(x.stage_id)!.probability) / 100), 0));
});

test("optimistic locking: a stale version gets 409 with the current deal", async () => {
  await as("owner");
  const [deal] = await api.deals();
  const fresh = await api.updateDeal(deal.id, { version: deal.version, title: "Renamed by Elena" });
  assert.equal(fresh.version, deal.version + 1);
  await assert.rejects(api.updateDeal(deal.id, { version: deal.version, title: "Stale edit" }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.status === 409);
    assert.equal((e.current as { title: string }).title, "Renamed by Elena");
    return true;
  });
});

test("moving a deal to Lost records the reason and the history", async () => {
  await as("manager");
  const stages = await api.stages();
  const lost = stages.find((s) => s.kind === "lost")!;
  const deal = (await api.deals()).find((d) => stages.find((s) => s.id === d.stage_id)!.kind === "open")!;
  const moved = await api.moveDeal(deal.id, { version: deal.version, stage_id: lost.id, position: 0, lost_reason: "Too expensive" });
  assert.equal(moved.lost_reason, "Too expensive");
  assert.ok(moved.closed_at);
  const detail = await api.deal(deal.id);
  assert.equal(detail.history[0].to_stage, "Lost", "newest first, like the API");
});

test("roles: a rep edits only their own deals and can't manage the team", async () => {
  const s = await as("sofia");
  const deals = await api.deals();
  const theirs = deals.find((d) => d.owner_id && d.owner_id !== s.user.id)!;
  const mine = deals.find((d) => d.owner_id === s.user.id)!;
  await rejects(api.updateDeal(theirs.id, { version: theirs.version, title: "Not mine" }), 403);
  await api.updateDeal(mine.id, { version: mine.version, title: "Mine" });
  await rejects(api.updateDeal(mine.id, { version: mine.version + 1, owner_id: theirs.owner_id }), 403);
  await rejects(api.invite("new@brio.demo", "rep"), 403);
  await rejects(api.deleteDeal(mine.id), 403);
});

test("an admin can't promote anyone above themselves, and the last owner stays", async () => {
  const owner = await as("owner");
  await rejects(api.updateMember(owner.user.id, { active: false }), 409);
  const marco = (await api.members()).find((m) => m.email === "manager@brio.demo")!;
  await api.updateMember(marco.id, { role: "admin" });
  await as("manager");
  await rejects(api.updateMember(owner.user.id, { role: "rep" }), 403);
});

test("invites: the link signs the new colleague in with the invited role", async () => {
  await as("owner");
  const inv = await api.invite("nadia@brio.demo", "manager");
  assert.ok(inv.token);
  await rejects(api.invite("sofia@brio.demo", "rep"), 409);
  await api.logout();
  const s = await api.acceptInvite(inv.token!, "Nadia Kovalenko", "a-long-password");
  assert.equal(s.user.role, "manager");
  await rejects(api.acceptInvite(inv.token!, "Again", "a-long-password"), 410);
});

test("CSV import upserts by email and reports bad lines", async () => {
  await as("owner");
  const before = (await api.contacts("", 0)).total;
  const res = await api.importContacts("first_name,last_name,email,company\nIrene,Hansen,irene@new.example,Helios Solar\n,NoFirst,x@y.example,\nIrene,Hansen-Lund,IRENE@new.example,\n");
  assert.equal(res.created, 1);
  assert.equal(res.updated, 1);
  assert.deepEqual(res.errors.map((e) => e.line), [3]);
  assert.equal((await api.contacts("", 0)).total, before + 1);
  assert.equal((await api.contacts("irene@new", 0)).items[0].last_name, "Hansen-Lund");
});

test("search finds deals, companies and people", async () => {
  await as("owner");
  const hits = await api.search("kyiv");
  assert.ok(hits.some((h) => h.type === "company" && /Kyiv Coffee Lab/.test(h.title)));
});

test("audit entries name their record, even after it is deleted", async () => {
  await as("owner");
  const stages = await api.stages();
  const deal = await api.createDeal({ title: "Kiosk app", value_cents: 500_000 });
  await api.moveDeal(deal.id, { version: deal.version, stage_id: stages[2].id, position: 0 });
  const [moved] = await api.audit(deal.id);
  assert.equal(moved.action, "moved");
  assert.equal(moved.label, "Kiosk app");
  assert.deepEqual(moved.changes, { stage: [stages[0].name, stages[2].name] });
  await api.deleteDeal(deal.id);
  assert.ok((await api.audit(deal.id)).every((e) => e.label === "Kiosk app"));
});
