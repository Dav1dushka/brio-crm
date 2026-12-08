import {
  Activity, ActivityPatch, Api, ApiError, AuditEntry, Company, Contact, Dashboard, Deal, DealDetail, Invite, LiveEvent, Member,
  NewActivity, NewCompany, NewContact, NewDeal, Org, Role, ROLE_RANK, SearchHit, Session, Stage, StageChange, StageKind, When,
} from "./types";

/**
 * The whole API re-implemented in the browser, for the live demo on GitHub Pages: same rules as the
 * FastAPI server (roles, optimistic locking, stage history, audit, reports), data in localStorage.
 * Two simulated colleagues keep working while you look around, so live updates have something to show.
 */

const KEY = "brio-demo-v2";
const PASSWORD = "demo-password";

interface UserRow { id: string; name: string; email: string; role: Role; active: boolean; created_at: string }
interface DealRow {
  id: string; title: string; value_cents: number; stage_id: string; position: number; company_id: string | null; contact_id: string | null;
  owner_id: string | null; expected_close: string | null; closed_at: string | null; lost_reason: string | null; version: number;
  created_at: string; updated_at: string;
}
interface ActivityRow extends Omit<Activity, "deal" | "contact" | "company" | "assignee"> { created_by: string }
interface State {
  org: Org; users: UserRow[]; stages: Stage[]; companies: Company[]; contacts: Contact[]; deals: DealRow[];
  history: (StageChange & { deal_id: string; to_id: string })[]; activities: ActivityRow[]; audit: AuditEntry[];
  invites: (Invite & { token: string; accepted: boolean })[]; me: string | null; nextAudit: number;
}

const now = () => new Date();
const iso = (d: Date) => d.toISOString();
const days = (n: number) => n * 86_400_000;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(16).slice(2) + Date.now().toString(16));
const pause = (ms = 90) => new Promise((r) => setTimeout(r, ms));
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

function rng(seed: number) {
  return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
}

const TEAM: [string, string, Role][] = [
  ["Elena Rossi", "owner@brio.demo", "owner"], ["Marco Bianchi", "manager@brio.demo", "manager"],
  ["Sofia Conti", "sofia@brio.demo", "rep"], ["Luca Moretti", "luca@brio.demo", "rep"],
];
const STAGES: [string, number, StageKind][] = [
  ["Lead", 10, "open"], ["Qualified", 25, "open"], ["Proposal", 50, "open"], ["Negotiation", 75, "open"], ["Won", 100, "won"], ["Lost", 0, "lost"],
];
const COMPANIES: [string, string, string, string][] = [
  ["Bottega Verde Foods", "bottegaverde.example", "Food & drink", "Milan"], ["Nordlicht Logistik", "nordlicht.example", "Logistics", "Hamburg"],
  ["Kyiv Coffee Lab", "kyivcoffee.example", "Food & drink", "Kyiv"], ["Atelier Lumière", "atelier-lumiere.example", "Design", "Lyon"],
  ["Porto Bike Rentals", "portobike.example", "Travel", "Porto"], ["Helios Solar", "helios-solar.example", "Energy", "Valencia"],
  ["Vela Yachting", "velayachting.example", "Travel", "Genoa"], ["Brightside Dental", "brightside.example", "Health", "Dublin"],
  ["Fjord Fitness", "fjordfitness.example", "Health", "Oslo"], ["Mosaic Architects", "mosaic-arch.example", "Design", "Barcelona"],
  ["Tatra Outdoor", "tatra.example", "Retail", "Kraków"], ["Oliva Hotels", "olivahotels.example", "Hospitality", "Naples"],
];
const FIRST = ["Anna", "Paolo", "Giulia", "Jonas", "Olena", "Claire", "Mateus", "Irene", "Ole", "Nuria", "Piotr", "Chiara", "Taras", "Léa"];
const LAST = ["Ferri", "Schmidt", "Kovalenko", "Martin", "Silva", "Garcia", "Hansen", "Nowak", "Greco", "Dubois", "Lindqvist", "Romano"];
const DEAL_NAMES = ["Website redesign", "Online shop", "Booking system", "Mobile app", "Loyalty programme", "SEO audit", "CRM integration",
  "Analytics dashboard", "Brand refresh", "Support retainer", "Newsletter automation", "Payment integration"];

function emptyOrg(name: string, owner: [string, string]): State {
  const t = iso(now());
  const ownerRow: UserRow = { id: uid(), name: owner[0], email: owner[1], role: "owner", active: true, created_at: t };
  return {
    org: { id: uid(), name, currency: "EUR", created_at: t }, users: [ownerRow],
    stages: STAGES.map(([n, p, k], i) => ({ id: uid(), name: n, position: i, probability: p, kind: k })),
    companies: [], contacts: [], deals: [], history: [], activities: [], audit: [], invites: [], me: ownerRow.id, nextAudit: 1,
  };
}

const JOINED_DAYS_AGO = [420, 380, 250, 120];
const LOST_REASONS = ["Too expensive", "Chose a competitor", "Project postponed", "No budget this year"];
const OPEN_TASKS: [Activity["kind"], string][] = [["call", "Follow-up call"], ["meeting", "Demo meeting"], ["email", "Send proposal"], ["task", "Prepare quote"]];
const DONE_TASKS: [Activity["kind"], string][] = [["call", "Discovery call"], ["meeting", "Kick-off meeting"], ["email", "Sent the proposal"]];
const TODAY_TASKS: [Activity["kind"], string][] = [["call", "Call back about the quote"], ["email", "Send the case studies"]];

