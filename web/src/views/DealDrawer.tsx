import { FormEvent, useEffect, useState } from "react";
import { ActivityKind, ApiError, atLeast, Deal, DealDetail, NewDeal } from "../api/types";
import { ago, date, due, errorText, Errors, go, Loading, money, nextSlot, useApp, useData } from "../lib";
import { Avatar, ConfirmButton, Drawer, Field, KindBadge, MemberSelect } from "../ui";

type Draft = { title: string; value: string; owner_id: string | null; company_id: string | null; contact_id: string | null; expected_close: string };

const toDraft = (d: Deal): Draft => ({
  title: d.title, value: (d.value_cents / 100).toFixed(0), owner_id: d.owner_id, company_id: d.company_id, contact_id: d.contact_id, expected_close: d.expected_close ?? "",
});

function useLookups() {
  const { api } = useApp();
  const members = useData(() => api.members(), [], ["member"]);
  const companies = useData(() => api.companies("", 0, 200), [], ["company"]);
  const stages = useData(() => api.stages(), []);
  return { members: members.data ?? [], companies: companies.data?.items ?? [], stages: stages.data ?? [] };
}

export function DealDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { api, session, toast, onLive } = useApp();
  const { members, companies, stages } = useLookups();
  const deal = useData(() => api.deal(id), [id], ["activity"]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [conflict, setConflict] = useState<Deal | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const contacts = useData(() => (draft?.company_id ? api.contacts("", 0, draft.company_id, 100) : Promise.resolve({ items: [], total: 0 })), [draft?.company_id]);
  const cur = session.org.currency;
  const d = deal.data;
  const editable = d && (atLeast(session.user.role, "manager") || d.owner_id === session.user.id);
  const dirty = !!(d && draft && JSON.stringify(toDraft(d)) !== JSON.stringify(draft));

  useEffect(() => { if (d && !dirty) setDraft(toDraft(d)); }, [d]); // eslint-disable-line react-hooks/exhaustive-deps

  // someone else changes this deal while it's open: refresh if we have no edits, warn if we do
  useEffect(() => onLive((e) => {
    if (e.id !== id || e.by_id === session.user.id || !e.type.startsWith("deal")) return;
    if (e.type === "deal.deleted") { toast(`${e.by} deleted this deal`, "bad"); onClose(); return; }
    if (!dirty) deal.reload();
    else toast(`${e.by} just changed this deal. Saving will show you what's different.`, "live");
  }), [id, dirty]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(e?: FormEvent, overrideVersion?: number, use: Draft | null = draft) {
    e?.preventDefault();
    if (!d || !use) return;
    const draft = use;
    const value = Math.round(parseFloat(draft.value.replace(",", ".") || "0") * 100);
    if (!(value >= 0)) return setError("Value must be a number");
    setSaving(true); setError("");
    try {
      const saved = await api.updateDeal(d.id, {
        version: overrideVersion ?? d.version, title: draft.title, value_cents: value, owner_id: draft.owner_id,
        company_id: draft.company_id, contact_id: draft.contact_id, expected_close: draft.expected_close || null,
      });
      deal.setData({ ...d, ...saved });
      setDraft(toDraft(saved));
      setConflict(null);
      toast("Saved", "ok");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.current) setConflict(err.current);
      else setError(errorText(err));
    } finally { setSaving(false); }
  }

  async function moveTo(stageId: string) {
    if (!d) return;
    try {
      const saved = await api.moveDeal(d.id, { version: d.version, stage_id: stageId, position: d.position });
      deal.setData({ ...d, ...saved });
      deal.reload();
    } catch (err) {
      toast(errorText(err), "bad");
      deal.reload();
    }
  }

  if (!d || !draft) return <Drawer title="Deal" onClose={onClose}>{deal.error ? <Errors error={deal.error} /> : <Loading />}</Drawer>;
  const set = (k: keyof Draft) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value || (k.endsWith("_id") ? null : "") });

  return (
    <Drawer title={<span className="deal-title">{d.title}<span className={`stage-pill ${d.stage_kind}`}>{d.stage}</span></span>} onClose={onClose} wide>
      {conflict && (
        <div className="conflict" role="alert">
          <strong>Someone else saved this deal while you were editing.</strong>
          <ul>
            {(["title", "value_cents", "owner", "company", "expected_close"] as const).filter((k) => String(conflict[k] ?? "") !== String(d[k] ?? "")).map((k) => (
              <li key={k}>{k.replace("_cents", "").replace("_", " ")}: <s>{fmt(k, d[k], cur)}</s> → <b>{fmt(k, conflict[k], cur)}</b></li>
            ))}
          </ul>
          <div className="row">
            <button onClick={() => { deal.setData({ ...d, ...conflict }); setDraft(toDraft(conflict)); setConflict(null); }}>Use their version</button>
            <button className="primary" onClick={() => {
              // merge: the fields I edited win, everything else takes their newer values
              const mine = draft!, base = toDraft(d), theirs = toDraft(conflict);
              const merged = Object.fromEntries(Object.entries(theirs).map(([k, v]) => [k, mine[k as keyof Draft] !== base[k as keyof Draft] ? mine[k as keyof Draft] : v])) as Draft;
              deal.setData({ ...d, ...conflict });
              setDraft(merged);
              save(undefined, conflict.version, merged);
            }}>Keep my edits, take the rest</button>
          </div>
        </div>
      )}

      <div className="deal-layout">
        <form className="stack" onSubmit={save}>
          <div className="stage-steps" role="group" aria-label="Stage">
            {stages.map((s) => (
              <button type="button" key={s.id} disabled={!editable} className={`${s.kind} ${s.id === d.stage_id ? "on" : ""} ${s.position < (stages.find((x) => x.id === d.stage_id)?.position ?? 0) && s.kind === "open" ? "past" : ""}`}
                onClick={() => s.id !== d.stage_id && moveTo(s.id)}>{s.name}</button>
            ))}
          </div>
          {d.stage_kind === "lost" && d.lost_reason && <p className="muted">Lost: {d.lost_reason}</p>}
          <fieldset disabled={!editable} className="grid-form">
            <Field label="Title"><input value={draft.title} onChange={set("title")} required maxLength={120} /></Field>
            <Field label={`Value, ${cur}`}><input inputMode="decimal" value={draft.value} onChange={set("value")} /></Field>
            <Field label="Company">
              <select value={draft.company_id ?? ""} onChange={(e) => setDraft({ ...draft, company_id: e.target.value || null, contact_id: null })}>
                <option value="">—</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
            <Field label="Contact">
              <select value={draft.contact_id ?? ""} onChange={set("contact_id")} disabled={!draft.company_id}>
                <option value="">—</option>{(contacts.data?.items ?? []).map((c) => <option key={c.id} value={c.id}>{c.first_name} {c.last_name}</option>)}
              </select>
            </Field>
            <Field label="Owner"><MemberSelect members={members} value={draft.owner_id} onChange={(v) => setDraft({ ...draft, owner_id: v })} /></Field>
            <Field label="Expected close"><input type="date" value={draft.expected_close} onChange={set("expected_close")} /></Field>
          </fieldset>
          <Errors error={error} />
          <div className="row">
            {editable ? <button className="primary" disabled={!dirty || saving}>{saving ? "Saving…" : dirty ? "Save changes" : "Saved"}</button>
              : <span className="muted small">Only {d.owner} or a manager can edit this deal.</span>}
            {dirty && <button type="button" onClick={() => setDraft(toDraft(d))}>Discard</button>}
            <span className="spacer" />
            {d.company_id && <button type="button" className="link" onClick={() => go(`company-${d.company_id}`)}>Open company</button>}
            {atLeast(session.user.role, "manager") && <ConfirmButton onConfirm={async () => { await api.deleteDeal(d.id); toast("Deal deleted"); onClose(); }} />}
          </div>
          <p className="muted small">Version {d.version} · created {date(d.created_at)} · {money(Math.floor((d.value_cents * d.probability) / 100), cur)} weighted ({d.probability}%)</p>
        </form>

        <aside className="deal-side">
          <Activities dealId={d.id} activities={d.activities} onChange={deal.reload} />
          <h3>Stage history</h3>
          <ol className="timeline">
            {d.history.map((h, i) => (
              <li key={i}>
                <span className="dot" />
                <span>{h.from_stage ? <>{h.from_stage} → <b>{h.to_stage}</b></> : <>Created in <b>{h.to_stage}</b></>}</span>
                <small className="muted">{h.by ?? "someone"} · {ago(h.changed_at)}</small>
              </li>
            ))}
          </ol>
        </aside>
      </div>
    </Drawer>
  );
}

