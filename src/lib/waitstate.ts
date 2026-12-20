// The Flares pane's answer state (it was the Waiting pane's): the short ID of each item (Q7), the captain's
// priority tier for it, a deferral date, and the results of recent answers.
// It lives in the flares's data directory (WAITING_STATE), never in
// Firstmate's records; nothing here reads or writes state/ or data/backlog.md.
//
// An item is known by a key made from what Firstmate's records give it (the
// task and decision key, or the held task), so the same question keeps the same
// ID across refreshes and restarts. An ID is never reused: a question that
// is answered and later asked again under the same key is a new item, Q-next.
// Pure functions over the state; the pane and its tests share them.

import { existsSync, readFileSync } from "node:fs";
import { withLock, writeAtomic } from "./lockedfile";
import { cfg } from "./config";
import type { WaitKind, Waiting } from "./waiting";

// The priority tiers are status.tiers in flares.toml (P1, P2, P3 by default),
// most important first; status.default_tier is the one an ask has until set.
export type Tier = string;
export const tiers = (): Tier[] => cfg().status.tiers;
export const defaultTier = (): Tier => cfg().status.default_tier;

export interface Entry {
  id: number;
  tier?: Tier; // unset: the default tier
  until?: string; // deferred to this date (YYYY-MM-DD), shown again from it
  missing?: number; // refreshes in a row it was not among the items
  gone?: boolean; // went away (answered or resolved elsewhere); a new ask is a new ID
}

export interface Result {
  at: number; // epoch ms
  id: number;
  ok: boolean;
  what: string; // "answered", "released", "deferred to 2026-12-01", …
  detail: string; // the script's own words, or why it was refused
}

export interface WaitState {
  next: number; // the next ID to hand out
  items: Record<string, Entry>; // by itemKey
  results: Result[]; // newest last
}

// An item missing this many refreshes in a row is gone: one failed read
// (a status file replaced mid-refresh) must not retire an ID.
// (status.gone_after, status.keep_results and status.keep_gone are the limits.)

export const emptyState = (): WaitState => ({ next: 1, items: {}, results: [] });

// What names the item in Firstmate's records.
export function itemKey(w: Pick<Waiting, "kind" | "task" | "key">): string {
  return w.kind === "decision" || w.kind === "blocked" ? `ask:${w.task}#${w.key ?? "default"}` : `${w.kind}:${w.task}`;
}

export const idText = (id: number) => `Q${id}`;

// "Q7", "q7" or "7" to the number; undefined for anything else.
export function parseId(s: string): number | undefined {
  const m = /^[Qq]?(\d+)$/.exec(s.trim());
  return m ? Number(m[1]) : undefined;
}

export function loadState(path: string): WaitState {
  try {
    if (!existsSync(path)) return emptyState();
    const j = JSON.parse(readFileSync(path, "utf8"));
    const items: Record<string, Entry> = {};
    for (const [k, e] of Object.entries<any>(j.items ?? {})) {
      if (!Number.isInteger(e?.id) || e.id < 1) continue;
      items[k] = {
        id: e.id,
        tier: tiers().includes(e.tier) ? e.tier : undefined,
        until: /^\d{4}-\d{2}-\d{2}$/.test(e.until ?? "") ? e.until : undefined,
        missing: Number.isInteger(e.missing) ? e.missing : undefined,
        gone: e.gone === true ? true : undefined,
      };
    }
    const top = Math.max(0, ...Object.values(items).map((e) => e.id), ...(j.results ?? []).map((r: any) => Number(r?.id) || 0));
    const results: Result[] = Array.isArray(j.results)
      ? j.results.filter((r: any) => r && Number.isInteger(r.id) && typeof r.what === "string").map((r: any) => ({
          at: Number(r.at) || 0, id: r.id, ok: r.ok === true, what: r.what, detail: String(r.detail ?? ""),
        }))
      : [];
    return { next: Math.max(Number.isInteger(j.next) ? j.next : 1, top + 1), items, results };
  } catch {
    // An unreadable file must not reset the numbering: keep what is there
    // and start over beside it.
    return emptyState();
  }
}

export function saveState(path: string, s: WaitState): void {
  writeAtomic(path, JSON.stringify(s, null, 2) + "\n");
}

// Every Flares pane shares this file, and each change (a tier, a deferral, a
// result, a new Q-number) is read-modify-write. So a change is made here and
// nowhere else: under a lock, on the file as it is NOW, not on the pane's earlier
// copy, so one pane never writes over another's edit. `change` returns the new
// state, or the state it was given when there is nothing to write. Returns what
// the file holds afterwards.
export function updateState(path: string, change: (s: WaitState) => WaitState): WaitState {
  return withLock(path, () => {
    const now = loadState(path);
    const next = change(now);
    if (next !== now) saveState(path, next);
    return next;
  });
}