/** The same story as backend/app/seed.py: a year of an agency's sales. */
function seed(): State {
  const r = rng(7);
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
  const weighted = <T,>(xs: T[], ws: number[]) => {
    let x = r() * ws.reduce((t, w) => t + w, 0);
    for (let i = 0; i < xs.length; i++) if ((x -= ws[i]) < 0) return xs[i];
    return xs[xs.length - 1];
  };
  const sample = <T,>(xs: T[], n: number) => [...xs].sort(() => r() - 0.5).slice(0, n);
  const ago = (d: number, h = 0) => new Date(Date.now() - days(d) - h * 3_600_000);
  const s = emptyOrg("Aurora Digital", [TEAM[0][0], TEAM[0][1]]);
  s.org.created_at = iso(ago(JOINED_DAYS_AGO[0]));
  s.users[0].created_at = s.org.created_at;
  TEAM.slice(1).forEach(([name, email, role], i) => s.users.push({ id: uid(), name, email, role, active: true, created_at: iso(ago(JOINED_DAYS_AGO[i + 1])) }));
  const users = s.users.map((u) => u.id);
  const contactsByCompany: [string, string][] = [];
  for (const [name, domain, industry, city] of COMPANIES) {
    const company: Company = { id: uid(), name, domain, industry, city, owner_id: pick(users), created_at: iso(ago(int(30, 400))) };
    s.companies.push(company);
    for (let i = int(1, 3); i > 0; i--) {
      const first = pick(FIRST), last = pick(LAST);
      const c: Contact = {
        id: uid(), first_name: first, last_name: last, email: `${first.toLowerCase()}.${last.toLowerCase()}${int(1, 99)}@${domain}`,
        phone: `+39 3${int(10, 99)} ${int(100, 999)} ${int(1000, 9999)}`, title: pick(["CEO", "Marketing lead", "Head of IT", "Operations", "Founder"]),
        company_id: company.id, owner_id: pick(users), created_at: company.created_at, updated_at: company.created_at,
      };
      s.contacts.push(c);
      contactsByCompany.push([company.id, c.id]);
    }
  }
  const openDeals: DealRow[] = [];
  const recentLog: { at: number; by: string; id: string; action: string; changes: Record<string, unknown> }[] = []; // the team's last two weeks
  const addActivity = (deal: DealRow, kind: Activity["kind"], subject: string, due: Date, done: boolean) => s.activities.push({
    id: uid(), kind, subject, body: "", due_at: iso(due), done_at: done ? iso(due) : null, created_at: deal.created_at,
    deal_id: deal.id, contact_id: deal.contact_id, company_id: null, assignee_id: deal.owner_id, created_by: deal.owner_id!,
  });
  for (let i = 0; i < 64; i++) {
    const [companyId, contactId] = pick(contactsByCompany);
    // recent deals are mostly still open; older ones were won or lost, and lost ones drop out at any stage
    const recent = r() < 0.42;
    let created = recent ? ago(int(2, 75)) : ago(int(76, 365));
    let target = recent ? weighted([0, 1, 2, 3, 4, 5], [3, 3, 3, 3, 1, 1]) : weighted([4, 5, 3], [6, 4, 1]);
    let path = target === 5 ? [...Array(int(0, 3) + 1).keys(), 5] : target === 4 ? [0, 1, 2, 3, 4] : [...Array(target + 1).keys()];
    let kind = s.stages[target].kind;
    let closed: Date | null = null;
    if (kind !== "open") {
      const t = recent ? ago(int(0, 12), int(2, 20)).getTime() : created.getTime() + days(int(7, 45));
      closed = new Date(Math.max(Math.min(t, Date.now() - 2 * 3_600_000), created.getTime() + days(1)));
    }
    let owner = pick(users);
    if (i < users.length + 2) { // a few fresh wins, so this month and this quarter are never empty
      owner = users[i % users.length];
      target = 4;
      path = [0, 1, 2, 3, 4];
      kind = "won";
      closed = new Date(Date.now() - days([0, Math.min(3, new Date().getDate() - 1), 12, 20, 33, 45][i]) - 2 * 3_600_000);
      created = new Date(closed.getTime() - days(int(14, 50)));
    }
    const deal: DealRow = {
      id: uid(), title: pick(DEAL_NAMES), value_cents: pick([2, 3, 5, 8, 12, 15, 20, 30, 45]) * 100_000 + int(0, 9) * 10_000,
      stage_id: s.stages[target].id, position: i * 1000, company_id: companyId, contact_id: contactId, owner_id: owner,
      expected_close: iso(new Date(created.getTime() + days(int(20, 90)))).slice(0, 10), closed_at: closed ? iso(closed) : null,
      lost_reason: kind === "lost" ? pick(LOST_REASONS) : null, version: 1, created_at: iso(created), updated_at: iso(closed ?? created),
    };
    s.deals.push(deal);
    if (Date.now() - created.getTime() < days(14)) recentLog.push({ at: created.getTime(), by: s.users.find((u) => u.id === owner)!.name, id: deal.id, action: "created", changes: { title: deal.title } });
    const end = (closed ?? now()).getTime();
    const step = (end - created.getTime()) / path.length;
    const by = s.users.find((u) => u.id === owner)!.name;
    let prev: Stage | null = null;
    path.forEach((st, n) => {
      const stage = s.stages[st];
      const at = closed && st === target ? closed.getTime() : created.getTime() + step * n;
      s.history.push({ deal_id: deal.id, to_id: stage.id, changed_at: iso(new Date(Math.min(at, Date.now()))), from_stage: prev?.name ?? null, to_stage: stage.name, by });
      if (prev && Date.now() - at < days(14)) recentLog.push({ at: Math.min(at, Date.now()), by, id: deal.id, action: "moved", changes: { stage: [prev.name, stage.name] } });
      prev = stage;
    });
    if (kind === "open") {
      openDeals.push(deal);
      for (const [k, subject] of sample(OPEN_TASKS, 2)) addActivity(deal, k, subject, new Date(Date.now() + days(int(-2, 12)) + int(-4, 4) * 3_600_000), false);
    }
    for (const [k, subject] of sample(DONE_TASKS, kind === "open" ? 1 : 2)) {
      addActivity(deal, k, subject, new Date(Math.min(created.getTime() + days(int(1, 6)), Date.now() - 3 * 3_600_000)), true);
    }
  }
  // everybody has something on today's list when they sign in
  s.users.forEach((u, n) => {
    const mine = openDeals.filter((d) => d.owner_id === u.id);
    const pool = mine.length ? mine : openDeals;
    TODAY_TASKS.forEach(([k, subject], j) => {
      const deal = pool[(n + j) % pool.length];
      // later today if there is time left, otherwise earlier today
      let at = new Date(Date.now() + (1 + j * 2) * 3_600_000 + n * 15 * 60_000);
      if (at.getDate() !== new Date().getDate()) at = new Date(Date.now() - (1 + j) * 3_600_000 - n * 15 * 60_000);
      addActivity({ ...deal, owner_id: u.id }, k, subject, at, false);
    });
  });
  s.audit.push({ id: s.nextAudit++, entity: "org", entity_id: s.org.id, action: "created", changes: { name: s.org.name }, at: s.org.created_at!, user_name: TEAM[0][0] });
  for (const e of recentLog.sort((a, b) => a.at - b.at)) {
    s.audit.unshift({ id: s.nextAudit++, entity: "deal", entity_id: e.id, action: e.action, changes: e.changes, at: iso(new Date(e.at)), user_name: e.by });
  }
  s.me = null;
  return s;
}

