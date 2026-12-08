import { DragEvent, useMemo, useState } from "react";
import { ApiError, atLeast, Deal, Stage } from "../api/types";
import { ago, between, date, Empty, shortDate, errorText, Errors, go, Loading, money, useApp, useData, useDebounced } from "../lib";
import { Avatar, Field, Modal } from "../ui";
import { DealDrawer, NewDealForm } from "./DealDrawer";

export function Pipeline({ openId }: { openId?: string }) {
  const { api, session, toast } = useApp();
  const [q, setQ] = useState("");
  const [mine, setMine] = useState(false);
  const query = useDebounced(q);
  const stages = useData(() => api.stages(), []);
  const board = useData(() => api.deals(query, mine ? session.user.id : undefined), [query, mine], ["deal"]);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ stage: string; index: number } | null>(null);
  const [lost, setLost] = useState<{ deal: Deal; stage: Stage; position: number } | null>(null);
  const [creating, setCreating] = useState(false);
  const cur = session.org.currency;

  const columns = useMemo(() => {
    const deals = board.data ?? [];
    return (stages.data ?? []).map((s) => ({ stage: s, deals: deals.filter((d) => d.stage_id === s.id).sort((a, b) => a.position - b.position) }));
  }, [board.data, stages.data]);

  const canMove = (d: Deal) => atLeast(session.user.role, "manager") || d.owner_id === session.user.id;

  async function move(deal: Deal, stage: Stage, position: number, lostReason?: string) {
    const before = board.data ?? [];
    // optimistic: the card lands at once, and goes back if the server says no
    board.setData(before.map((d) => (d.id === deal.id ? { ...d, stage_id: stage.id, stage: stage.name, stage_kind: stage.kind, position } : d)));
    try {
      const saved = await api.moveDeal(deal.id, { version: deal.version, stage_id: stage.id, position, lost_reason: lostReason ?? null });
      board.setData((list) => (list ?? []).map((d) => (d.id === saved.id ? saved : d)));
      if (stage.kind === "won") toast(`🎉 ${deal.title} won: ${money(deal.value_cents, cur)}`, "ok");
    } catch (e) {
      board.setData(before);
      if (e instanceof ApiError && e.status === 409) {
        toast("Someone moved or edited this deal a moment ago. The board is up to date now, try again.", "bad");
        board.reload();
      } else toast(errorText(e), "bad");
    }
  }

  // touch screens and keyboards can't drag: they move a card to the end of another column
  function moveTo(deal: Deal, stage: Stage) {
    if (stage.id === deal.stage_id) return;
    const target = columns.find((c) => c.stage.id === stage.id)?.deals ?? [];
    const position = between(target[target.length - 1]?.position, undefined);
    if (stage.kind === "lost") setLost({ deal, stage, position });
    else move(deal, stage, position);
  }

  function onCardKey(e: { key: string; altKey: boolean; preventDefault(): void }, deal: Deal) {
    if (e.key === "Enter") return go(`deal-${deal.id}`);
    if (!e.altKey || (e.key !== "ArrowRight" && e.key !== "ArrowLeft") || !canMove(deal)) return;
    e.preventDefault();
    const list = stages.data ?? [];
    const next = list[list.findIndex((s) => s.id === deal.stage_id) + (e.key === "ArrowRight" ? 1 : -1)];
    if (next) moveTo(deal, next);
  }

  function onDragOver(e: DragEvent, stageId: string, cards: Deal[]) {
    e.preventDefault();
    const els = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("[data-card]")];
    let index = els.findIndex((el) => e.clientY < el.getBoundingClientRect().top + el.offsetHeight / 2);
    if (index === -1) index = cards.length;
    if (drop?.stage !== stageId || drop.index !== index) setDrop({ stage: stageId, index });
  }

  function onDrop(e: DragEvent, stage: Stage, cards: Deal[]) {
    e.preventDefault();
    const deal = (board.data ?? []).find((d) => d.id === dragging);
    setDragging(null);
    setDrop(null);
    if (!deal || !drop) return;
    const others = cards.filter((c) => c.id !== deal.id);
    const index = Math.min(drop.index - (cards.findIndex((c) => c.id === deal.id) !== -1 && cards.findIndex((c) => c.id === deal.id) < drop.index ? 1 : 0), others.length);
    const position = between(others[index - 1]?.position, others[index]?.position);
    if (deal.stage_id === stage.id && Math.abs(position - deal.position) < 1e-9) return;
    if (stage.kind === "lost" && deal.stage_id !== stage.id) setLost({ deal, stage, position });
    else move(deal, stage, position);
  }

  if (!stages.data || !board.data) return board.error || stages.error ? <Errors error={board.error || stages.error} /> : <Loading what="Loading the board" />;
  const openValue = (board.data ?? []).filter((d) => d.stage_kind === "open").reduce((a, d) => a + d.value_cents, 0);

  return (
    <div className="page pipeline">
      <header className="page-head">
        <div>
          <h1>Pipeline</h1>
          <p className="muted">{money(openValue, cur)} open · <span className="hint-mouse">drag a card to move it</span><span className="hint-touch">pick a stage on a card to move it</span> · closed deals stay here for 30 days</p>
        </div>
        <div className="actions">
          <input type="search" placeholder="Filter deals or companies" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter deals" />
          <label className="check"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Only mine</label>
          <button className="primary" onClick={() => setCreating(true)}>+ New deal</button>
        </div>
      </header>

      <div className="board" onDragEnd={() => { setDragging(null); setDrop(null); }}>
        {columns.map(({ stage, deals }) => {
          const total = deals.reduce((a, d) => a + d.value_cents, 0);
          return (
            <section key={stage.id} className={`column ${stage.kind} ${drop?.stage === stage.id ? "over" : ""}`}
              onDragOver={(e) => onDragOver(e, stage.id, deals)} onDrop={(e) => onDrop(e, stage, deals)} aria-label={`${stage.name} column`}>
              <header>
                <h2>{stage.name}<span className="count">{deals.length}</span></h2>
                <span className="muted small">{money(total, cur, true)}{stage.kind === "open" ? ` · ${stage.probability}%` : ""}</span>
              </header>
              <div className="cards">
                {deals.map((d, i) => (
                  <div key={d.id}>
                    {drop?.stage === stage.id && drop.index === i && <div className="drop-slot" />}
                    <article data-card className={`deal-card ${dragging === d.id ? "dragging" : ""}`} draggable={canMove(d)}
                      onDragStart={(e) => { e.dataTransfer.setData("text/plain", d.id); e.dataTransfer.effectAllowed = "move"; setDragging(d.id); }}
                      onClick={() => go(`deal-${d.id}`)} tabIndex={0} onKeyDown={(e) => onCardKey(e, d)}
                      aria-label={`${d.title}, ${money(d.value_cents, cur)}${canMove(d) ? ". Alt and arrow keys move it between stages" : ""}`}>
                      <strong>{d.title}</strong>
                      <span className="muted small">{d.company ?? "No company"}</span>
                      <footer>
                        <span className="value">{money(d.value_cents, cur, true)}</span>
                        <span className="muted small" title={d.stage_since ? `in this stage since ${date(d.stage_since)}` : ""}>
                          {d.stage_kind === "open" ? ago(d.stage_since) : shortDate(d.closed_at)}
                        </span>
                        <Avatar name={d.owner} size={22} />
                      </footer>
                      {canMove(d) && (
                        <select className="move-select" value={d.stage_id} aria-label={`Move ${d.title} to stage`}
                          onClick={(e) => e.stopPropagation()} onChange={(e) => moveTo(d, stages.data!.find((s) => s.id === e.target.value)!)}>
                          {stages.data!.map((s) => <option key={s.id} value={s.id}>{s.id === d.stage_id ? `Stage: ${s.name}` : `Move to ${s.name}`}</option>)}
                        </select>
                      )}
                    </article>
                  </div>
                ))}
                {drop?.stage === stage.id && drop.index === deals.length && <div className="drop-slot" />}
                {!deals.length && !(drop?.stage === stage.id) && <p className="column-empty">Drop a deal here</p>}
              </div>
            </section>
          );
        })}
      </div>
      {!board.data.length && <Empty title="No deals match">Clear the filter, or create the first deal.</Empty>}

      {lost && <LostReason onCancel={() => setLost(null)} onConfirm={(reason) => { move(lost.deal, lost.stage, lost.position, reason); setLost(null); }} />}
      {creating && <Modal title="New deal" onClose={() => setCreating(false)}><NewDealForm onDone={(d) => { setCreating(false); board.reload(); go(`deal-${d.id}`); }} /></Modal>}
      {openId && <DealDrawer id={openId} onClose={() => go("pipeline")} />}
    </div>
  );
}

function LostReason({ onConfirm, onCancel }: { onConfirm: (reason: string) => void; onCancel: () => void }) {
  const reasons = ["Too expensive", "Chose a competitor", "Project postponed", "No response"];
  const [reason, setReason] = useState(reasons[0]);
  return (
    <Modal title="Why was it lost?" onClose={onCancel}>
      <p className="muted">The reason shows up in reports, so the team learns from it.</p>
      <div className="chips">{reasons.map((r) => <button key={r} className={`chip ${r === reason ? "on" : ""}`} onClick={() => setReason(r)}>{r}</button>)}</div>
      <Field label="Or write it"><input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} /></Field>
      <div className="row end"><button onClick={onCancel}>Cancel</button><button className="primary" onClick={() => onConfirm(reason)}>Mark as lost</button></div>
    </Modal>
  );
}
