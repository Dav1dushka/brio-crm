import { FormEvent, useState } from "react";
import { Activity, ActivityKind, atLeast, Role, When } from "../api/types";
import { ago, date, due, Empty, errorText, Errors, go, Loading, money, nextSlot, useApp, useData } from "../lib";
import { Avatar, ConfirmButton, Field, KindBadge, MemberSelect } from "../ui";

// -- tasks ----------------------------------------------------------------------------------

const VIEWS: { id: When; label: string }[] = [
  { id: "today", label: "Today" }, { id: "overdue", label: "Overdue" }, { id: "upcoming", label: "Upcoming" }, { id: "open", label: "All open" }, { id: "done", label: "Done" },
];

export function Tasks() {
  const { api, session, toast } = useApp();
  const [when, setWhen] = useState<When>("today");
  const [mine, setMine] = useState(true);
  const list = useData(() => api.activities(when, mine), [when, mine], ["activity", "deal"]);
  const members = useData(() => api.members(), []);
  const [form, setForm] = useState({ kind: "task" as ActivityKind, subject: "", due: nextSlot(), assignee: session.user.id as string | null });

  async function toggle(a: Activity) {
    list.setData((l) => l?.map((x) => (x.id === a.id ? { ...x, done_at: a.done_at ? null : new Date().toISOString() } : x)));
    try { await api.updateActivity(a.id, { done: !a.done_at }); list.reload(); } catch (e) { toast(errorText(e), "bad"); list.reload(); }
  }
  async function add(e: FormEvent) {
    e.preventDefault();
    if (!form.subject.trim()) return;
    try {
      await api.createActivity({ kind: form.kind, subject: form.subject, due_at: new Date(form.due).toISOString(), assignee_id: form.assignee });
      setForm({ ...form, subject: "" });
      list.reload();
    } catch (err) { toast(errorText(err), "bad"); }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Tasks</h1><p className="muted">Calls, meetings and to-dos, yours or the whole team's.</p></div>
        <div className="actions"><label className="check"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Only mine</label></div>
      </header>
      <nav className="tabs">{VIEWS.map((v) => <button key={v.id} className={when === v.id ? "on" : ""} onClick={() => setWhen(v.id)}>{v.label}</button>)}</nav>
      <form className="task-add card" onSubmit={add}>
        <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as ActivityKind })} aria-label="Kind">
          {(["task", "call", "meeting", "email"] as ActivityKind[]).map((k) => <option key={k}>{k}</option>)}
        </select>
        <input placeholder="Add a task, e.g. Send the revised quote to Helios" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} maxLength={200} aria-label="Subject" />
        <input type="datetime-local" value={form.due} onChange={(e) => setForm({ ...form, due: e.target.value })} aria-label="Due" />
        {members.data && <MemberSelect members={members.data} value={form.assignee} onChange={(v) => setForm({ ...form, assignee: v })} label="Assignee" />}
        <button className="primary">Add</button>
      </form>
      <Errors error={list.error} />
      {!list.data ? <Loading /> : !list.data.length ? <Empty title={when === "today" ? "Nothing due today" : "Nothing here"}>{when === "overdue" ? "You're on top of things." : "Add a task above."}</Empty> : (
        <ul className="task-list">
          {list.data.map((a) => {
            const d = due(a.due_at);
            return (
              <li key={a.id} className={a.done_at ? "done" : ""}>
                <input type="checkbox" checked={!!a.done_at} onChange={() => toggle(a)} aria-label={`Done: ${a.subject}`} />
                <KindBadge kind={a.kind} />
                <div className="task-main">
                  <span>{a.subject}</span>
                  <small className="muted">
                    {a.deal && <button className="link" onClick={() => go(`deal-${a.deal_id}`)}>{a.deal}</button>}
                    {a.contact && <> · {a.contact}</>}
                  </small>
                </div>
                <span className={`due ${a.done_at ? "" : d.tone}`}>{a.done_at ? `done ${ago(a.done_at)}` : d.text}</span>
                <span className="who"><Avatar name={a.assignee} size={22} /></span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// -- team -----------------------------------------------------------------------------------

const ROLE_HELP: Record<Role, string> = {
  owner: "everything, including billing and other owners",
  admin: "team, invites and settings",
  manager: "all records and deals, deletes, audit log",
  rep: "all records, edits only their own deals",
};

export function Team() {
  const { api, session, toast } = useApp();
  const members = useData(() => api.members(), [], ["member"]);
  const isAdmin = atLeast(session.user.role, "admin");
  const invites = useData(() => (isAdmin ? api.invites() : Promise.resolve([])), [isAdmin]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Exclude<Role, "owner">>("rep");
  const [link, setLink] = useState("");
  const [error, setError] = useState("");

  async function invite(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const inv = await api.invite(email, role);
      setLink(`${location.origin}${location.pathname}#invite-${inv.token}`);
      setEmail("");
      invites.reload();
    } catch (err) { setError(errorText(err)); }
  }
  async function update(id: string, patch: { role?: Role; active?: boolean }) {
    try { await api.updateMember(id, patch); members.reload(); toast("Updated", "ok"); } catch (err) { toast(errorText(err), "bad"); members.reload(); }
  }

  return (
    <div className="page">
      <header className="page-head"><div><h1>Team</h1><p className="muted">{members.data?.filter((m) => m.active).length ?? "…"} active members</p></div></header>
      <Errors error={members.error} />
      {!members.data ? <Loading /> : (
        <table className="table">
          <thead><tr><th>Member</th><th>Role</th><th className="num">Open deals</th><th>Joined</th><th /></tr></thead>
          <tbody>
            {members.data.map((m) => {
              const canEdit = isAdmin && m.id !== session.user.id && atLeast(session.user.role, m.role);
              return (
                <tr key={m.id} className={m.active ? "" : "inactive"}>
                  <td><span className="who"><Avatar name={m.name} />{m.name}<span className="muted small">{m.email}</span></span></td>
                  <td>
                    {canEdit ? (
                      <select value={m.role} onChange={(e) => update(m.id, { role: e.target.value as Role })} aria-label={`Role of ${m.name}`}>
                        {(["owner", "admin", "manager", "rep"] as Role[]).filter((r) => atLeast(session.user.role, r)).map((r) => <option key={r} value={r}>{r}</option>)}
                      </select>
                    ) : <span className={`role role-${m.role}`} title={ROLE_HELP[m.role]}>{m.role}</span>}
                  </td>
                  <td className="num">{m.open_deals}</td>
                  <td>{date(m.created_at)}</td>
                  <td className="num">{canEdit && (m.active ? <button onClick={() => update(m.id, { active: false })}>Deactivate</button> : <button onClick={() => update(m.id, { active: true })}>Reactivate</button>)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <dl className="role-help">{(Object.keys(ROLE_HELP) as Role[]).map((r) => <div key={r}><dt>{r}</dt><dd>{ROLE_HELP[r]}</dd></div>)}</dl>

      {isAdmin && (
        <section className="card">
          <h2>Invite a colleague</h2>
          <form className="row wrap" onSubmit={invite}>
            <input type="email" placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} required aria-label="Email" />
            <select value={role} onChange={(e) => setRole(e.target.value as Exclude<Role, "owner">)} aria-label="Role">
              <option value="rep">rep</option><option value="manager">manager</option><option value="admin">admin</option>
            </select>
            <button className="primary">Create invite link</button>
          </form>
          <Errors error={error} />
          {link && (
            <div className="invite-link">
              <p>Send this link. It works once, for 7 days:</p>
              <code>{link}</code>
              <button onClick={() => navigator.clipboard?.writeText(link).then(() => toast("Link copied", "ok"), () => toast("Copy it by hand", "bad"))}>Copy</button>
            </div>
          )}
          {!!invites.data?.length && (
            <ul className="mini-list">
              {invites.data.map((i) => (
                <li key={i.id}><span>{i.email}</span><span className="muted">{i.role}</span><span className="muted">expires {date(i.expires_at)}</span>
                  <button className="link" onClick={async () => { await api.cancelInvite(i.id); invites.reload(); }}>Cancel</button></li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

// -- audit log ------------------------------------------------------------------------------

const NOUNS: Record<string, string> = { org: "the organisation", activity: "an activity", invite: "an invite", member: "a member", user: "a member" };
const KIND: Record<string, string> = { deal: "deal", company: "company", contact: "contact", activity: "activity", user: "member", invite: "an invite for", org: "the organisation" };
const OPENABLE = new Set(["deal", "company", "contact"]);
const thing = (entity: string) => NOUNS[entity] ?? `${/^[aeiou]/.test(entity) ? "an" : "a"} ${entity}`;

export function Audit() {
  const { api, session } = useApp();
  const show = (k: string, v: unknown) => v == null || v === "" ? "—" : k.endsWith("_cents") && typeof v === "number" ? money(v, session.org.currency) : String(v);
  const log = useData(() => api.audit(), [], ["deal", "company", "contact", "activity", "member", "org"]);
  if (!atLeast(session.user.role, "manager")) return <div className="page"><Empty title="Managers only">The audit log shows every change in the organisation.</Empty></div>;
  return (
    <div className="page">
      <header className="page-head"><div><h1>Audit log</h1><p className="muted">Every change, who made it, and what it was. The database won't let anyone edit or delete these rows.</p></div></header>
      <Errors error={log.error} />
      {!log.data ? <Loading /> : (
        <ol className="audit">
          {log.data.map((a) => (
            <li key={a.id}>
              <Avatar name={a.user_name} size={26} />
              <div>
                <span><b>{a.user_name ?? "someone"}</b> {a.action}{" "}
                  {a.action === "imported" ? "contacts from CSV" : !a.label ? thing(a.entity) : <>
                    {KIND[a.entity] ?? ""}{" "}
                    {OPENABLE.has(a.entity) && a.action !== "deleted"
                      ? <button className="link" onClick={() => go(`${a.entity}-${a.entity_id}`)}>{a.label}</button>
                      : <b className="label">{a.label}</b>}
                  </>}
                </span>
                {Object.entries(a.changes).some(([k, v]) => k !== "seed" && !(v === a.label && ["title", "name", "subject", "email"].includes(k))) && (
                  <small className="changes">
                    {Object.entries(a.changes).filter(([k, v]) => k !== "seed" && !(v === a.label && ["title", "name", "subject", "email"].includes(k))).map(([k, v]) => (
                      <span key={k}>{k.replace(/_cents$/, "").replace(/_id$/, "").replace(/_/g, " ")}: {Array.isArray(v) && v.length === 2 ? <><s>{show(k, v[0])}</s> → {show(k, v[1])}</> : show(k, v)}</span>
                    ))}
                  </small>
                )}
              </div>
              <time className="muted small" dateTime={a.at}>{ago(a.at)}</time>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// -- settings -------------------------------------------------------------------------------

export function Settings() {
  const { api, session, setSession, toast } = useApp();
  const [name, setName] = useState(session.org.name);
  const [currency, setCurrency] = useState(session.org.currency);
  const [error, setError] = useState("");
  const isAdmin = atLeast(session.user.role, "admin");
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      const org = await api.updateOrg({ name, currency });
      setSession({ ...session, org });
      toast("Settings saved", "ok");
    } catch (err) { setError(errorText(err)); }
  }
  return (
    <div className="page narrow">
      <header className="page-head"><div><h1>Settings</h1></div></header>
      <form className="card stack" onSubmit={save}>
        <fieldset disabled={!isAdmin} className="stack">
          <Field label="Organisation name"><input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} /></Field>
          <Field label="Currency" hint="used for every amount in the app">
            <select value={currency} onChange={(e) => setCurrency(e.target.value)}>{["EUR", "USD", "GBP", "UAH", "PLN", "CHF"].map((c) => <option key={c}>{c}</option>)}</select>
          </Field>
        </fieldset>
        <Errors error={error} />
        {isAdmin ? <div className="row end"><button className="primary">Save</button></div> : <p className="muted small">Only admins can change these.</p>}
      </form>
      <section className="card stack">
        <h2>Your account</h2>
        <p>{session.user.name} · {session.user.email} · <span className={`role role-${session.user.role}`}>{session.user.role}</span></p>
        <div className="row"><ConfirmButton label="Sign out" onConfirm={async () => { await api.logout(); setSession(null); }}>Sign out</ConfirmButton></div>
      </section>
    </div>
  );
}
