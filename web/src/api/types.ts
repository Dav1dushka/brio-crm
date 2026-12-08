export type Role = "owner" | "admin" | "manager" | "rep";
export type StageKind = "open" | "won" | "lost";
export type ActivityKind = "call" | "meeting" | "email" | "task" | "note";
export type When = "open" | "today" | "overdue" | "upcoming" | "done" | "all";

export interface User { id: string; name: string; email: string; role: Role; org_id: string }
export interface Org { id: string; name: string; currency: string; created_at?: string }
export interface Session { user: User; org: Org }

export interface Stage { id: string; name: string; position: number; probability: number; kind: StageKind }
export interface Member { id: string; name: string; email: string; role: Role; active: boolean; created_at: string; open_deals: number }
export interface Invite { id: string; email: string; role: Role; expires_at: string; created_at?: string; token?: string }

export interface CompanyBase {
  id: string; name: string; domain: string | null; industry: string | null; city: string | null; owner_id: string | null; created_at: string;
}
export interface Company extends CompanyBase { contacts?: number; open_value_cents?: number }
export interface Contact {
  id: string; first_name: string; last_name: string; email: string | null; phone: string | null; title: string | null;
  company_id: string | null; owner_id: string | null; company?: string | null; created_at: string; updated_at: string;
}
export interface DealLite { id: string; title: string; value_cents: number; stage: string; kind: StageKind }
export interface CompanyDetail extends CompanyBase { contacts: Contact[]; deals: DealLite[] }
export interface ContactDetail extends Contact { deals: DealLite[] }

export interface Deal {
  id: string; title: string; value_cents: number; stage_id: string; position: number;
  company_id: string | null; contact_id: string | null; owner_id: string | null;
  expected_close: string | null; closed_at: string | null; lost_reason: string | null; version: number;
  created_at: string; updated_at: string;
  stage: string; stage_kind: StageKind; probability: number;
  company: string | null; contact: string | null; owner: string | null; stage_since: string | null;
}
export interface StageChange { changed_at: string; from_stage: string | null; to_stage: string; by: string | null }
export interface DealDetail extends Deal { history: StageChange[]; activities: Activity[] }

export interface Activity {
  id: string; kind: ActivityKind; subject: string; body: string; due_at: string | null; done_at: string | null; created_at: string;
  deal_id: string | null; deal: string | null; contact_id: string | null; contact: string | null;
  company_id: string | null; company: string | null; assignee_id: string | null; assignee: string | null;
}

export interface Dashboard {
  kpi: {
    open_value_cents: number; forecast_cents: number; open_deals: number; won_this_month_cents: number;
    win_rate: number | null; avg_days_to_win: number | null; my_tasks_today: number; my_tasks_overdue: number;
  };
  pipeline: { id: string; name: string; kind: StageKind; probability: number; deals: number; value_cents: number }[];
  months: { month: string; won_cents: number; won_deals: number }[];
  leaders: { id: string; name: string; won_cents: number; open_deals: number }[];
  funnel: { name: string; position: number; reached: number }[];
}

export interface AuditEntry { id: number; entity: string; entity_id: string; action: string; changes: Record<string, unknown>; at: string; user_name: string | null; label?: string | null }
export interface SearchHit { type: "company" | "contact" | "deal"; id: string; title: string; subtitle: string; score: number }
export interface Page<T> { items: T[]; total: number }
export interface ImportResult { created: number; updated: number; errors: { line: number; error: string }[] }

export interface LiveEvent {
  type: string; by?: string; by_id?: string; id?: string; title?: string; stage?: string; stage_kind?: StageKind; version?: number; online?: number;
}

