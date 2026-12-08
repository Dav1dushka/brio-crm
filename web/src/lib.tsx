import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Api, ApiError, LiveEvent, Session } from "./api/types";

// -- formatting -------------------------------------------------------------------------

export function money(cents: number, currency = "EUR", compact = false) {
  return new Intl.NumberFormat("en-GB", {
    style: "currency", currency, maximumFractionDigits: compact || cents % 100 === 0 ? 0 : 2,
    notation: compact && Math.abs(cents) >= 1_000_000 ? "compact" : "standard",
  }).format(cents / 100);
}

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function date(value: string | null | undefined) {
  if (!value) return "—";
  const d = new Date(value.length === 10 ? value + "T12:00:00" : value);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** A datetime-local value in the user's own time zone. */
export function localInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** A sensible default due time: today at 15:00, or the next full hour if that has passed, or tomorrow morning. */
export function nextSlot(tomorrow = false, now = new Date()) {
  const d = new Date(now);
  d.setMinutes(0, 0, 0);
  if (!tomorrow) {
    if (now.getHours() < 15) { d.setHours(15); return localInput(d); }
    if (now.getHours() < 22) { d.setHours(now.getHours() + 1); return localInput(d); }
  }
  d.setDate(d.getDate() + 1);
  d.setHours(10);
  return localInput(d);
}

/** "8 Dec" this year, "8 Dec 2025" otherwise: for tight spaces like board cards. */
export function shortDate(value: string | null | undefined) {
  if (!value) return "—";
  const d = new Date(value);
  return d.getFullYear() === new Date().getFullYear() ? `${d.getDate()} ${MONTHS[d.getMonth()]}` : date(value);
}

export function ago(value: string | null | undefined) {
  if (!value) return "";
  const s = (Date.now() - Date.parse(value)) / 1000;
  const future = s < 0;
  const a = Math.abs(s);
  const t = a < 60 ? "just now" : a < 3600 ? `${Math.round(a / 60)} min` : a < 86400 ? `${Math.round(a / 3600)} h` : `${Math.round(a / 86400)} d`;
  return t === "just now" ? t : future ? `in ${t}` : `${t} ago`;
}

export function due(value: string | null) {
  if (!value) return { text: "no date", tone: "" };
  const d = new Date(value);
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const diff = Math.floor((d.getTime() - start.getTime()) / 86_400_000);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (diff < 0) return { text: `${-diff} d overdue`, tone: "bad" };
  if (diff === 0) return { text: `today ${time}`, tone: "warn" };
  if (diff === 1) return { text: `tomorrow ${time}`, tone: "" };
  return { text: date(value), tone: "" };
}

export const initials = (name: string | null | undefined) =>
  (name ?? "?").split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join("");

export const errorText = (e: unknown) => (e instanceof Error ? e.message : "something went wrong");

/** A position between two neighbours, for dropping a card into a column. */
export function between(before: number | undefined, after: number | undefined) {
  if (before === undefined && after === undefined) return 0;
  if (before === undefined) return after! - 1000;
  if (after === undefined) return before + 1000;
  return (before + after) / 2;
}

// -- app context ------------------------------------------------------------------------

interface Ctx {
  api: Api;
  session: Session;
  setSession: (s: Session | null) => void;
  toast: (text: string, tone?: "ok" | "bad" | "live") => void;
  onLive: (fn: (e: LiveEvent) => void) => () => void;
}
export const AppContext = createContext<Ctx>(null as unknown as Ctx);
export const useApp = () => useContext(AppContext);

/**
 * Load data and keep it fresh: reloads when the inputs change, and when a live event says that
 * something this view shows has changed (filter by event type prefix, e.g. ["deal", "activity"]).
 */
export function useData<T>(load: () => Promise<T>, deps: unknown[], liveTypes: string[] = []) {
  const { onLive } = useApp();
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const n = ++seq.current; // ignore answers that arrive after a newer request
    try {
      const value = await loadRef.current();
      if (n === seq.current) { setData(value); setError(""); }
    } catch (e) {
      if (n === seq.current) setError(errorText(e));
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => { setLoading(true); reload(); }, deps); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!liveTypes.length) return;
    return onLive((e) => { if (liveTypes.some((t) => e.type.startsWith(t))) reload(); });
  }, [liveTypes.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  return { data, setData, error, loading, reload };
}

export function useDebounced<T>(value: T, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/** "#company-<uuid>" -> ["company", "<uuid>"]; plain #names only, as artifact viewers require. */
export function useRoute(): [string, string] {
  const read = (): [string, string] => {
    const h = location.hash.replace(/^#\/?/, "");
    const i = h.indexOf("-");
    return i === -1 ? [h || "dashboard", ""] : [h.slice(0, i), h.slice(i + 1)];
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

export const go = (hash: string) => { location.hash = hash; };

export function useHotkey(key: string, fn: (e: KeyboardEvent) => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const [mod, k] = key.includes("+") ? key.split("+") : ["", key];
      if (mod === "mod" && !(e.metaKey || e.ctrlKey)) return;
      if (e.key.toLowerCase() === k.toLowerCase()) ref.current(e);
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [key]);
}

export function Errors({ error }: { error?: string | null }) {
  return error ? <p className="error" role="alert">{error}</p> : null;
}

export function Loading({ what = "Loading" }: { what?: string }) {
  return <div className="loading" aria-live="polite"><span className="spinner" />{what}…</div>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><strong>{title}</strong>{children && <p>{children}</p>}</div>;
}

export { ApiError };