let memory: State | null = null;
function load(): State {
  let blocked = false;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch { blocked = true; }
  if (blocked && memory) return clone(memory);
  const s = seed();
  save(s);
  return s;
}
function save(s: State) {
  memory = clone(s);
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* memory has it */ }
}

export function resetDemo() {
  memory = null;
  try { localStorage.removeItem(KEY); } catch { /* nothing */ }
}

function like(text: string | null | undefined, q: string) {
  return (text ?? "").toLowerCase().includes(q.toLowerCase());
}

function csvEscape(v: unknown) {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

export function demoApi(): Api {
  const listeners = new Set<(e: LiveEvent) => void>();
  let channel: BroadcastChannel | null = null;
  try { channel = new BroadcastChannel("brio-demo"); } catch { /* single tab */ }
  channel?.addEventListener("message", (m) => listeners.forEach((l) => l(m.data)));
  let bot: ReturnType<typeof setInterval> | null = null;

  function emit(e: LiveEvent) {
    listeners.forEach((l) => l(e));
    channel?.postMessage(e);
  }

  /** Run a change as the signed-in user: load, check, mutate, audit, save, broadcast. */
  function me(s: State): UserRow {
    const u = s.users.find((x) => x.id === s.me && x.active);
    if (!u) throw new ApiError(401, "sign in again");
    return u;
  }
  function require(u: UserRow, role: Role) {
    if (ROLE_RANK[u.role] < ROLE_RANK[role]) throw new ApiError(403, `needs the ${role} role or higher`);
  }
  function audit(s: State, u: UserRow, entity: string, entityId: string, action: string, changes: Record<string, unknown> = {}) {
    s.audit.unshift({ id: s.nextAudit++, entity, entity_id: entityId, action, changes, at: iso(now()), user_name: u.name });
    if (s.audit.length > 400) s.audit.length = 400;
  }
  function checkRefs(s: State, refs: Record<string, string | null | undefined>) {
    const tables: Record<string, { id: string }[]> = { company_id: s.companies, contact_id: s.contacts, deal_id: s.deals, owner_id: s.users, assignee_id: s.users };
    for (const [k, v] of Object.entries(refs)) if (v && !tables[k].some((x) => x.id === v)) throw new ApiError(422, `${k.replace("_id", "")} not found`);
  }

  function dealView(s: State, d: DealRow): Deal {
    const st = s.stages.find((x) => x.id === d.stage_id)!;
    const ct = s.contacts.find((c) => c.id === d.contact_id);
    const since = s.history.filter((h) => h.deal_id === d.id).map((h) => h.changed_at).sort().pop() ?? null;
    return {
      ...d, stage: st.name, stage_kind: st.kind, probability: st.probability,
      company: s.companies.find((c) => c.id === d.company_id)?.name ?? null,
      contact: ct ? `${ct.first_name} ${ct.last_name}`.trim() : null, owner: s.users.find((u) => u.id === d.owner_id)?.name ?? null, stage_since: since,
    };
  }
  function activityView(s: State, a: ActivityRow): Activity {
    const ct = s.contacts.find((c) => c.id === a.contact_id);
    return {
      ...a, deal: s.deals.find((d) => d.id === a.deal_id)?.title ?? null, contact: ct ? `${ct.first_name} ${ct.last_name}`.trim() : null,
      company: s.companies.find((c) => c.id === a.company_id)?.name ?? null, assignee: s.users.find((u) => u.id === a.assignee_id)?.name ?? null,
    };
  }
  function lockDeal(s: State, u: UserRow, id: string, version: number): DealRow {
    const d = s.deals.find((x) => x.id === id);
    if (!d) throw new ApiError(404, "deal not found");
    if (ROLE_RANK[u.role] < ROLE_RANK.manager && d.owner_id !== u.id) throw new ApiError(403, "sales reps can change only their own deals");
    if (d.version !== version) throw new ApiError(409, "someone changed this deal while you were editing it", { current: dealView(s, d) });
    return d;
  }
  function session(s: State): Session {
    const u = me(s);
    return { user: { id: u.id, name: u.name, email: u.email, role: u.role, org_id: s.org.id }, org: clone(s.org) };
  }

  // two colleagues who keep working: move a deal forward now and then, tick off a task
  function startBot() {
    if (bot) return;
    bot = setInterval(() => {
      const s = load();
      if (!s.me || document.hidden) return;
      const colleagues = s.users.filter((u) => u.id !== s.me && u.active && u.role !== "owner");
      if (!colleagues.length) return;
      const who = colleagues[Math.floor(Math.random() * colleagues.length)];
      const open = s.deals.filter((d) => s.stages.find((st) => st.id === d.stage_id)!.kind === "open");
      if (Math.random() < 0.65 && open.length) {
        const d = open[Math.floor(Math.random() * open.length)];
        const from = s.stages.find((st) => st.id === d.stage_id)!;
        const to = s.stages.find((st) => st.position === from.position + 1);
        if (!to) return;
        d.stage_id = to.id; d.version++; d.updated_at = iso(now()); d.position = -Date.now();
        if (to.kind !== "open") d.closed_at = iso(now());
        s.history.push({ deal_id: d.id, to_id: to.id, changed_at: iso(now()), from_stage: from.name, to_stage: to.name, by: who.name });
        audit(s, who, "deal", d.id, "moved", { stage: [from.name, to.name] });
        save(s);
        emit({ type: "deal.moved", id: d.id, title: d.title, stage: to.name, stage_kind: to.kind, by: who.name, by_id: who.id, version: d.version });
      } else {
        const task = s.activities.find((a) => !a.done_at && a.assignee_id === who.id);
        if (!task) return;
        task.done_at = iso(now());
        audit(s, who, "activity", task.id, "completed");
        save(s);
        emit({ type: "activity.updated", id: task.id, title: task.subject, by: who.name, by_id: who.id });
      }
    }, 22_000);
  }

  return {
    mode: "demo",
    async restore() {
      const s = load();
      return s.me ? session(s) : null;
    },
    async login(email, password) {
      await pause(250);
      const s = load();
      const u = s.users.find((x) => x.email.toLowerCase() === email.trim().toLowerCase());
      if (!u || password !== PASSWORD || !u.active) throw new ApiError(401, "wrong email or password");
      s.me = u.id;
      save(s);
      return session(s);
    },
    async register(orgName, name, email) {
      await pause(250);
      const s = emptyOrg(orgName, [name, email]);
      audit(s, s.users[0], "org", s.org.id, "created", { name: orgName });
      save(s);
      return session(s);
    },
    async acceptInvite(token, name) {
      const s = load();
      const inv = s.invites.find((i) => i.token === token && !i.accepted);
      if (!inv) throw new ApiError(410, "this invite has expired or was already used");
      inv.accepted = true;
      const u: UserRow = { id: uid(), name, email: inv.email, role: inv.role, active: true, created_at: iso(now()) };
      s.users.push(u);
      s.me = u.id;
      audit(s, u, "user", u.id, "joined", { role: inv.role });
      save(s);
      emit({ type: "member.joined", by: name, id: u.id });
      return session(s);
    },
    async logout() {
      const s = load();
      s.me = null;
      save(s);
    },

    async org() { return clone(load().org); },
    async updateOrg(patch) {
      const s = load(); const u = me(s); require(u, "admin");
      if (patch.currency && !/^[A-Z]{3}$/.test(patch.currency)) throw new ApiError(422, "currency: use a 3-letter code like EUR");
      Object.assign(s.org, patch); audit(s, u, "org", s.org.id, "updated", patch); save(s); emit({ type: "org.updated", by: u.name });
      return clone(s.org);
    },
    async stages() { return clone(load().stages); },
    async members() {
      const s = load();
      return s.users.map((u) => ({ ...u, open_deals: s.deals.filter((d) => d.owner_id === u.id && s.stages.find((st) => st.id === d.stage_id)!.kind === "open").length }))
        .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name)) as Member[];
    },
    async updateMember(id, patch) {
      const s = load(); const u = me(s); require(u, "admin");
      const t = s.users.find((x) => x.id === id);
      if (!t) throw new ApiError(404, "member not found");
      if (ROLE_RANK[t.role] > ROLE_RANK[u.role] || ROLE_RANK[patch.role ?? "rep"] > ROLE_RANK[u.role]) throw new ApiError(403, "you can't change a member with more rights than you");
      if (t.role === "owner" && ((patch.role && patch.role !== "owner") || patch.active === false) && s.users.filter((x) => x.role === "owner" && x.active).length <= 1)
        throw new ApiError(409, "the organisation needs at least one active owner");
      const before = { role: t.role, active: t.active };
      Object.assign(t, patch);
      audit(s, u, "user", id, "updated", Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, [before[k as keyof typeof before], v]])));
      save(s); emit({ type: "member.updated", id, by: u.name });
      return { ...t, open_deals: 0 };
    },
    async invites() {
      const s = load(); require(me(s), "admin");
      return s.invites.filter((i) => !i.accepted).map(({ token: _t, accepted: _a, ...i }) => i);
    },
    async invite(email, role) {
      const s = load(); const u = me(s); require(u, "admin");
      if (s.users.some((x) => x.email.toLowerCase() === email.toLowerCase())) throw new ApiError(409, "this person is already a member");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ApiError(422, "email: enter a valid address");
      const inv = { id: uid(), email, role, expires_at: iso(new Date(Date.now() + days(7))), created_at: iso(now()), token: uid().replace(/-/g, ""), accepted: false };
      s.invites.unshift(inv); audit(s, u, "invite", inv.id, "created", { email, role }); save(s);
      return { id: inv.id, email, role, expires_at: inv.expires_at, token: inv.token };
    },
    async cancelInvite(id) {
      const s = load(); const u = me(s); require(u, "admin");
      s.invites = s.invites.filter((i) => i.id !== id); audit(s, u, "invite", id, "cancelled"); save(s);
    },

    async companies(q, offset, limit = 50) {
      await pause(); const s = load();
      const rows = s.companies.filter((c) => !q || like(c.name, q) || like(c.domain, q)).sort((a, b) => a.name.localeCompare(b.name));
      return {
        total: rows.length,
        items: rows.slice(offset, offset + limit).map((c) => ({
          ...c, contacts: s.contacts.filter((x) => x.company_id === c.id).length,
          open_value_cents: s.deals.filter((d) => d.company_id === c.id && s.stages.find((st) => st.id === d.stage_id)!.kind === "open").reduce((a, d) => a + d.value_cents, 0),
        })),
      };
    },
    async company(id) {
      await pause(); const s = load();
      const c = s.companies.find((x) => x.id === id);
      if (!c) throw new ApiError(404, "company not found");
      return {
        ...clone(c), contacts: s.contacts.filter((x) => x.company_id === id).map((x) => ({ ...x, company: c.name })),
        deals: s.deals.filter((d) => d.company_id === id).map((d) => { const v = dealView(s, d); return { id: d.id, title: d.title, value_cents: d.value_cents, stage: v.stage, kind: v.stage_kind }; }),
      };
    },
    async createCompany(body: NewCompany) {
      const s = load(); const u = me(s); checkRefs(s, { owner_id: body.owner_id });
      const c: Company = { id: uid(), name: body.name.trim(), domain: body.domain || null, industry: body.industry || null, city: body.city || null, owner_id: body.owner_id || u.id, created_at: iso(now()) };
      if (!c.name) throw new ApiError(422, "name: can't be empty");
      s.companies.push(c); audit(s, u, "company", c.id, "created", { name: c.name }); save(s); emit({ type: "company.created", id: c.id, title: c.name, by: u.name, by_id: u.id });
      return c;
    },
    async updateCompany(id, patch) {
      const s = load(); const u = me(s); checkRefs(s, { owner_id: patch.owner_id });
      const c = s.companies.find((x) => x.id === id);
      if (!c) throw new ApiError(404, "company not found");
      const changes = Object.fromEntries(Object.entries(patch).filter(([k, v]) => (c as unknown as Record<string, unknown>)[k] !== v).map(([k, v]) => [k, [(c as unknown as Record<string, unknown>)[k], v]]));
      Object.assign(c, patch); audit(s, u, "company", id, "updated", changes); save(s); emit({ type: "company.updated", id, title: c.name, by: u.name, by_id: u.id });
      return clone(c);
    },
    async deleteCompany(id) {
      const s = load(); const u = me(s); require(u, "manager");
      const c = s.companies.find((x) => x.id === id);
      if (!c) throw new ApiError(404, "company not found");
      s.companies = s.companies.filter((x) => x.id !== id);
      s.contacts.forEach((x) => { if (x.company_id === id) x.company_id = null; });
      s.deals.forEach((x) => { if (x.company_id === id) x.company_id = null; });
      audit(s, u, "company", id, "deleted", { name: c.name }); save(s); emit({ type: "company.deleted", id, title: c.name, by: u.name, by_id: u.id });
    },

    async contacts(q, offset, companyId, limit = 50) {
      await pause(); const s = load();
      const rows = s.contacts.filter((c) => (!q || like(`${c.first_name} ${c.last_name} ${c.email ?? ""}`, q)) && (!companyId || c.company_id === companyId))
        .sort((a, b) => a.first_name.localeCompare(b.first_name) || a.last_name.localeCompare(b.last_name));
      return { total: rows.length, items: rows.slice(offset, offset + limit).map((c) => ({ ...c, company: s.companies.find((x) => x.id === c.company_id)?.name ?? null })) };
    },
    async contact(id) {
      const s = load(); const c = s.contacts.find((x) => x.id === id);
      if (!c) throw new ApiError(404, "contact not found");
      return {
        ...clone(c), company: s.companies.find((x) => x.id === c.company_id)?.name ?? null,
        deals: s.deals.filter((d) => d.contact_id === id).map((d) => { const v = dealView(s, d); return { id: d.id, title: d.title, value_cents: d.value_cents, stage: v.stage, kind: v.stage_kind }; }),
      };
    },
    async createContact(body: NewContact) {
      const s = load(); const u = me(s); checkRefs(s, { company_id: body.company_id, owner_id: body.owner_id });
      if (!body.first_name?.trim()) throw new ApiError(422, "first name: can't be empty");
      if (body.email && s.contacts.some((c) => c.email?.toLowerCase() === body.email!.toLowerCase())) throw new ApiError(409, "a contact with this email already exists");
      const t = iso(now());
      const c: Contact = {
        id: uid(), first_name: body.first_name.trim(), last_name: body.last_name?.trim() ?? "", email: body.email || null, phone: body.phone || null,
        title: body.title || null, company_id: body.company_id || null, owner_id: body.owner_id || u.id, created_at: t, updated_at: t,
      };
      s.contacts.push(c); audit(s, u, "contact", c.id, "created", { name: `${c.first_name} ${c.last_name}`.trim() }); save(s);
      emit({ type: "contact.created", id: c.id, title: `${c.first_name} ${c.last_name}`.trim(), by: u.name, by_id: u.id });
      return c;
    },
    async updateContact(id, patch) {
      const s = load(); const u = me(s); checkRefs(s, { company_id: patch.company_id, owner_id: patch.owner_id });
      const c = s.contacts.find((x) => x.id === id);
      if (!c) throw new ApiError(404, "contact not found");
      if (patch.email && s.contacts.some((x) => x.id !== id && x.email?.toLowerCase() === patch.email!.toLowerCase())) throw new ApiError(409, "a contact with this email already exists");
      Object.assign(c, patch, { updated_at: iso(now()) }); audit(s, u, "contact", id, "updated", patch as Record<string, unknown>); save(s);
      emit({ type: "contact.updated", id, title: `${c.first_name} ${c.last_name}`.trim(), by: u.name, by_id: u.id });
      return { ...clone(c), company: s.companies.find((x) => x.id === c.company_id)?.name ?? null };
    },
    async deleteContact(id) {
      const s = load(); const u = me(s); require(u, "manager");
      const c = s.contacts.find((x) => x.id === id);
      if (!c) throw new ApiError(404, "contact not found");
      s.contacts = s.contacts.filter((x) => x.id !== id);
      audit(s, u, "contact", id, "deleted", { name: `${c.first_name} ${c.last_name}`.trim() }); save(s); emit({ type: "contact.deleted", id, title: `${c.first_name} ${c.last_name}`.trim(), by: u.name, by_id: u.id });
    },
    async exportContacts() {
      const s = load();
      const rows = [["first_name", "last_name", "email", "phone", "title", "company"]];
      for (const c of [...s.contacts].sort((a, b) => a.first_name.localeCompare(b.first_name)))
        rows.push([c.first_name, c.last_name, c.email ?? "", c.phone ?? "", c.title ?? "", s.companies.find((x) => x.id === c.company_id)?.name ?? ""]);
      return rows.map((r) => r.map(csvEscape).join(",")).join("\n") + "\n";
    },
    async importContacts(csv) {
      const s = load(); const u = me(s);
      const [header, ...rows] = parseCsv(csv.replace(/^﻿/, ""));
      if (!header || !header.includes("first_name")) throw new ApiError(422, "the first row must contain at least a first_name column");
      const col = (row: string[], name: string) => (row[header.indexOf(name)] ?? "").trim();
      let created = 0, updated = 0;
      const errors: { line: number; error: string }[] = [];
      rows.forEach((row, i) => {
        const first = col(row, "first_name"), email = col(row, "email");
        if (!first) return errors.push({ line: i + 2, error: "first_name is required" });
        if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return errors.push({ line: i + 2, error: "not a valid email" });
        let companyId: string | null = null;
        const companyName = col(row, "company");
        if (companyName) {
          let co = s.companies.find((c) => c.name.toLowerCase() === companyName.toLowerCase());
          if (!co) { co = { id: uid(), name: companyName, domain: null, industry: null, city: null, owner_id: u.id, created_at: iso(now()) }; s.companies.push(co); }
          companyId = co.id;
        }
        const existing = email ? s.contacts.find((c) => c.email?.toLowerCase() === email.toLowerCase()) : undefined;
        const fields = { first_name: first, last_name: col(row, "last_name"), phone: col(row, "phone") || null, title: col(row, "title") || null };
        if (existing) { Object.assign(existing, fields, { company_id: companyId ?? existing.company_id, updated_at: iso(now()) }); updated++; }
        else { s.contacts.push({ id: uid(), ...fields, email: email || null, company_id: companyId, owner_id: u.id, created_at: iso(now()), updated_at: iso(now()) }); created++; }
      });
      audit(s, u, "contact", s.org.id, "imported", { created, updated, errors: errors.length }); save(s);
      emit({ type: "contact.imported", title: `${created} new, ${updated} updated`, by: u.name, by_id: u.id });
      return { created, updated, errors };
    },

    async deals(q = "", ownerId) {
      await pause(); const s = load();
      const cutoff = Date.now() - days(30);
      return s.deals.filter((d) => {
        const st = s.stages.find((x) => x.id === d.stage_id)!;
        const v = dealView(s, d);
        return (st.kind === "open" || (d.closed_at && Date.parse(d.closed_at) > cutoff)) && (!ownerId || d.owner_id === ownerId) && (!q || like(d.title, q) || like(v.company, q));
      }).map((d) => dealView(s, d)).sort((a, b) => s.stages.find((x) => x.id === a.stage_id)!.position - s.stages.find((x) => x.id === b.stage_id)!.position || a.position - b.position);
    },
    async deal(id) {
      await pause(); const s = load();
      const d = s.deals.find((x) => x.id === id);
      if (!d) throw new ApiError(404, "deal not found");
      return {
        ...dealView(s, d),
        history: s.history.filter((h) => h.deal_id === id).sort((a, b) => b.changed_at.localeCompare(a.changed_at)).map(({ changed_at, from_stage, to_stage, by }) => ({ changed_at, from_stage, to_stage, by })),
        activities: s.activities.filter((a) => a.deal_id === id).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((a) => activityView(s, a)),
      } as DealDetail;
    },
    async createDeal(body: NewDeal) {
      const s = load(); const u = me(s); checkRefs(s, { company_id: body.company_id, contact_id: body.contact_id, owner_id: body.owner_id });
      if (!body.title?.trim()) throw new ApiError(422, "title: can't be empty");
      const stage = body.stage_id ? s.stages.find((x) => x.id === body.stage_id) : [...s.stages].sort((a, b) => a.position - b.position)[0];
      if (!stage) throw new ApiError(422, "stage not found");
      const inStage = s.deals.filter((d) => d.stage_id === stage.id).map((d) => d.position);
      const t = iso(now());
      const d: DealRow = {
        id: uid(), title: body.title.trim(), value_cents: Math.max(0, body.value_cents || 0), stage_id: stage.id, position: (inStage.length ? Math.min(...inStage) : 1000) - 1000,
        company_id: body.company_id || null, contact_id: body.contact_id || null, owner_id: body.owner_id || u.id, expected_close: body.expected_close || null,
        closed_at: stage.kind === "open" ? null : t, lost_reason: null, version: 1, created_at: t, updated_at: t,
      };
      s.deals.push(d);
      s.history.push({ deal_id: d.id, to_id: stage.id, changed_at: t, from_stage: null, to_stage: stage.name, by: u.name });
      audit(s, u, "deal", d.id, "created", { title: d.title, value_cents: d.value_cents }); save(s);
      emit({ type: "deal.created", id: d.id, title: d.title, by: u.name, by_id: u.id });
      return dealView(s, d);
    },
    async updateDeal(id, patch) {
      const s = load(); const u = me(s);
      const { version, ...changes } = patch;
      if ("owner_id" in changes && changes.owner_id !== u.id && ROLE_RANK[u.role] < ROLE_RANK.manager) throw new ApiError(403, "only a manager can give a deal to someone else");
      const d = lockDeal(s, u, id, version);
      checkRefs(s, { company_id: changes.company_id, contact_id: changes.contact_id, owner_id: changes.owner_id });
      const diff = Object.fromEntries(Object.entries(changes).filter(([k, v]) => (d as unknown as Record<string, unknown>)[k] !== v).map(([k, v]) => [k, [(d as unknown as Record<string, unknown>)[k], v]]));
      Object.assign(d, changes, { version: d.version + 1, updated_at: iso(now()) });
      audit(s, u, "deal", id, "updated", diff); save(s);
      emit({ type: "deal.updated", id, title: d.title, by: u.name, by_id: u.id, version: d.version });
      return dealView(s, d);
    },
    async moveDeal(id, move) {
      const s = load(); const u = me(s);
      const d = lockDeal(s, u, id, move.version);
      const stage = s.stages.find((x) => x.id === move.stage_id);
      if (!stage) throw new ApiError(422, "stage not found");
      const from = s.stages.find((x) => x.id === d.stage_id)!;
      const moved = stage.id !== d.stage_id;
      d.stage_id = stage.id; d.position = move.position; d.version++; d.updated_at = iso(now());
      d.closed_at = stage.kind === "open" ? null : moved ? iso(now()) : d.closed_at;
      d.lost_reason = stage.kind === "lost" ? move.lost_reason ?? d.lost_reason : null;
      if (moved) {
        s.history.push({ deal_id: id, to_id: stage.id, changed_at: iso(now()), from_stage: from.name, to_stage: stage.name, by: u.name });
        audit(s, u, "deal", id, "moved", { stage: [from.name, stage.name] });
      }
      save(s);
      emit({ type: "deal.moved", id, title: d.title, stage: stage.name, stage_kind: stage.kind, by: u.name, by_id: u.id, version: d.version });
      return dealView(s, d);
    },
    async deleteDeal(id) {
      const s = load(); const u = me(s); require(u, "manager");
      const d = s.deals.find((x) => x.id === id);
      if (!d) throw new ApiError(404, "deal not found");
      s.deals = s.deals.filter((x) => x.id !== id); s.activities = s.activities.filter((a) => a.deal_id !== id);
      audit(s, u, "deal", id, "deleted", { title: d.title }); save(s); emit({ type: "deal.deleted", id, title: d.title, by: u.name, by_id: u.id });
    },

    async activities(when: When, mine, dealId) {
      await pause(); const s = load(); const u = me(s);
      const start = new Date(); start.setHours(0, 0, 0, 0);
      const end = start.getTime() + days(1);
      const test: Record<When, (a: ActivityRow) => boolean> = {
        open: (a) => !a.done_at,
        today: (a) => !a.done_at && !!a.due_at && Date.parse(a.due_at) >= start.getTime() && Date.parse(a.due_at) < end,
        overdue: (a) => !a.done_at && !!a.due_at && Date.parse(a.due_at) < start.getTime(),
        upcoming: (a) => !a.done_at && !!a.due_at && Date.parse(a.due_at) >= end,
        done: (a) => !!a.done_at,
        all: () => true,
      };
      return s.activities.filter((a) => test[when](a) && (!mine || a.assignee_id === u.id) && (!dealId || a.deal_id === dealId))
        .sort((a, b) => Number(!!a.done_at) - Number(!!b.done_at) || (a.due_at ?? "9").localeCompare(b.due_at ?? "9") || b.created_at.localeCompare(a.created_at))
        .slice(0, 100).map((a) => activityView(s, a));
    },
    async createActivity(body: NewActivity) {
      const s = load(); const u = me(s); checkRefs(s, { deal_id: body.deal_id, contact_id: body.contact_id, company_id: body.company_id, assignee_id: body.assignee_id });
      if (!body.subject?.trim()) throw new ApiError(422, "subject: can't be empty");
      const a: ActivityRow = {
        id: uid(), kind: body.kind, subject: body.subject.trim(), body: body.body ?? "", due_at: body.due_at ?? null, done_at: body.kind === "note" ? iso(now()) : null,
        created_at: iso(now()), deal_id: body.deal_id ?? null, contact_id: body.contact_id ?? null, company_id: body.company_id ?? null,
        assignee_id: body.assignee_id ?? u.id, created_by: u.id,
      };
      s.activities.push(a); audit(s, u, "activity", a.id, "created", { kind: a.kind, subject: a.subject }); save(s);
      emit({ type: "activity.created", id: a.id, title: a.subject, by: u.name, by_id: u.id });
      return activityView(s, a);
    },
    async updateActivity(id, patch: ActivityPatch) {
      const s = load(); const u = me(s); checkRefs(s, { assignee_id: patch.assignee_id });
      const a = s.activities.find((x) => x.id === id);
      if (!a) throw new ApiError(404, "activity not found");
      const { done, ...rest } = patch;
      Object.assign(a, rest);
      if (done !== undefined) a.done_at = done ? iso(now()) : null;
      audit(s, u, "activity", id, done ? "completed" : "updated"); save(s);
      emit({ type: "activity.updated", id, title: a.subject, by: u.name, by_id: u.id });
      return activityView(s, a);
    },
    async deleteActivity(id) {
      const s = load(); const u = me(s);
      const a = s.activities.find((x) => x.id === id);
      if (!a) throw new ApiError(404, "activity not found");
      if (a.created_by !== u.id && ROLE_RANK[u.role] < ROLE_RANK.manager) throw new ApiError(403, "you can delete only what you created");
      s.activities = s.activities.filter((x) => x.id !== id); audit(s, u, "activity", id, "deleted", { subject: a.subject }); save(s);
      emit({ type: "activity.deleted", id, title: a.subject, by: u.name, by_id: u.id });
    },

    async search(q) {
      const s = load();
      const score = (text: string) => (text.toLowerCase().startsWith(q.toLowerCase()) ? 1 : 0.5);
      const hits: SearchHit[] = [
        ...s.companies.filter((c) => like(c.name, q) || like(c.domain, q)).slice(0, 5).map((c) => ({ type: "company" as const, id: c.id, title: c.name, subtitle: c.city ?? c.domain ?? "", score: score(c.name) })),
        ...s.contacts.filter((c) => like(`${c.first_name} ${c.last_name} ${c.email ?? ""}`, q)).slice(0, 5).map((c) => ({ type: "contact" as const, id: c.id, title: `${c.first_name} ${c.last_name}`.trim(), subtitle: c.email ?? "", score: score(c.first_name) })),
        ...s.deals.filter((d) => like(d.title, q)).slice(0, 5).map((d) => ({ type: "deal" as const, id: d.id, title: d.title, subtitle: s.stages.find((x) => x.id === d.stage_id)!.name, score: score(d.title) })),
      ];
      return hits;
    },

    async dashboard(): Promise<Dashboard> {
      await pause(); const s = load(); const u = me(s);
      const kind = (d: DealRow) => s.stages.find((x) => x.id === d.stage_id)!.kind;
      const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
      const quarterStart = new Date(monthStart); quarterStart.setMonth(Math.floor(monthStart.getMonth() / 3) * 3);
      const open = s.deals.filter((d) => kind(d) === "open");
      const recent = (d: DealRow) => !!d.closed_at && Date.parse(d.closed_at) > Date.now() - days(90);
      const won90 = s.deals.filter((d) => kind(d) === "won" && recent(d)).length, lost90 = s.deals.filter((d) => kind(d) === "lost" && recent(d)).length;
      const wonDeals = s.deals.filter((d) => kind(d) === "won" && d.closed_at);
      const today0 = new Date(); today0.setHours(0, 0, 0, 0);
      const mine = s.activities.filter((a) => !a.done_at && a.assignee_id === u.id && a.due_at);
      const months = [...Array(12).keys()].map((i) => {
        const m = new Date(monthStart); m.setMonth(m.getMonth() - 11 + i);
        const key = `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, "0")}`;
        const ws = wonDeals.filter((d) => d.closed_at!.slice(0, 7) === key);
        return { month: key, won_cents: ws.reduce((a, d) => a + d.value_cents, 0), won_deals: ws.length };
      });
      return {
        kpi: {
          open_value_cents: open.reduce((a, d) => a + d.value_cents, 0),
          forecast_cents: open.reduce((a, d) => a + Math.floor((d.value_cents * s.stages.find((x) => x.id === d.stage_id)!.probability) / 100), 0),
          open_deals: open.length,
          won_this_month_cents: wonDeals.filter((d) => Date.parse(d.closed_at!) >= monthStart.getTime()).reduce((a, d) => a + d.value_cents, 0),
          win_rate: won90 + lost90 ? Math.round((won90 / (won90 + lost90)) * 1000) / 1000 : null,
          avg_days_to_win: wonDeals.length ? Math.round((wonDeals.reduce((a, d) => a + (Date.parse(d.closed_at!) - Date.parse(d.created_at)), 0) / wonDeals.length / days(1)) * 10) / 10 : null,
          my_tasks_today: mine.filter((a) => Date.parse(a.due_at!) >= today0.getTime() && Date.parse(a.due_at!) < today0.getTime() + days(1)).length,
          my_tasks_overdue: mine.filter((a) => Date.parse(a.due_at!) < today0.getTime()).length,
        },
        pipeline: s.stages.map((st) => { const ds = s.deals.filter((d) => d.stage_id === st.id); return { id: st.id, name: st.name, kind: st.kind, probability: st.probability, deals: ds.length, value_cents: ds.reduce((a, d) => a + d.value_cents, 0) }; }),
        months,
        leaders: s.users.filter((x) => x.active).map((x) => ({
          id: x.id, name: x.name, open_deals: open.filter((d) => d.owner_id === x.id).length,
          won_cents: wonDeals.filter((d) => d.owner_id === x.id && Date.parse(d.closed_at!) >= quarterStart.getTime()).reduce((a, d) => a + d.value_cents, 0),
        })).sort((a, b) => b.won_cents - a.won_cents || b.open_deals - a.open_deals),
        funnel: s.stages.filter((st) => st.kind !== "lost").map((st) => ({ name: st.name, position: st.position, reached: new Set(s.history.filter((h) => h.to_id === st.id).map((h) => h.deal_id)).size })),
      };
    },
    async audit(entityId) {
      const s = load(); require(me(s), "manager");
      // what each entry is about: the record's current name, or the name it had when it was deleted
      const label = (a: AuditEntry): string | null => {
        const now = a.entity === "deal" ? s.deals.find((x) => x.id === a.entity_id)?.title
          : a.entity === "company" ? s.companies.find((x) => x.id === a.entity_id)?.name
          : a.entity === "contact" && a.action !== "imported" ? (() => { const x = s.contacts.find((y) => y.id === a.entity_id); return x ? `${x.first_name} ${x.last_name}`.trim() : undefined; })()
          : a.entity === "activity" ? s.activities.find((x) => x.id === a.entity_id)?.subject
          : a.entity === "user" ? s.users.find((x) => x.id === a.entity_id)?.name
          : a.entity === "invite" ? s.invites.find((x) => x.id === a.entity_id)?.email : undefined;
        if (now) return now;
        // deleted: the name it had in its own "created" or "deleted" entry
        const own = s.audit.find((x) => x.entity_id === a.entity_id && x.entity === a.entity && (x.action === "created" || x.action === "deleted"));
        const ch = (own?.changes ?? {}) as Record<string, unknown>;
        return (["title", "name", "subject", "email"].map((k) => ch[k]).find((v) => typeof v === "string") as string | undefined) ?? null;
      };
      return clone(s.audit.filter((a) => !entityId || a.entity_id === entityId).slice(0, 100).map((a) => ({ ...a, label: label(a) })));
    },

    live(onEvent, onStatus) {
      listeners.add(onEvent);
      onStatus?.(true);
      onEvent({ type: "hello", online: 3 });
      startBot();
      return () => {
        listeners.delete(onEvent);
        if (!listeners.size && bot) { clearInterval(bot); bot = null; }
      };
    },
  };
}