function fmt(k: string, v: unknown, cur: string) {
  if (v == null || v === "") return "—";
  if (k === "value_cents") return money(Number(v), cur);
  if (k === "expected_close") return date(String(v));
  return String(v);
}

function Activities({ dealId, activities, onChange }: { dealId: string; activities: DealDetail["activities"]; onChange: () => void }) {
  const { api, toast } = useApp();
  const [kind, setKind] = useState<ActivityKind>("call");
  const [subject, setSubject] = useState("");
  const [when, setWhen] = useState(() => nextSlot(true));

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!subject.trim()) return;
    try {
      await api.createActivity({ kind, subject, deal_id: dealId, due_at: kind === "note" ? null : new Date(when).toISOString() });
      setSubject("");
      onChange();
    } catch (err) { toast(errorText(err), "bad"); }
  }
  async function toggle(id: string, done: boolean) {
    try { await api.updateActivity(id, { done }); onChange(); } catch (err) { toast(errorText(err), "bad"); }
  }

  return (
    <section>
      <h3>Activity</h3>
      <form className="quick-add" onSubmit={add}>
        <div className="chips">
          {(["call", "meeting", "email", "task", "note"] as ActivityKind[]).map((k) => (
            <button type="button" key={k} className={`chip ${k === kind ? "on" : ""}`} onClick={() => setKind(k)}><KindBadge kind={k} /> {k}</button>
          ))}
        </div>
        <div className="row">
          <input placeholder={kind === "note" ? "Write a note…" : `What's the ${kind} about?`} value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} aria-label="Subject" />
          {kind !== "note" && <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} aria-label="Due" />}
          <button className="primary">Add</button>
        </div>
      </form>
      <ul className="activity-list">
        {activities.map((a) => {
          const dueInfo = due(a.due_at);
          return (
            <li key={a.id} className={a.done_at ? "done" : ""}>
              {a.kind === "note" ? <KindBadge kind="note" /> : <input type="checkbox" checked={!!a.done_at} onChange={(e) => toggle(a.id, e.target.checked)} aria-label={`Done: ${a.subject}`} />}
              <div>
                <span>{a.subject}</span>
                <small className="muted">
                  {a.kind !== "note" && !a.done_at && <span className={dueInfo.tone}>{dueInfo.text} · </span>}
                  {a.done_at && <span>done {date(a.done_at)} · </span>}
                  <Avatar name={a.assignee} size={14} /> {a.assignee} · {a.kind}
                </small>
              </div>
            </li>
          );
        })}
        {!activities.length && <li className="muted small">No calls, meetings or notes yet.</li>}
      </ul>
    </section>
  );
}

