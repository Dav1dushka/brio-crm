import {
  Activity, ActivityPatch, Api, ApiError, AuditEntry, Company, CompanyDetail, Contact, ContactDetail, Dashboard, Deal, DealDetail,
  DealMove, DealPatch, ImportResult, Invite, LiveEvent, Member, NewActivity, NewCompany, NewContact, NewDeal, Org, Page, Role,
  SearchHit, Session, Stage, When,
} from "./types";

/**
 * Client for the FastAPI server. Access tokens live 15 minutes in memory; the refresh token is kept in
 * localStorage so a reload doesn't sign you out (a production deployment would move it to an httpOnly cookie).
 * A 401 triggers one silent refresh and a retry; concurrent requests share that single refresh.
 */
export function httpApi(base: string): Api {
  const REFRESH_KEY = "brio-refresh";
  let access: string | null = null;
  let refreshing: Promise<boolean> | null = null;

  const storeRefresh = (t: string | null) => {
    try { t ? localStorage.setItem(REFRESH_KEY, t) : localStorage.removeItem(REFRESH_KEY); } catch { /* private mode */ }
  };
  const storedRefresh = () => { try { return localStorage.getItem(REFRESH_KEY); } catch { return null; } };

  async function raw(path: string, init: RequestInit = {}, auth = true): Promise<Response> {
    const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
    if (init.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
    if (auth && access) headers.Authorization = `Bearer ${access}`;
    return fetch(base + path, { ...init, headers });
  }

  async function refresh(): Promise<boolean> {
    const token = storedRefresh();
    if (!token) return false;
    refreshing ??= (async () => {
      const r = await raw("/api/auth/refresh", { method: "POST", body: JSON.stringify({ refresh_token: token }) }, false);
      if (!r.ok) { access = null; storeRefresh(null); return false; }
      const t = await r.json();
      access = t.access_token;
      storeRefresh(t.refresh_token);
      return true;
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    let r = await raw(path, init);
    if (r.status === 401 && (await refresh())) r = await raw(path, init);
    if (r.status === 204) return undefined as T;
    const type = r.headers.get("content-type") ?? "";
    const body = type.includes("json") ? await r.json().catch(() => ({})) : await r.text();
    if (!r.ok) throw toError(r.status, body);
    return body as T;
  }

  const json = (method: string, data: unknown): RequestInit => ({ method, body: JSON.stringify(data) });
  const qs = (params: Record<string, string | number | boolean | undefined>) =>
    "?" + Object.entries(params).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");

  async function startSession(tokens: { access_token: string; refresh_token: string }): Promise<Session> {
    access = tokens.access_token;
    storeRefresh(tokens.refresh_token);
    return call<Session>("/api/auth/me");
  }

  async function authCall(path: string, body: unknown): Promise<Session> {
    const r = await raw(path, json("POST", body), false);
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw toError(r.status, data);
    return startSession(data);
  }

  return {
    mode: "live",
    async restore() {
      if (!(await refresh())) return null;
      return call<Session>("/api/auth/me").catch(() => null);
    },
    login: (email, password) => authCall("/api/auth/login", { email, password }),
    register: (org_name, name, email, password) => authCall("/api/auth/register", { org_name, name, email, password }),
    acceptInvite: (token, name, password) => authCall("/api/auth/accept-invite", { token, name, password }),
    async logout() {
      const token = storedRefresh();
      if (token) await raw("/api/auth/logout", json("POST", { refresh_token: token }), false).catch(() => undefined);
      access = null;
      storeRefresh(null);
    },

    org: () => call<Org>("/api/org"),
    updateOrg: (patch) => call<Org>("/api/org", json("PATCH", patch)),
    stages: () => call<Stage[]>("/api/stages"),
    members: () => call<Member[]>("/api/members"),
    updateMember: (id, patch: { role?: Role; active?: boolean }) => call<Member>(`/api/members/${id}`, json("PATCH", patch)),
    invites: () => call<Invite[]>("/api/invites"),
    invite: (email, role) => call<Invite>("/api/invites", json("POST", { email, role })),
    cancelInvite: (id) => call<void>(`/api/invites/${id}`, { method: "DELETE" }),

    companies: (q, offset, limit = 50) => call<Page<Company>>("/api/companies" + qs({ q, offset, limit })),
    company: (id) => call<CompanyDetail>(`/api/companies/${id}`),
    createCompany: (body: NewCompany) => call<Company>("/api/companies", json("POST", body)),
    updateCompany: (id, patch) => call<Company>(`/api/companies/${id}`, json("PATCH", patch)),
    deleteCompany: (id) => call<void>(`/api/companies/${id}`, { method: "DELETE" }),

    contacts: (q, offset, company_id, limit = 50) => call<Page<Contact>>("/api/contacts" + qs({ q, offset, limit, company_id })),
    contact: (id) => call<ContactDetail>(`/api/contacts/${id}`),
    createContact: (body: NewContact) => call<Contact>("/api/contacts", json("POST", body)),
    updateContact: (id, patch) => call<Contact>(`/api/contacts/${id}`, json("PATCH", patch)),
    deleteContact: (id) => call<void>(`/api/contacts/${id}`, { method: "DELETE" }),
    exportContacts: () => call<string>("/api/contacts.csv"),
    importContacts: (csv) => call<ImportResult>("/api/contacts/import", { method: "POST", body: csv, headers: { "Content-Type": "text/csv" } }),

    deals: (q, owner_id) => call<Deal[]>("/api/deals" + qs({ q, owner_id })),
    deal: (id) => call<DealDetail>(`/api/deals/${id}`),
    createDeal: (body: NewDeal) => call<Deal>("/api/deals", json("POST", body)),
    updateDeal: (id, patch: DealPatch) => call<Deal>(`/api/deals/${id}`, json("PATCH", patch)),
    moveDeal: (id, move: DealMove) => call<Deal>(`/api/deals/${id}/move`, json("POST", move)),
    deleteDeal: (id) => call<void>(`/api/deals/${id}`, { method: "DELETE" }),

    activities: (when: When, mine, deal_id) => call<Activity[]>("/api/activities" + qs({ when, mine, deal_id })),
    createActivity: (body: NewActivity) => call<Activity>("/api/activities", json("POST", body)),
    updateActivity: (id, patch: ActivityPatch) => call<Activity>(`/api/activities/${id}`, json("PATCH", patch)),
    deleteActivity: (id) => call<void>(`/api/activities/${id}`, { method: "DELETE" }),

    search: (q) => call<SearchHit[]>("/api/search" + qs({ q })),
    dashboard: () => call<Dashboard>("/api/reports/dashboard"),
    audit: (entity_id) => call<AuditEntry[]>("/api/audit" + qs({ entity_id })),

    live(onEvent, onStatus) {
      // reconnects with back-off; asks for a fresh access token first, since the old one may have expired
      let socket: WebSocket | null = null;
      let stopped = false;
      let delay = 1000;
      const url = () => (base || location.origin).replace(/^http/, "ws") + "/api/live?token=" + encodeURIComponent(access ?? "");
      const connect = async () => {
        if (stopped) return;
        if (!access) await refresh();
        socket = new WebSocket(url());
        socket.onopen = () => { delay = 1000; onStatus?.(true); };
        socket.onmessage = (m) => { try { onEvent(JSON.parse(m.data) as LiveEvent); } catch { /* pong */ } };
        socket.onclose = async (e) => {
          onStatus?.(false);
          if (stopped) return;
          if (e.code === 4401) await refresh();
          setTimeout(connect, delay);
          delay = Math.min(delay * 2, 30_000);
        };
      };
      const ping = setInterval(() => socket?.readyState === WebSocket.OPEN && socket.send("ping"), 25_000);
      connect();
      return () => { stopped = true; clearInterval(ping); socket?.close(); };
    },
  };
}

function toError(status: number, body: unknown): ApiError {
  const detail = (body as { detail?: unknown })?.detail;
  let message = `request failed (${status})`;
  if (typeof detail === "string") message = detail;
  else if (Array.isArray(detail) && detail[0]?.msg) {
    // FastAPI validation errors: [{loc: ["body", "email"], msg: "..."}]
    const field = (detail[0].loc as string[]).filter((p) => p !== "body").join(".");
    message = field ? `${field.replace(/_/g, " ")}: ${detail[0].msg}` : detail[0].msg;
  } else if (detail && typeof detail === "object" && "message" in detail) message = String((detail as { message: string }).message);
  return new ApiError(status, message, detail);
}
