import { cfg } from "../src/lib/config";
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  updateState,
  addResult, emptyState, itemKey, lastResult, loadState, parseId, parseWhen, reconcile, saveState, setTier, setUntil, view,
  type WaitState,
} from "../src/lib/waitstate";
import type { Waiting } from "../src/lib/waiting";

const ask = (task: string, key = "default", text = "?"): Waiting => ({ kind: "decision", project: "p", task, key, text });
const hold = (task: string, until?: string): Waiting => ({ kind: "hold", project: "p", task, text: "t", until });
const ids = (s: WaitState, items: Waiting[]) => items.map((w) => s.items[itemKey(w)].id);

test("the key is the task and decision key, or the held task", () => {
  expect(itemKey(ask("t1", "layout"))).toBe("ask:t1#layout");
  expect(itemKey({ kind: "blocked", task: "t1", key: "creds" })).toBe("ask:t1#creds");
  expect(itemKey({ kind: "decision", task: "t1" })).toBe("ask:t1#default");
  expect(itemKey(hold("h1"))).toBe("hold:h1");
  expect(itemKey({ kind: "approve", task: "m1" })).toBe("approve:m1");
});

test("parseId takes Q7, q7 and 7", () => {
  expect(parseId("Q7")).toBe(7);
  expect(parseId(" q12 ")).toBe(12);
  expect(parseId("9")).toBe(9);
  expect(parseId("Q")).toBeUndefined();
  expect(parseId("x7")).toBeUndefined();
});

test("IDs are handed out in order and stay with their item across refreshes", () => {
  const items = [ask("a"), ask("b", "k"), hold("h")];
  const one = reconcile(emptyState(), items);
  expect(one.changed).toBe(true);
  expect(ids(one.state, items)).toEqual([1, 2, 3]);
  const two = reconcile(one.state, [items[2], items[0], items[1]]); // another order, same items
  expect(two.changed).toBe(false);
  expect(ids(two.state, items)).toEqual([1, 2, 3]);
  const three = reconcile(two.state, [...items, ask("c")]);
  expect(three.state.items[itemKey(ask("c"))].id).toBe(4);
  expect(three.state.next).toBe(5);
});

test("an item missing a refresh or two keeps its ID; missing for good it is gone, and asked again it is new", () => {
  const a = ask("a");
  let s = reconcile(emptyState(), [a]).state;
  for (let i = 0; i < cfg().status.gone_after - 1; i++) s = reconcile(s, []).state;
  expect(s.items[itemKey(a)].gone).toBeUndefined();
  s = reconcile(s, [a]).state; // back: same item
  expect(s.items[itemKey(a)]).toEqual({ id: 1 });
  for (let i = 0; i < cfg().status.gone_after; i++) s = reconcile(s, []).state;
  expect(s.items[itemKey(a)].gone).toBe(true);
  s = reconcile(s, [a]).state;
  expect(s.items[itemKey(a)].id).toBe(2); // 1 is never reused
});

test("a gone item loses its deferral; a live one keeps tier and deferral", () => {
  const a = ask("a");
  let s = reconcile(emptyState(), [a]).state;
  s = setUntil(setTier(s, itemKey(a), "P1"), itemKey(a), "2099-01-01");
  s = reconcile(s, [a]).state;
  expect(s.items[itemKey(a)]).toEqual({ id: 1, tier: "P1", until: "2099-01-01" });
  for (let i = 0; i < cfg().status.gone_after; i++) s = reconcile(s, []).state;
  expect(s.items[itemKey(a)].until).toBeUndefined();
});

test("old gone items are forgotten beyond the cap, numbering unaffected", () => {
  let s = emptyState();
  const many = Array.from({ length: cfg().status.keep_gone + 5 }, (_, i) => ask(`t${i}`));
  s = reconcile(s, many).state;
  for (let i = 0; i < cfg().status.gone_after; i++) s = reconcile(s, []).state;
  expect(Object.keys(s.items).length).toBe(cfg().status.keep_gone);
  expect(s.next).toBe(cfg().status.keep_gone + 6);
});

test("tier P2 is the default and stored as nothing", () => {
  const a = ask("a");
  let s = reconcile(emptyState(), [a]).state;
  s = setTier(s, itemKey(a), "P3");
  expect(s.items[itemKey(a)].tier).toBe("P3");
  s = setTier(s, itemKey(a), "P2");
  expect(s.items[itemKey(a)].tier).toBeUndefined();
  expect(view(s, [a])[0].tier).toBe("P2");
});

