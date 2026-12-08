import { Component, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { demoApi, resetDemo } from "./api/demo";
import { httpApi } from "./api/http";
import { Api, atLeast, LiveEvent, SearchHit, Session } from "./api/types";
import { AppContext, go, Loading, useApp, useDebounced, useHotkey, useRoute } from "./lib";
import "./styles.css";
import { Avatar, Logo } from "./ui";
import { Dashboard } from "./views/Dashboard";
import { Login } from "./views/Login";
import { Pipeline } from "./views/Pipeline";
import { Companies, Contacts } from "./views/Records";
import { Audit, Settings, Tasks, Team } from "./views/Work";

function Root() {
  const api: Api = useMemo(() => (BRIO_API === "demo" ? demoApi() : httpApi(BRIO_API)), []);
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [page, arg] = useRoute();

  useEffect(() => { api.restore().then(setSession, () => setSession(null)); }, [api]);

  if (session === undefined) return <div className="boot"><Logo size={40} /><Loading what="Opening Brio" /></div>;
  if (!session) {
    return <Login api={api} inviteToken={page === "invite" ? arg : undefined} onSession={(s) => { setSession(s); go("dashboard"); }} />;
  }
  return <Shell api={api} session={session} setSession={setSession} />;
}

interface Toast { id: number; text: string; tone: "ok" | "bad" | "live" | "" }

function Shell({ api, session, setSession }: { api: Api; session: Session; setSession: (s: Session | null) => void }) {
  const [page, arg] = useRoute();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [online, setOnline] = useState(false);
  const [searching, setSearching] = useState(false);
  const listeners = useRef(new Set<(e: LiveEvent) => void>());

  const toast = useCallback((text: string, tone: Toast["tone"] = "") => {
    const id = Math.random();
    setToasts((t) => [...t.slice(-3), { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === "bad" ? 6000 : 4000);
  }, []);

  const onLive = useCallback((fn: (e: LiveEvent) => void) => {
    listeners.current.add(fn);
    return () => { listeners.current.delete(fn); };
  }, []);

  useEffect(() => api.live((e) => {
    listeners.current.forEach((l) => l(e));
    // tell people what their colleagues just did
    if (e.by_id && e.by_id !== session.user.id && e.title) {
      const verb = e.type === "deal.moved" ? `moved ${e.title} to ${e.stage}${e.stage_kind === "won" ? " 🎉" : ""}`
        : e.type.endsWith(".created") ? `added ${e.title}` : e.type.endsWith(".deleted") ? `deleted ${e.title}`
        : e.type === "activity.updated" ? `updated the task “${e.title}”` : `updated ${e.title}`;
      toast(`${e.by} ${verb}`, "live");
    }
  }, setOnline), [api, session.user.id, toast]);

  useHotkey("mod+k", (e) => { e.preventDefault(); setSearching(true); });

  const nav = [
    { id: "dashboard", label: "Dashboard", icon: "◧" }, { id: "pipeline", label: "Pipeline", icon: "▥" },
    { id: "companies", label: "Companies", icon: "▤" }, { id: "contacts", label: "Contacts", icon: "☺" },
    { id: "tasks", label: "Tasks", icon: "✓" }, { id: "team", label: "Team", icon: "◍" },
    ...(atLeast(session.user.role, "manager") ? [{ id: "audit", label: "Audit log", icon: "≡" }] : []),
    { id: "settings", label: "Settings", icon: "⚙" },
  ];
  const section = page === "deal" ? "pipeline" : page === "company" ? "companies" : page === "contact" ? "contacts" : page;

  let view: ReactNode;
  if (page === "pipeline" || page === "deal") view = <Pipeline openId={page === "deal" ? arg : undefined} />;
  else if (page === "companies" || page === "company") view = <Companies openId={page === "company" ? arg : undefined} />;
  else if (page === "contacts" || page === "contact") view = <Contacts openId={page === "contact" ? arg : undefined} />;
  else if (page === "tasks") view = <Tasks />;
  else if (page === "team") view = <Team />;
  else if (page === "audit") view = <Audit />;
  else if (page === "settings") view = <Settings />;
  else view = <Dashboard />;

  return (
    <AppContext.Provider value={{ api, session, setSession, toast, onLive }}>
      <div className="app">
        <aside className="sidebar">
          <div className="brand-row"><Logo /><span>Brio</span></div>
          <p className="org-name">{session.org.name}</p>
          <nav>
            {nav.map((n) => (
              <a key={n.id} href={`#${n.id}`} className={section === n.id ? "on" : ""} aria-current={section === n.id ? "page" : undefined}>
                <span className="icon" aria-hidden>{n.icon}</span>{n.label}
              </a>
            ))}
          </nav>
          <div className="sidebar-foot">
            <span className={`live ${online ? "on" : ""}`}>{online ? "Live" : "Reconnecting…"}</span>
            {api.mode === "demo" && (
              <button className="link small" onClick={async () => { await api.logout(); resetDemo(); location.hash = ""; location.reload(); }}>Reset demo</button>
            )}
          </div>
        </aside>
        <div className="main">
          <header className="topbar">
            <button className="search-btn" onClick={() => setSearching(true)}><span>Search companies, people, deals…</span><kbd>Ctrl K</kbd></button>
            <span className="spacer" />
            <span className="me"><Avatar name={session.user.name} /><span>{session.user.name}<small>{session.user.role}</small></span></span>
          </header>
          <main><ErrorBoundary key={page}>{view}</ErrorBoundary></main>
        </div>
        {searching && <SearchPalette onClose={() => setSearching(false)} />}
        <div className="toasts" aria-live="polite">{toasts.map((t) => <div key={t.id} className={`toast ${t.tone}`}>{t.text}</div>)}</div>
      </div>
    </AppContext.Provider>
  );
}

function SearchPalette({ onClose }: { onClose: () => void }) {
  const { api } = useApp();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [active, setActive] = useState(0);
  const query = useDebounced(q, 150);
  useEffect(() => {
    if (!query.trim()) { setHits([]); return; }
    let live = true;
    api.search(query.trim()).then((h) => { if (live) { setHits(h); setActive(0); } }, () => undefined);
    return () => { live = false; };
  }, [query, api]);
  const open = (h: SearchHit) => { go(`${h.type}-${h.id}`); onClose(); };
  return (
    <div className="overlay center top" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-label="Search">
        <input autoFocus placeholder="Type a company, a person or a deal" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            if (e.key === "Enter" && hits[active]) open(hits[active]);
          }} aria-label="Search" />
        <ul>
          {hits.map((h, i) => (
            <li key={h.type + h.id} className={i === active ? "on" : ""} onMouseEnter={() => setActive(i)} onClick={() => open(h)}>
              <span className={`hit-type ${h.type}`}>{h.type}</span><span>{h.title}</span><span className="muted small">{h.subtitle}</span>
            </li>
          ))}
          {query && !hits.length && <li className="muted">Nothing found for “{query}”.</li>}
        </ul>
        <p className="muted small hint">↑ ↓ to choose · Enter to open · Esc to close</p>
      </div>
    </div>
  );
}

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    if (!this.state.error) return this.props.children;
    return <div className="page"><div className="card stack"><h2>This screen hit a bug.</h2><p className="muted">{this.state.error.message}</p><button className="primary" onClick={() => location.reload()}>Reload</button></div></div>;
  }
}

createRoot(document.getElementById("root")!).render(<Root />);