export function NewDealForm({ onDone, companyId }: { onDone: (d: Deal) => void; companyId?: string }) {
  const { api, session, toast } = useApp();
  const { members, companies, stages } = useLookups();
  const [f, setF] = useState({ title: "", value: "", company_id: companyId ?? "", owner_id: session.user.id, stage_id: "", expected_close: "" });
  const [error, setError] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    const body: NewDeal = {
      title: f.title, value_cents: Math.round(parseFloat(f.value.replace(",", ".") || "0") * 100), company_id: f.company_id || null,
      owner_id: f.owner_id, stage_id: f.stage_id || null, expected_close: f.expected_close || null,
    };
    try { const d = await api.createDeal(body); toast(`Deal "${d.title}" created`, "ok"); onDone(d); } catch (err) { setError(errorText(err)); }
  }
  return (
    <form className="stack" onSubmit={submit}>
      <Field label="Title"><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required maxLength={120} autoFocus placeholder="e.g. Online shop for Bottega" /></Field>
      <div className="grid-form">
        <Field label={`Value, ${session.org.currency}`}><input inputMode="decimal" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} placeholder="0" /></Field>
        <Field label="Stage">
          <select value={f.stage_id} onChange={(e) => setF({ ...f, stage_id: e.target.value })}>
            {stages.filter((s) => s.kind === "open").map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <Field label="Company">
          <select value={f.company_id} onChange={(e) => setF({ ...f, company_id: e.target.value })}>
            <option value="">—</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Owner"><MemberSelect members={members} value={f.owner_id} onChange={(v) => setF({ ...f, owner_id: v ?? session.user.id })} /></Field>
        <Field label="Expected close"><input type="date" value={f.expected_close} onChange={(e) => setF({ ...f, expected_close: e.target.value })} /></Field>
      </div>
      <Errors error={error} />
      <div className="row end"><button className="primary">Create deal</button></div>
    </form>
  );
}