// Bring the state in line with the items now waiting: new items get the next
// ID, items still there reset their absence count, items that stayed away for
// status.gone_after refreshes are marked gone, and a gone item that comes back gets a
// new ID. Returns the new state (the argument is not changed) and whether it
// differs from the argument, so the caller writes only when it must.
export function reconcile(s: WaitState, items: Pick<Waiting, "kind" | "task" | "key">[]): { state: WaitState; changed: boolean } {
  const next: WaitState = { next: s.next, items: {}, results: s.results };
  let changed = false;
  const here = new Set(items.map(itemKey));
  for (const [k, e] of Object.entries(s.items)) next.items[k] = { ...e };
  for (const k of here) {
    const e = next.items[k];
    if (!e || e.gone) {
      next.items[k] = { id: next.next++ };
      changed = true;
    } else if (e.missing) {
      delete e.missing;
      changed = true;
    }
  }
  for (const [k, e] of Object.entries(next.items)) {
    if (here.has(k) || e.gone) continue;
    e.missing = (e.missing ?? 0) + 1;
    if (e.missing >= cfg().status.gone_after) {
      e.gone = true;
      delete e.missing;
      delete e.until; // a deferral belongs to the item, not to the key
    }
    changed = true;
  }
  // Items long gone are forgotten, oldest first, so the file stays small; IDs
  // are never reused anyway (`next` only grows).
  const goneIds = Object.entries(next.items).filter(([, e]) => e.gone).sort((a, b) => a[1].id - b[1].id);
  for (const [k] of goneIds.slice(0, Math.max(0, goneIds.length - cfg().status.keep_gone))) {
    delete next.items[k];
    changed = true;
  }
  return { state: next, changed };
}

// An item as the pane shows it: Firstmate's record plus the pane's own.
export interface View extends Waiting {
  id: number;
  ref: string; // the item's key, for the detail
  tier: Tier;
  deferred?: string; // deferred to this date, still in the future
}

const todayText = (now: number) => {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
export { todayText };

// `s` is the state after reconcile. A deferral still in the future (by the
// local date) hides the item in the Deferred section; on its date the item is
// back. A hold Firstmate carries a date for (`hold-until`) counts too.
export function view(s: WaitState, items: Waiting[], now = Date.now()): View[] {
  const today = todayText(now);
  return items.flatMap((w) => {
    const ref = itemKey(w);
    const e = s.items[ref];
    if (!e) return [];
    const until = e.until ?? w.until;
    return [{ ...w, id: e.id, ref, tier: e.tier ?? defaultTier(), deferred: until && until > today ? until : undefined }];
  });
}

export const tierRank = (t: Tier) => tiers().indexOf(t);
export const KIND_RANK: Record<WaitKind, number> = { decision: 0, blocked: 1, hold: 2, approve: 3 };

// Most important first: tier, then the kind of ask, then oldest ID.
export const byImportance = (a: View, b: View) =>
  tierRank(a.tier) - tierRank(b.tier) || KIND_RANK[a.kind] - KIND_RANK[b.kind] || a.id - b.id;

export function setTier(s: WaitState, ref: string, tier: Tier): WaitState {
  const e = s.items[ref];
  if (!e) return s;
  return { ...s, items: { ...s.items, [ref]: { ...e, tier: tier === defaultTier() ? undefined : tier } } };
}

export function setUntil(s: WaitState, ref: string, until: string | undefined): WaitState {
  const e = s.items[ref];
  if (!e) return s;
  return { ...s, items: { ...s.items, [ref]: { ...e, until } } };
}

export function addResult(s: WaitState, r: Result): WaitState {
  return { ...s, results: [...s.results, r].slice(-cfg().status.keep_results) };
}

// The most recent result for an item, if any.
export const lastResult = (s: WaitState, id: number): Result | undefined => [...s.results].reverse().find((r) => r.id === id);

// A date the captain typed to its YYYY-MM-DD, or undefined: a full date,
// MM-DD (this year, else next), `+3` / `3d` days from today, `tomorrow`, or a
// weekday name for its next occurrence. Past dates are refused.
export function parseWhen(input: string, now = Date.now()): string | undefined {
  const t = input.trim().toLowerCase();
  const base = new Date(now);
  base.setHours(12, 0, 0, 0);
  const iso = (d: Date) => todayText(d.getTime());
  const days = (n: number) => iso(new Date(base.getTime() + n * 86400e3));
  let m: RegExpExecArray | null;
  let out: string | undefined;
  if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t))) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
    out = d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? t : undefined;
  } else if ((m = /^(\d{1,2})-(\d{1,2})$/.exec(t))) {
    for (const y of [base.getFullYear(), base.getFullYear() + 1]) {
      const d = new Date(y, Number(m[1]) - 1, Number(m[2]), 12);
      if (d.getMonth() !== Number(m[1]) - 1 || d.getDate() !== Number(m[2])) break;
      if (iso(d) > todayText(now)) {
        out = iso(d);
        break;
      }
    }
  } else if ((m = /^\+?(\d{1,3})d?$/.exec(t))) out = Number(m[1]) > 0 ? days(Number(m[1])) : undefined;
  else if (t === "tomorrow") out = days(1);
  else {
    const names = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
    const i = names.indexOf(t.slice(0, 3));
    const full = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
    if (i >= 0 && full[i].startsWith(t) && t.length >= 3) out = days(((i - base.getDay() + 6) % 7) + 1);
  }
  return out && out > todayText(now) ? out : undefined;
}
