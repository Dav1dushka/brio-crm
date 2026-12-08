import { Dashboard as Data } from "../api/types";
import { Errors, go, Loading, money, MONTHS, useApp, useData } from "../lib";
import { Avatar, Bar } from "../ui";

export function Dashboard() {
  const { api, session } = useApp();
  const { data, error } = useData(() => api.dashboard(), [], ["deal", "activity"]);
  const cur = session.org.currency;
  if (!data) return error ? <Errors error={error} /> : <Loading what="Crunching the numbers" />;
  const k = data.kpi;
  const open = data.pipeline.filter((s) => s.kind === "open");
  const maxStage = Math.max(1, ...open.map((s) => s.value_cents));
  const maxLeader = Math.max(1, ...data.leaders.map((l) => l.won_cents));
  const firstName = session.user.name.split(" ")[0];

  return (
    <div className="page dashboard">
      <header className="page-head">
        <div>
          <h1>Good {greeting()}, {firstName}</h1>
          <p className="muted">
            {k.my_tasks_today || k.my_tasks_overdue
              ? <>You have <button className="link" onClick={() => go("tasks")}>{k.my_tasks_today} tasks today{k.my_tasks_overdue ? ` and ${k.my_tasks_overdue} overdue` : ""}</button>.</>
              : "Nothing due today. A good day to call a lead."}
          </p>
        </div>
      </header>

      <section className="kpis">
        <div className="kpi hero">
          <span>Weighted forecast</span>
          <strong>{money(k.forecast_cents, cur, true)}</strong>
          <small>open pipeline × each stage's probability</small>
        </div>
        <Kpi label="Open pipeline" value={money(k.open_value_cents, cur, true)} sub={`${k.open_deals} deals`} />
        <Kpi label="Won this month" value={money(k.won_this_month_cents, cur, true)} />
        <Kpi label="Win rate, 90 days" value={k.win_rate == null ? "—" : `${Math.round(k.win_rate * 100)}%`} sub={k.avg_days_to_win ? `${Math.round(k.avg_days_to_win)} days to win on average` : undefined} />
      </section>

      <div className="grid-2">
        <section className="card">
          <h2>Pipeline by stage</h2>
          <ul className="stage-bars">
            {open.map((s) => (
              <li key={s.id}>
                <span className="name">{s.name}<small>{s.probability}%</small></span>
                <Bar value={s.value_cents} max={maxStage} />
                <span className="num">{money(s.value_cents, cur, true)}</span>
                <span className="num muted">{s.deals}</span>
              </li>
            ))}
          </ul>
          <button className="link" onClick={() => go("pipeline")}>Open the board →</button>
        </section>

        <section className="card">
          <h2>Won revenue, last 12 months</h2>
          <MonthChart months={data.months} currency={cur} />
        </section>

        <section className="card">
          <h2>Funnel</h2>
          <p className="muted small">How many deals ever reached each stage.</p>
          <Funnel funnel={data.funnel} />
        </section>

        <section className="card">
          <h2>This quarter's leaders</h2>
          <ul className="leaders">
            {data.leaders.map((l, i) => (
              <li key={l.id}>
                <span className="rank">{i + 1}</span>
                <Avatar name={l.name} />
                <span className="name">{l.name}<small>{l.open_deals} open</small></span>
                <Bar value={l.won_cents} max={maxLeader} tone="gold" />
                <span className="num">{money(l.won_cents, cur, true)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return <div className="kpi"><span>{label}</span><strong>{value}</strong>{sub && <small>{sub}</small>}</div>;
}

function MonthChart({ months, currency }: { months: Data["months"]; currency: string }) {
  const max = Math.max(1, ...months.map((m) => m.won_cents));
  return (
    <div className="months" role="img" aria-label="Won revenue per month">
      {months.map((m) => {
        const label = MONTHS[Number(m.month.slice(5, 7)) - 1];
        return (
          <div key={m.month} className="month" title={`${label}: ${money(m.won_cents, currency)} from ${m.won_deals} deals`}>
            <span className="val">{m.won_cents ? money(m.won_cents, currency, true) : ""}</span>
            <i style={{ height: `${(m.won_cents / max) * 100}%` }} />
            <span className="lbl">{label}</span>
          </div>
        );
      })}
    </div>
  );
}

function Funnel({ funnel }: { funnel: Data["funnel"] }) {
  const top = Math.max(1, funnel[0]?.reached ?? 1);
  return (
    <ol className="funnel">
      {funnel.map((f, i) => {
        const prev = i ? funnel[i - 1].reached : f.reached;
        return (
          <li key={f.name}>
            <span className="fbar" style={{ width: `${Math.max(6, (f.reached / top) * 100)}%` }}>{f.name}</span>
            <span className="num">{f.reached}</span>
            <span className="num muted">{i && prev ? `${Math.round((f.reached / prev) * 100)}%` : ""}</span>
          </li>
        );
      })}
    </ol>
  );
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "morning" : h < 18 ? "afternoon" : "evening";
}
