import { ReactNode, useEffect, useRef, useState } from "react";
import { ActivityKind, Member } from "./api/types";
import { initials } from "./lib";

export function Avatar({ name, size = 28 }: { name: string | null | undefined; size?: number }) {
  // a stable colour per person, from a small palette that works on white
  const palette = ["#4f46e5", "#0f766e", "#b45309", "#be185d", "#1d4ed8", "#7c3aed", "#15803d", "#c2410c"];
  const hash = [...(name ?? "")].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.38, background: palette[hash % palette.length] }} title={name ?? ""} aria-hidden>
      {initials(name)}
    </span>
  );
}

export function Drawer({ title, onClose, children, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const on = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", on);
    return () => { removeEventListener("keydown", on); prev?.focus(); };
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`drawer ${wide ? "wide" : ""}`} role="dialog" aria-modal="true" tabIndex={-1} ref={ref}>
        <header className="drawer-head">
          <h2>{title}</h2>
          <button className="icon" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <div className="drawer-body">{children}</div>
      </div>
    </div>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [onClose]);
  return (
    <div className="overlay center" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <header className="drawer-head"><h2>{title}</h2><button className="icon" onClick={onClose} aria-label="Close">✕</button></header>
        <div className="drawer-body">{children}</div>
      </div>
    </div>
  );
}

/** Delete with a second click instead of window.confirm, which embedded viewers block. */
export function ConfirmButton({ onConfirm, children, label = "Delete" }: { onConfirm: () => void; children?: ReactNode; label?: string }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3500);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button className={`danger ${armed ? "armed" : ""}`} onClick={() => (armed ? onConfirm() : setArmed(true))}>
      {armed ? "Click again to confirm" : children ?? label}
    </button>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small className="muted">{hint}</small>}
    </label>
  );
}

export function MemberSelect({ members, value, onChange, allowNone, label = "Owner" }: {
  members: Member[]; value: string | null; onChange: (id: string | null) => void; allowNone?: boolean; label?: string;
}) {
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} aria-label={label}>
      {allowNone && <option value="">—</option>}
      {members.filter((m) => m.active || m.id === value).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
    </select>
  );
}

export const KIND_ICON: Record<ActivityKind, string> = { call: "☎", meeting: "◷", email: "✉", task: "✓", note: "✎" };

export function KindBadge({ kind }: { kind: ActivityKind }) {
  return <span className={`kind kind-${kind}`} title={kind}>{KIND_ICON[kind]}</span>;
}

export function Bar({ value, max, tone = "" }: { value: number; max: number; tone?: string }) {
  return <span className={`bar ${tone}`}><i style={{ width: `${max ? Math.max(2, (value / max) * 100) : 0}%` }} /></span>;
}

export function Logo({ size = 28, onDark = false }: { size?: number; onDark?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="8" fill={onDark ? "#262e36" : "#101418"} stroke={onDark ? "#3a444f" : "none"} />
      <path d="M9 23V9h7.2c3 0 4.8 1.5 4.8 3.7 0 1.5-.9 2.6-2.2 3 1.7.3 2.9 1.6 2.9 3.4 0 2.5-2 3.9-5.2 3.9H9z" fill="#ffd84a" />
      <circle cx="24.5" cy="23" r="1.8" fill="#ffd84a" />
    </svg>
  );
}
