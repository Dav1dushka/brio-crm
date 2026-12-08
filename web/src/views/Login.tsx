import { FormEvent, useState } from "react";
import { Api, Session } from "../api/types";
import { errorText } from "../lib";
import { Field, Logo } from "../ui";

type Mode = "signin" | "signup" | "invite";

const DEMO_USERS = [
  { email: "owner@brio.demo", name: "Elena", role: "owner: sees and changes everything" },
  { email: "manager@brio.demo", name: "Marco", role: "manager: all deals, no team settings" },
  { email: "sofia@brio.demo", name: "Sofia", role: "sales rep: edits only her own deals" },
];

export function Login({ api, onSession, inviteToken }: { api: Api; onSession: (s: Session) => void; inviteToken?: string }) {
  const [mode, setMode] = useState<Mode>(inviteToken ? "invite" : "signin");
  const [form, setForm] = useState({ org: "", name: "", email: "", password: "", token: inviteToken ?? "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function run(fn: () => Promise<Session>) {
    setBusy(true);
    setError("");
    try {
      onSession(await fn());
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (mode === "signin") run(() => api.login(form.email, form.password));
    else if (mode === "signup") run(() => api.register(form.org, form.name, form.email, form.password));
    else run(() => api.acceptInvite(form.token, form.name, form.password));
  }

  return (
    <div className="auth">
      <section className="auth-pitch">
        <div className="brand-row"><Logo size={36} onDark /><span>Brio</span></div>
        <h1>The CRM a small team actually keeps up to date.</h1>
        <p>Companies, contacts and a pipeline you drag deals across. Everyone sees changes the moment they happen, and nobody overwrites anybody.</p>
        <ul className="pitch-list">
          <li>Each organisation's data is walled off by PostgreSQL itself</li>
          <li>Live board: a colleague moves a deal, your screen moves it too</li>
          <li>Forecast, win rate and revenue by month, without a spreadsheet</li>
        </ul>
      </section>

      <section className="auth-card">
        {api.mode === "demo" && mode === "signin" && (
          <div className="demo-pick">
            <h2>Try the demo</h2>
            <p className="muted">A design agency with a year of sales. Pick who you are; each role sees different buttons.</p>
            {DEMO_USERS.map((u) => (
              <button key={u.email} className="demo-user" disabled={busy} onClick={() => run(() => api.login(u.email, "demo-password"))}>
                <strong>{u.name}</strong><span>{u.role}</span>
              </button>
            ))}
            <div className="or"><span>or sign in</span></div>
          </div>
        )}

        <form onSubmit={submit} className="stack">
          {mode !== "signin" || api.mode !== "demo" ? <h2>{mode === "signin" ? "Sign in" : mode === "signup" ? "Create your organisation" : "Join your team"}</h2> : null}
          {mode === "signup" && <Field label="Company name"><input value={form.org} onChange={set("org")} required maxLength={80} autoFocus /></Field>}
          {mode !== "signin" && <Field label="Your name"><input value={form.name} onChange={set("name")} required maxLength={80} autoComplete="name" /></Field>}
          {mode === "invite" && !inviteToken && <Field label="Invite code"><input value={form.token} onChange={set("token")} required /></Field>}
          {mode !== "invite" && <Field label="Email"><input type="email" value={form.email} onChange={set("email")} required autoComplete="email" /></Field>}
          <Field label="Password" hint={mode === "signin" ? undefined : "at least 8 characters"}>
            <input type="password" value={form.password} onChange={set("password")} required minLength={mode === "signin" ? 1 : 8} autoComplete={mode === "signin" ? "current-password" : "new-password"} />
          </Field>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary big" disabled={busy}>{busy ? "One moment…" : mode === "signin" ? "Sign in" : mode === "signup" ? "Create organisation" : "Join"}</button>
          <p className="switch-mode">
            {mode === "signin" ? <>New here? <button type="button" className="link" onClick={() => setMode("signup")}>Create an organisation</button></>
              : <>Already have an account? <button type="button" className="link" onClick={() => setMode("signin")}>Sign in</button></>}
          </p>
        </form>
      </section>
    </div>
  );
}