export type NewCompany = { name: string; domain?: string | null; industry?: string | null; city?: string | null; owner_id?: string | null };
export type NewContact = {
  first_name: string; last_name?: string; email?: string | null; phone?: string | null; title?: string | null;
  company_id?: string | null; owner_id?: string | null;
};
export type NewDeal = {
  title: string; value_cents: number; stage_id?: string | null; company_id?: string | null; contact_id?: string | null;
  owner_id?: string | null; expected_close?: string | null;
};
export type DealPatch = Partial<Omit<NewDeal, "stage_id">> & { version: number };
export type DealMove = { version: number; stage_id: string; position: number; lost_reason?: string | null };
export type NewActivity = {
  kind: ActivityKind; subject: string; body?: string; due_at?: string | null;
  deal_id?: string | null; contact_id?: string | null; company_id?: string | null; assignee_id?: string | null;
};
export type ActivityPatch = { subject?: string; body?: string; due_at?: string | null; done?: boolean; assignee_id?: string | null };

/** Everything the UI needs. Two implementations: the real FastAPI server, and an in-browser demo. */
export interface Api {
  readonly mode: "live" | "demo";
  restore(): Promise<Session | null>;
  login(email: string, password: string): Promise<Session>;
  register(orgName: string, name: string, email: string, password: string): Promise<Session>;
  acceptInvite(token: string, name: string, password: string): Promise<Session>;
  logout(): Promise<void>;

  org(): Promise<Org>;
  updateOrg(patch: Partial<Pick<Org, "name" | "currency">>): Promise<Org>;
  stages(): Promise<Stage[]>;
  members(): Promise<Member[]>;
  updateMember(id: string, patch: { role?: Role; active?: boolean }): Promise<Member>;
  invites(): Promise<Invite[]>;
  invite(email: string, role: Exclude<Role, "owner">): Promise<Invite>;
  cancelInvite(id: string): Promise<void>;

  companies(q: string, offset: number, limit?: number): Promise<Page<Company>>;
  company(id: string): Promise<CompanyDetail>;
  createCompany(body: NewCompany): Promise<Company>;
  updateCompany(id: string, patch: Partial<NewCompany>): Promise<Company>;
  deleteCompany(id: string): Promise<void>;

  contacts(q: string, offset: number, companyId?: string, limit?: number): Promise<Page<Contact>>;
  contact(id: string): Promise<ContactDetail>;
  createContact(body: NewContact): Promise<Contact>;
  updateContact(id: string, patch: Partial<NewContact>): Promise<Contact>;
  deleteContact(id: string): Promise<void>;
  exportContacts(): Promise<string>;
  importContacts(csv: string): Promise<ImportResult>;

  deals(q?: string, ownerId?: string): Promise<Deal[]>;
  deal(id: string): Promise<DealDetail>;
  createDeal(body: NewDeal): Promise<Deal>;
  updateDeal(id: string, patch: DealPatch): Promise<Deal>;
  moveDeal(id: string, move: DealMove): Promise<Deal>;
  deleteDeal(id: string): Promise<void>;

  activities(when: When, mine: boolean, dealId?: string): Promise<Activity[]>;
  createActivity(body: NewActivity): Promise<Activity>;
  updateActivity(id: string, patch: ActivityPatch): Promise<Activity>;
  deleteActivity(id: string): Promise<void>;

  search(q: string): Promise<SearchHit[]>;
  dashboard(): Promise<Dashboard>;
  audit(entityId?: string): Promise<AuditEntry[]>;

  /** Every change made by anyone in the organisation. Returns an unsubscribe function. */
  live(onEvent: (e: LiveEvent) => void, onStatus?: (online: boolean) => void): () => void;
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public detail?: unknown) {
    super(message);
  }
  /** On a 409 for a deal: the version on the server, so the UI can show what changed. */
  get current(): Deal | undefined {
    const d = this.detail as { current?: Deal } | undefined;
    return d?.current;
  }
}

export const ROLE_RANK: Record<Role, number> = { rep: 1, manager: 2, admin: 3, owner: 4 };
export const atLeast = (role: Role, needed: Role) => ROLE_RANK[role] >= ROLE_RANK[needed];
