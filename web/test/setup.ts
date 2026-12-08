// The demo API is written for the browser; this gives it what it needs in Node.
const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
};
(globalThis as any).window = globalThis;
// Node's BroadcastChannel keeps the process alive; tests run in one tab anyway.
delete (globalThis as any).BroadcastChannel;

export function resetStorage() {
  store.clear();
}