test("view: ID, tier, and a deferral still ahead (the pane's own, or the hold's) hides the item", () => {
  const now = new Date(2026, 10, 25, 10).getTime();
  const items = [ask("a"), ask("b"), hold("h", "2026-12-20"), hold("g", "2026-11-25")];
  let s = reconcile(emptyState(), items).state;
  s = setUntil(s, itemKey(items[1]), "2026-11-26");
  const v = view(s, items, now);
  expect(v.map((x) => x.deferred)).toEqual([undefined, "2026-11-26", "2026-12-20", undefined]); // on its date it is back
  expect(v.map((x) => x.id)).toEqual([1, 2, 3, 4]);
});

test("the file round-trips, and a damaged or odd one starts clean without reusing IDs", () => {
  const dir = mkdtempSync(join(tmpdir(), "waitstate-"));
  try {
    const f = join(dir, "sub", "waiting.json");
    const a = ask("a");
    let s = reconcile(emptyState(), [a, hold("h")]).state;
    s = addResult(setTier(s, itemKey(a), "P1"), { at: 5, id: 1, ok: true, what: "answered", detail: "ok" });
    saveState(f, s);
    expect(loadState(f)).toEqual(s);
    expect(lastResult(s, 1)?.what).toBe("answered");
    expect(lastResult(s, 2)).toBeUndefined();
    writeFileSync(f, "{ not json");
    expect(loadState(f)).toEqual(emptyState());
    writeFileSync(f, JSON.stringify({ next: 2, items: { x: { id: 7, tier: "P9", until: "soon" }, y: { id: "z" } }, results: [{ id: 9, what: "x" }, 3] }));
    const odd = loadState(f);
    expect(odd.items).toEqual({ x: { id: 7 } });
    expect(odd.next).toBe(10); // past every ID the file mentions
    expect(loadState(join(dir, "missing.json"))).toEqual(emptyState());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("results keep the newest 30", () => {
  let s = emptyState();
  for (let i = 1; i <= 40; i++) s = addResult(s, { at: i, id: i, ok: true, what: "w", detail: "" });
  expect(s.results.length).toBe(30);
  expect(s.results[0].id).toBe(11);
});

test("parseWhen: dates, MM-DD, +n, tomorrow, weekday names; never the past", () => {
  const now = new Date(2026, 10, 25, 10).getTime(); // Wed 25 Nov 2026
  expect(parseWhen("2026-12-01", now)).toBe("2026-12-01");
  expect(parseWhen("2026-02-30", now)).toBeUndefined();
  expect(parseWhen("2026-11-25", now)).toBeUndefined(); // today is not a deferral
  expect(parseWhen("2026-11-01", now)).toBeUndefined();
  expect(parseWhen("12-3", now)).toBe("2026-12-03");
  expect(parseWhen("11-01", now)).toBe("2027-11-01"); // already past this year
  expect(parseWhen("+3", now)).toBe("2026-11-28");
  expect(parseWhen("3d", now)).toBe("2026-11-28");
  expect(parseWhen("0", now)).toBeUndefined();
  expect(parseWhen("tomorrow", now)).toBe("2026-11-26");
  expect(parseWhen("fri", now)).toBe("2026-11-27");
  expect(parseWhen("Wednesday", now)).toBe("2026-12-02"); // next one, not today
  expect(parseWhen("wedn", now)).toBe("2026-12-02");
  expect(parseWhen("we", now)).toBeUndefined();
  expect(parseWhen("later", now)).toBeUndefined();
  expect(parseWhen("", now)).toBeUndefined();
});

test("two panes changing the shared state keep each other's changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "wait-"));
  const path = join(dir, "waiting.json");
  try {
    const ask = { kind: "decision", task: "t", key: "k" } as Pick<Waiting, "kind" | "task" | "key">;
    const other = { kind: "decision", task: "u", key: "k" } as Pick<Waiting, "kind" | "task" | "key">;
    // Pane A numbers an ask and sets its tier; pane B, which read the file before
    // either, numbers another ask and adds a result.
    const ref = itemKey(ask);
    updateState(path, (s) => reconcile(s, [ask]).state);
    updateState(path, (s) => setTier(s, ref, "P1"));
    updateState(path, (s) => reconcile(s, [ask, other]).state);
    updateState(path, (s) => addResult(s, { at: 1, id: 1, ok: true, what: "answered", detail: "" }));
    const s = loadState(path);
    expect(s.items[ref].tier).toBe("P1"); // not reverted by the later change
    expect(s.items[itemKey(other)].id).toBe(2); // one Q sequence
    expect(s.results.length).toBe(1);
    // A change that returns its argument writes nothing, and a stale lock is cleared.
    mkdirSync(`${path}.lock`);
    utimesSync(`${path}.lock`, 1, 1);
    expect(updateState(path, (x) => x)).toEqual(s);
    expect(existsSync(`${path}.lock`)).toBe(false);
    expect(existsSync(`${path}.${process.pid}.tmp`)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
