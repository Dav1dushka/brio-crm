import { ChangeEvent, FormEvent, useState } from "react";
import { atLeast, Company, CompanyBase, Contact, NewCompany, NewContact } from "../api/types";
import { date, Empty, errorText, Errors, go, Loading, money, useApp, useData, useDebounced } from "../lib";
import { Avatar, ConfirmButton, Drawer, Field, MemberSelect, Modal } from "../ui";
import { NewDealForm } from "./DealDrawer";

const PAGE = 25;

function Pager({ offset, total, onChange }: { offset: number; total: number; onChange: (o: number) => void }) {
  if (total <= PAGE) return null;
  return (
    <div className="pager">
      <button disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - PAGE))}>← Previous</button>
      <span className="muted">{offset + 1}–{Math.min(offset + PAGE, total)} of {total}</span>
      <button disabled={offset + PAGE >= total} onClick={() => onChange(offset + PAGE)}>Next →</button>
    </div>
  );
}

// -- companies -------------------------------------------------------------------------

export function Companies({ openId }: { openId?: string }) {
  const { api, session } = useApp();
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
  const query = useDebounced(q);
  const list = useData(() => api.companies(query, offset, PAGE), [query, offset], ["company", "contact", "deal"]);
  const members = useData(() => api.members(), []);
  const [creating, setCreating] = useState(false);
  const owner = (id: string | null) => members.data?.find((m) => m.id === id)?.name ?? "—";

  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Companies</h1><p className="muted">{list.data ? `${list.data.total} companies` : " "}</p></div>
        <div className="actions">
          <input type="search" placeholder="Search name or domain" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} aria-label="Search companies" />
          <button className="primary" onClick={() => setCreating(true)}>+ New company</button>
        </div>
      </header>
      <Errors error={list.error} />
      {!list.data ? <Loading /> : !list.data.items.length ? <Empty title={q ? "Nothing matches" : "No companies yet"}>Add the businesses you sell to.</Empty> : (
        <table className="table">
          <thead><tr><th>Company</th><th>Industry</th><th>City</th><th className="num">Contacts</th><th className="num">Open deals</th><th>Owner</th></tr></thead>
          <tbody>
            {list.data.items.map((c) => (
              <tr key={c.id} onClick={() => go(`company-${c.id}`)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && go(`company-${c.id}`)}>
                <td><strong>{c.name}</strong><br /><span className="muted small">{c.domain}</span></td>
                <td>{c.industry ?? "—"}</td><td>{c.city ?? "—"}</td>
                <td className="num">{c.contacts}</td>
                <td className="num">{c.open_value_cents ? money(c.open_value_cents, session.org.currency, true) : "—"}</td>
                <td><span className="who"><Avatar name={owner(c.owner_id)} size={20} />{owner(c.owner_id)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {list.data && <Pager offset={offset} total={list.data.total} onChange={setOffset} />}
      {creating && <Modal title="New company" onClose={() => setCreating(false)}><CompanyForm onDone={(c) => { setCreating(false); list.reload(); go(`company-${c.id}`); }} /></Modal>}
      {openId && <CompanyDrawer id={openId} onClose={() => go("companies")} />}
    </div>
  );
}

function CompanyForm({ company, onDone }: { company?: CompanyBase; onDone: (c: Company) => void }) {
  const { api, toast } = useApp();
  const members = useData(() => api.members(), []);
  const [f, setF] = useState<NewCompany>({ name: company?.name ?? "", domain: company?.domain ?? "", industry: company?.industry ?? "", city: company?.city ?? "", owner_id: company?.owner_id ?? null });
  const [error, setError] = useState("");
  const set = (k: keyof NewCompany) => (e: ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  async function submit(e: FormEvent) {
    e.preventDefault();
    const body = { ...f, domain: f.domain || null, industry: f.industry || null, city: f.city || null };
    try {
      const saved = company ? await api.updateCompany(company.id, body) : await api.createCompany(body);
      toast(company ? "Saved" : `${saved.name} added`, "ok");
      onDone(saved);
    } catch (err) { setError(errorText(err)); }
  }
  return (
    <form className="stack" onSubmit={submit}>
      <div className="grid-form">
        <Field label="Name"><input value={f.name} onChange={set("name")} required maxLength={120} autoFocus={!company} /></Field>
        <Field label="Website"><input value={f.domain ?? ""} onChange={set("domain")} placeholder="example.com" /></Field>
        <Field label="Industry"><input value={f.industry ?? ""} onChange={set("industry")} /></Field>
        <Field label="City"><input value={f.city ?? ""} onChange={set("city")} /></Field>
        {members.data && <Field label="Owner"><MemberSelect members={members.data} value={f.owner_id ?? null} onChange={(v) => setF({ ...f, owner_id: v })} allowNone /></Field>}
      </div>
      <Errors error={error} />
      <div className="row end"><button className="primary">{company ? "Save" : "Add company"}</button></div>
    </form>
  );
}

function CompanyDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { api, session, toast } = useApp();
  const co = useData(() => api.company(id), [id], ["contact", "deal", "company"]);
  const [tab, setTab] = useState<"overview" | "edit">("overview");
  const [adding, setAdding] = useState<"" | "contact" | "deal">("");
  const c = co.data;
  return (
    <Drawer title={c?.name ?? "Company"} onClose={onClose} wide>
      {!c ? (co.error ? <Errors error={co.error} /> : <Loading />) : (
        <>
          <nav className="tabs">
            <button className={tab === "overview" ? "on" : ""} onClick={() => setTab("overview")}>Overview</button>
            <button className={tab === "edit" ? "on" : ""} onClick={() => setTab("edit")}>Edit</button>
          </nav>
          {tab === "edit" ? (
            <>
              <CompanyForm company={c} onDone={() => { setTab("overview"); co.reload(); }} />
              {atLeast(session.user.role, "manager") && (
                <div className="row"><ConfirmButton onConfirm={async () => { await api.deleteCompany(c.id); toast(`${c.name} deleted`); onClose(); }}>Delete company</ConfirmButton></div>
              )}
            </>
          ) : (
            <div className="company-overview">
              <p className="muted">{[c.industry, c.city, c.domain].filter(Boolean).join(" · ") || "No details yet"} · since {date(c.created_at)}</p>
              <section>
                <header className="row"><h3>Deals</h3><span className="spacer" /><button onClick={() => setAdding("deal")}>+ Deal</button></header>
                <ul className="mini-list">
                  {c.deals.map((d) => (
                    <li key={d.id} onClick={() => go(`deal-${d.id}`)}>
                      <span>{d.title}</span><span className={`stage-pill ${d.kind}`}>{d.stage}</span><span className="num">{money(d.value_cents, session.org.currency)}</span>
                    </li>
                  ))}
                  {!c.deals.length && <li className="muted">No deals yet.</li>}
                </ul>
              </section>
              <section>
                <header className="row"><h3>People</h3><span className="spacer" /><button onClick={() => setAdding("contact")}>+ Contact</button></header>
                <ul className="mini-list">
                  {c.contacts.map((p) => (
                    <li key={p.id} onClick={() => go(`contact-${p.id}`)}>
                      <span className="who"><Avatar name={`${p.first_name} ${p.last_name}`} size={22} />{p.first_name} {p.last_name}</span>
                      <span className="muted">{p.title}</span><span className="muted">{p.email}</span>
                    </li>
                  ))}
                  {!c.contacts.length && <li className="muted">No contacts yet.</li>}
                </ul>
              </section>
              <History entityId={c.id} />
            </div>
          )}
          {adding === "contact" && <Modal title={`New contact at ${c.name}`} onClose={() => setAdding("")}><ContactForm companyId={c.id} onDone={() => { setAdding(""); co.reload(); }} /></Modal>}
          {adding === "deal" && <Modal title={`New deal with ${c.name}`} onClose={() => setAdding("")}><NewDealForm companyId={c.id} onDone={() => { setAdding(""); co.reload(); }} /></Modal>}
        </>
      )}
    </Drawer>
  );
}

/** Who changed this record and how, for managers. */
export function History({ entityId }: { entityId: string }) {
  const { api, session } = useApp();
  const log = useData(() => (atLeast(session.user.role, "manager") ? api.audit(entityId) : Promise.resolve([])), [entityId]);
  if (!log.data?.length) return null;
  return (
    <section>
      <h3>History</h3>
      <ul className="audit-mini">
        {log.data.slice(0, 8).map((a) => (
          <li key={a.id}><b>{a.user_name ?? "someone"}</b> {a.action} <span className="muted">{Object.keys(a.changes).filter((k) => k !== "seed").join(", ")}</span> <small className="muted">{date(a.at)}</small></li>
        ))}
      </ul>
    </section>
  );
}

// -- contacts --------------------------------------------------------------------------

export function Contacts({ openId }: { openId?: string }) {
  const { api, toast } = useApp();
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
  const query = useDebounced(q);
  const list = useData(() => api.contacts(query, offset, undefined, PAGE), [query, offset], ["contact", "company"]);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);

  async function exportCsv() {
    try {
      const csv = await api.exportContacts();
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      const a = Object.assign(document.createElement("a"), { href: url, download: "contacts.csv" });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) { toast(errorText(err), "bad"); }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Contacts</h1><p className="muted">{list.data ? `${list.data.total} people` : " "}</p></div>
        <div className="actions">
          <input type="search" placeholder="Search name or email" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} aria-label="Search contacts" />
          <button onClick={() => setImporting(true)}>Import CSV</button>
          <button onClick={exportCsv}>Export</button>
          <button className="primary" onClick={() => setCreating(true)}>+ New contact</button>
        </div>
      </header>
      <Errors error={list.error} />
      {!list.data ? <Loading /> : !list.data.items.length ? <Empty title={q ? "Nothing matches" : "No contacts yet"}>Add people one by one, or import a CSV.</Empty> : (
        <table className="table">
          <thead><tr><th>Name</th><th>Company</th><th>Title</th><th>Email</th><th>Phone</th></tr></thead>
          <tbody>
            {list.data.items.map((c) => (
              <tr key={c.id} onClick={() => go(`contact-${c.id}`)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && go(`contact-${c.id}`)}>
                <td><span className="who"><Avatar name={`${c.first_name} ${c.last_name}`} size={24} /><strong>{c.first_name} {c.last_name}</strong></span></td>
                <td>{c.company ?? "—"}</td><td>{c.title ?? "—"}</td><td>{c.email ?? "—"}</td><td className="nowrap">{c.phone ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {list.data && <Pager offset={offset} total={list.data.total} onChange={setOffset} />}
      {creating && <Modal title="New contact" onClose={() => setCreating(false)}><ContactForm onDone={() => { setCreating(false); list.reload(); }} /></Modal>}
      {importing && <Modal title="Import contacts" onClose={() => setImporting(false)}><Importer onDone={() => list.reload()} /></Modal>}
      {openId && <ContactDrawer id={openId} onClose={() => go("contacts")} />}
    </div>
  );
}

function ContactForm({ contact, companyId, onDone }: { contact?: Contact; companyId?: string; onDone: () => void }) {
  const { api, toast } = useApp();
  const companies = useData(() => api.companies("", 0, 200), []);
  const [f, setF] = useState<NewContact>({
    first_name: contact?.first_name ?? "", last_name: contact?.last_name ?? "", email: contact?.email ?? "", phone: contact?.phone ?? "",
    title: contact?.title ?? "", company_id: contact?.company_id ?? companyId ?? null,
  });
  const [error, setError] = useState("");
  const set = (k: keyof NewContact) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  async function submit(e: FormEvent) {
    e.preventDefault();
    const body = { ...f, email: f.email || null, phone: f.phone || null, title: f.title || null, company_id: f.company_id || null };
    try {
      if (contact) await api.updateContact(contact.id, body); else await api.createContact(body);
      toast(contact ? "Saved" : `${f.first_name} added`, "ok");
      onDone();
    } catch (err) { setError(errorText(err)); }
  }
  return (
    <form className="stack" onSubmit={submit}>
      <div className="grid-form">
        <Field label="First name"><input value={f.first_name} onChange={set("first_name")} required maxLength={60} autoFocus={!contact} /></Field>
        <Field label="Last name"><input value={f.last_name ?? ""} onChange={set("last_name")} maxLength={60} /></Field>
        <Field label="Email"><input type="email" value={f.email ?? ""} onChange={set("email")} /></Field>
        <Field label="Phone"><input value={f.phone ?? ""} onChange={set("phone")} /></Field>
        <Field label="Title"><input value={f.title ?? ""} onChange={set("title")} /></Field>
        <Field label="Company">
          <select value={f.company_id ?? ""} onChange={set("company_id")}>
            <option value="">—</option>{(companies.data?.items ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
      </div>
      <Errors error={error} />
      <div className="row end"><button className="primary">{contact ? "Save" : "Add contact"}</button></div>
    </form>
  );
}

function ContactDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { api, session, toast } = useApp();
  const c = useData(() => api.contact(id), [id], ["contact", "deal"]);
  if (!c.data) return <Drawer title="Contact" onClose={onClose}>{c.error ? <Errors error={c.error} /> : <Loading />}</Drawer>;
  const p = c.data;
  return (
    <Drawer title={<span className="who"><Avatar name={`${p.first_name} ${p.last_name}`} size={30} />{p.first_name} {p.last_name}</span>} onClose={onClose}>
      <p className="muted">{[p.title, p.company].filter(Boolean).join(" at ")}</p>
      <ContactForm contact={p} onDone={() => c.reload()} />
      {p.deals.length > 0 && (
        <section><h3>Deals</h3>
          <ul className="mini-list">{p.deals.map((d) => <li key={d.id} onClick={() => go(`deal-${d.id}`)}><span>{d.title}</span><span className={`stage-pill ${d.kind}`}>{d.stage}</span><span className="num">{money(d.value_cents, session.org.currency)}</span></li>)}</ul>
        </section>
      )}
      <History entityId={p.id} />
      {atLeast(session.user.role, "manager") && <div className="row"><ConfirmButton onConfirm={async () => { await api.deleteContact(p.id); toast("Contact deleted"); onClose(); }}>Delete contact</ConfirmButton></div>}
    </Drawer>
  );
}

function Importer({ onDone }: { onDone: () => void }) {
  const { api } = useApp();
  const [text, setText] = useState("first_name,last_name,email,company,title\nGiulia,Romano,giulia@oliva.example,Oliva Hotels,Revenue manager\n");
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.importContacts>> | null>(null);
  const [error, setError] = useState("");
  async function run() {
    setError("");
    try { setResult(await api.importContacts(text)); onDone(); } catch (err) { setError(errorText(err)); }
  }
  return (
    <div className="stack">
      <p className="muted">Columns: <code>first_name</code> (required), <code>last_name</code>, <code>email</code>, <code>phone</code>, <code>title</code>, <code>company</code>. A known email updates that person instead of adding a duplicate; a new company name creates the company.</p>
      <input type="file" accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setText(await f.text()); }} aria-label="Choose a CSV file" />
      <textarea rows={7} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} aria-label="CSV text" />
      <Errors error={error} />
      {result && (
        <div className="import-result" role="status">
          <b>{result.created}</b> added · <b>{result.updated}</b> updated{result.errors.length ? <> · <b>{result.errors.length}</b> skipped</> : null}
          {result.errors.length > 0 && <ul>{result.errors.map((e) => <li key={e.line}>line {e.line}: {e.error}</li>)}</ul>}
        </div>
      )}
      <div className="row end"><button className="primary" onClick={run}>Import</button></div>
    </div>
  );
}
