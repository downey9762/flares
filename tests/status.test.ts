import { expect, test } from "bun:test";
import { buildRows, daysBefore, parseBacklog, parseCrewState, qText, type BacklogItem, type Inputs } from "../src/lib/status";
import { emptyState, reconcile, type WaitState } from "../src/lib/waitstate";
import { MERGE_REFUSED, planAnswer, planDefer } from "../src/lib/waitact";
import type { Project } from "../src/lib/projects";
import type { Waiting } from "../src/lib/waiting";

const enc = (s: string) => "fm-hold-v1:" + Buffer.from(s).toString("base64");
const BACKLOG = [
  "# Backlog",
  "",
  "## In flight",
  "- [ ] sample-task - Flares pane, one row per piece of work (repo: flares) (kind: ship) (since 2026-11-25)",
  "## Queued",
  `- [ ] atlas-codr - Decide the design review questions (repo: atlas) (kind: docs) (since 2026-11-03) (hold: ${enc("Pick one (A or B)")}) (hold-kind: captain)`,
  "  Captain hold set: 2026-11-03T14:33:24Z",
  "",
  "  Read the notes and decide.",
  "- [ ] atlas-merge - Merge the design review blocked-by: atlas-codr blocked-by: other-one (repo: atlas) (kind: docs) (since 2026-11-03)",
  "- [ ] zeta-wait - Waiting on licences (repo: zeta) (since 2026-11-03) (hold: vendor licences) (hold-kind: external)",
  "- [ ] plain - Something planned",
  "## Done",
  "- [x] shipped - Waiting pane compact https://github.com/o/flares/pull/46 (repo: flares) (kind: ship) (merged 2026-11-25)",
  "- [x] landed - Token rank (repo: system) (kind: ship) (done 2026-11-24)",
  "  Mode local-only, yolo off.",
  "  local main",
  "- [x] old - Long ago (repo: system) (done 2026-11-01)",
  "- [x] broke - Did not work (repo: system) (failed 2026-11-25)",
].join("\n");

test("backlog: sections, tags, title without trailing tags, blocked-by and link pulled out, hold decoded, notes kept", () => {
  const b = parseBacklog(BACKLOG);
  expect(b.map((x) => [x.id, x.section])).toEqual([
    ["sample-task", "flight"], ["atlas-codr", "queued"], ["atlas-merge", "queued"], ["zeta-wait", "queued"], ["plain", "queued"],
    ["shipped", "done"], ["landed", "done"], ["old", "done"], ["broke", "done"],
  ]);
  const by = (id: string) => b.find((x) => x.id === id)!;
  expect(by("sample-task")).toMatchObject({ title: "Flares pane, one row per piece of work", repo: "flares", kind: "ship", since: "2026-11-25" });
  expect(by("atlas-codr").hold).toEqual({ kind: "captain", reason: "Pick one (A or B)", until: undefined });
  expect(by("atlas-codr").notes).toEqual(["Captain hold set: 2026-11-03T14:33:24Z", "Read the notes and decide."]);
  expect(by("atlas-merge")).toMatchObject({ title: "Merge the design review", blockedBy: ["atlas-codr", "other-one"] });
  expect(by("shipped")).toMatchObject({ title: "Waiting pane compact", url: "https://github.com/o/flares/pull/46", finished: { what: "merged", date: "2026-11-25" } });
  expect(by("broke").finished).toEqual({ what: "failed", date: "2026-11-25" });
  expect(by("plain").hold).toBeUndefined();
  expect(parseBacklog("")).toEqual([]);
});

test("crew state: the script's line", () => {
  expect(parseCrewState("state: working · source: pane · harness busy (claude-hook)\n")).toEqual({ state: "working", source: "pane", detail: "harness busy (claude-hook)" });
  expect(parseCrewState("state: blocked · source: status-log · needs a call · more")).toMatchObject({ state: "blocked", detail: "needs a call · more" });
  expect(parseCrewState("state: unknown · source: none · no metadata for x")).toMatchObject({ state: "unknown", source: "none" });
  expect(parseCrewState("state: weird · source: none")).toMatchObject({ state: "unknown", detail: "" });
  expect(parseCrewState("garbage")).toBeUndefined();
});

const proj = (name: string, rank: number): Project => ({ name, rank, color: "#fff", tags: [] }) as Project;
const ATLAS = proj("ATLAS", 0), FLARES = proj("Flares", 1);
const groupOf = (_t: string, repo?: string) => (repo === "atlas" ? ATLAS : repo === "flares" ? FLARES : undefined);
const NOW = new Date(2026, 10, 25, 14, 0).getTime();
const hold: Waiting = { kind: "hold", project: "atlas", task: "atlas-codr", repo: "atlas", title: "Decide the design review questions", reason: "Pick one", text: "Decide the design review questions: Pick one" };
const wstate = (over: Partial<WaitState> = {}): WaitState => ({ ...emptyState(), items: { "hold:atlas-codr": { id: 7 } }, next: 8, ...over });
const inputs = (over: Partial<Inputs> = {}): Inputs => ({
  backlog: parseBacklog(BACKLOG), waiting: [hold], live: [{ id: "sample-task", repo: "flares", kind: "ship" }],
  crew: new Map([["sample-task", { state: "working", source: "pane", detail: "harness busy" }]]), wstate: wstate(), groupOf, now: NOW, ...over,
});

test("rows: waiting first with its Q, then working, planned, done newest first; old finished items left out", () => {
  const rows = buildRows(inputs());
  expect(rows.map((r) => [r.id, r.state])).toEqual([
    ["atlas-codr", "waiting"], ["sample-task", "progress"],
    ["atlas-merge", "planned"], ["plain", "planned"], ["zeta-wait", "planned"],
    ["broke", "done"], ["shipped", "done"], ["landed", "done"],
  ]);
  const w = rows[0];
  expect(qText(w)).toBe("Q7");
  expect(w).toMatchObject({ needs: "held: Pick one", tone: "hold", project: "ATLAS" });
  expect(rows[1]).toMatchObject({ needs: "harness busy", tone: "muted", project: "Flares" });
});

test("planned: blocked-by, external holds and deferrals say why; done: what, PR, delivery note", () => {
  const rows = buildRows(inputs({ wstate: wstate({ items: { "hold:atlas-codr": { id: 7, until: "2026-12-01" } } }) }));
  const by = (id: string) => rows.find((r) => r.id === id)!;
  expect(by("atlas-codr")).toMatchObject({ state: "planned", needs: "deferred to Dec 1", date: "2026-12-01", dateKind: "deferred", qs: [] });
  expect(by("atlas-merge").needs).toBe("after atlas-codr, other-one");
  expect(by("zeta-wait").needs).toBe("held: vendor licences");
  expect(by("plain")).toMatchObject({ needs: "", tone: "none" });
  expect(by("shipped")).toMatchObject({ needs: "merged · PR #46", date: "2026-11-25", dateKind: "finished" });
  expect(by("landed").needs).toBe("done · local main");
  expect(by("broke")).toMatchObject({ needs: "failed", tone: "alert" });
});

test("several asks on one task: lowest Q shows with +n; one the Waiting pane hasn't numbered shows Q?", () => {
  const dec = (key: string, text: string): Waiting => ({ kind: "decision", project: "flares", task: "sample-task", repo: "flares", key, text });
  const ws = wstate({ items: { "ask:sample-task#a": { id: 9 }, "ask:sample-task#b": { id: 4 } } });
  const r = buildRows(inputs({ waiting: [dec("a", "later"), dec("b", "first"), dec("c", "unnumbered")], wstate: ws })).find((x) => x.id === "sample-task")!;
  expect(r).toMatchObject({ state: "waiting", needs: "decide: first", qs: [4, 9], more: 2, unnumbered: true });
  expect(qText(r)).toBe("Q4+2");
  const only = buildRows(inputs({ waiting: [dec("z", "new")], wstate: wstate() })).find((x) => x.id === "sample-task")!;
  expect(qText(only)).toBe("Q?");
  expect(qText(buildRows(inputs())[1])).toBe("");
});

test("a worker's crew state fills a working row: blocked and failed alert, parked warns, no worker says so", () => {
  const at = (crew: any, live = true) => buildRows(inputs({ waiting: [], crew: new Map(crew ? [["sample-task", crew]] : []), live: live ? inputs().live : [] })).find((r) => r.id === "sample-task")!;
  expect(at({ state: "blocked", source: "status-log", detail: "needs the key" })).toMatchObject({ needs: "blocked: needs the key", tone: "alert", state: "progress" });
  expect(at({ state: "failed", source: "run-step", detail: "" })).toMatchObject({ needs: "failed", tone: "alert" });
  expect(at({ state: "parked", source: "run-step", detail: "gate" })).toMatchObject({ needs: "parked: gate", tone: "warn" });
  expect(at(undefined, false)).toMatchObject({ needs: "no worker running", tone: "muted" });
});

test("work the backlog doesn't list: a live task, a task with an ask; a second mate alone is not work", () => {
  const rows = buildRows(inputs({
    backlog: [],
    waiting: [{ kind: "decision", project: "x", task: "asker", key: "k", text: "pick" }],
    live: [{ id: "free-task", kind: "ship" }, { id: "mate", kind: "secondmate" }],
    titleOf: (id) => (id === "free-task" ? "A task from the brief" : undefined),
    crew: new Map(),
  }));
  expect(rows.map((r) => [r.id, r.state, r.title])).toEqual([["asker", "waiting", "asker"], ["free-task", "progress", "A task from the brief"]]);
});

test("done window: days back, today included; capped, newest first", () => {
  expect(daysBefore("2026-11-25", 1)).toBe("2026-11-24");
  expect(daysBefore("2026-12-01", 2)).toBe("2026-11-29");
  const ids = (days: number, max?: number) => buildRows(inputs({ doneDays: days, maxDone: max })).filter((r) => r.state === "done").map((r) => r.id);
  expect(ids(1)).toEqual(["broke", "shipped"]);
  expect(ids(2)).toEqual(["broke", "shipped", "landed"]);
  expect(ids(30)).toEqual(["broke", "shipped", "landed", "old"]);
  expect(ids(30, 2)).toEqual(["broke", "shipped"]);
});

test("rows carry their report path when Firstmate maps one", () => {
  const rows = buildRows(inputs({ reports: new Map([["shipped", "ATLAS/Report.md"]]) }));
  expect(rows.find((r) => r.id === "shipped")!.report).toBe("ATLAS/Report.md");
  expect(rows.find((r) => r.id === "landed")!.report).toBeUndefined();
});

test("sorted by state, then project in map order, then id", () => {
  const b: BacklogItem[] = ["z-atlas", "a-flares", "m-none"].map((id) => ({ id, title: id, section: "queued", repo: id.endsWith("atlas") ? "atlas" : id.endsWith("flares") ? "flares" : undefined, blockedBy: [], notes: [] }));
  expect(buildRows(inputs({ backlog: b, waiting: [], live: [] })).map((r) => r.id)).toEqual(["z-atlas", "a-flares", "m-none"]);
});

// ---- the merged pane: asks, tiers, and the Q-number map ----

const ask = (task: string, kind: Waiting["kind"], over: Partial<Waiting> = {}): Waiting => ({ kind, project: task, task, key: kind === "approve" ? undefined : "k", text: `${kind} ${task}`, ...over });

test("what waits on the captain is ranked as the Waiting pane ranked it: tier, kind of ask, Q-number; not by project", () => {
  const waiting = [ask("t-a", "decision", { repo: "flares" }), ask("t-b", "blocked", { repo: "atlas" }), ask("t-c", "decision", { repo: "atlas" }), ask("t-d", "approve", { repo: "atlas" })];
  const ws = wstate({ items: { "ask:t-a#k": { id: 1 }, "ask:t-b#k": { id: 2 }, "ask:t-c#k": { id: 3, tier: "P1" }, "approve:t-d": { id: 4, tier: "P1" } }, next: 5 });
  const rows = buildRows(inputs({ backlog: [], live: [], waiting, wstate: ws, groupOf })).filter((r) => r.state === "waiting");
  // P1 decision, P1 merge, then the P2s (kind rank: decision before blocked)
  expect(rows.map((r) => [r.id, r.tier])).toEqual([["t-c", "P1"], ["t-d", "P1"], ["t-a", "P2"], ["t-b", "P2"]]);
  const other = buildRows(inputs({ backlog: [], live: [], waiting, wstate: wstate({ items: { ...ws.items, "ask:t-a#k": { id: 1, tier: "P3" } }, next: 5 }), groupOf })).filter((r) => r.state === "waiting");
  expect(other.map((r) => r.id)).toEqual(["t-c", "t-d", "t-b", "t-a"]); // a P3 goes last whatever its project
});

test("a row carries its asks, most important first then deferred ones; the tier is the best open ask's", () => {
  const waiting = [ask("w", "decision", { key: "a" }), ask("w", "decision", { key: "b" }), ask("w", "hold", { key: undefined }), ask("w", "blocked", { key: "later" })];
  const ws = wstate({
    items: { "ask:w#a": { id: 5 }, "ask:w#b": { id: 6, tier: "P1" }, "hold:w": { id: 2 }, "ask:w#later": { id: 3, until: "2026-12-05" } }, next: 7,
  });
  const r = buildRows(inputs({ backlog: [], live: [], waiting, wstate: ws })).find((x) => x.id === "w")!;
  expect(r.asks.map((a) => a.q)).toEqual([6, 5, 2, 3]); // P1 first, then P2 decision, P2 hold, then the deferred one
  expect(r.asks.map((a) => a.deferred)).toEqual([undefined, undefined, undefined, "2026-12-05"]);
  expect(r.qs).toEqual([6, 5, 2]);
  expect(r).toMatchObject({ tier: "P1", more: 2, state: "waiting" });
  expect(r.asks[0]).toMatchObject({ ref: "ask:w#b", tier: "P1", w: { task: "w", key: "b" } });
  expect(qText(r)).toBe("Q6+2");
});

test("a row that does not wait has no asks (or only deferred ones), and no tier", () => {
  const rows = buildRows(inputs());
  for (const r of rows.filter((x) => x.id !== "atlas-codr")) expect(r.asks).toEqual([]);
  expect(rows.find((r) => r.id === "sample-task")!.tier).toBeUndefined();
  const later = buildRows(inputs({ wstate: wstate({ items: { "hold:atlas-codr": { id: 7, until: "2026-12-01" } } }) })).find((r) => r.id === "atlas-codr")!;
  expect(later).toMatchObject({ state: "planned", qs: [], tier: undefined });
  expect(later.asks).toHaveLength(1); // still there to answer early
  expect(later.asks[0]).toMatchObject({ q: 7, deferred: "2026-12-01" });
});

test("the Q-number map is the Waiting pane's: reconcile keeps every number, numbers the new, rows follow", () => {
  const before = wstate({ items: { "hold:atlas-codr": { id: 7, tier: "P1" } }, next: 8 });
  const waiting = [hold, ask("fresh", "decision")];
  const r = reconcile(before, waiting);
  expect(r.state.items["hold:atlas-codr"]).toEqual({ id: 7, tier: "P1" }); // unchanged
  expect(r.state.items["ask:fresh#k"].id).toBe(8); // the next number
  const rows = buildRows(inputs({ backlog: [], live: [], waiting, wstate: r.state })).filter((x) => x.state === "waiting");
  expect(rows.map((x) => [x.id, qText(x), x.tier])).toEqual([["atlas-codr", "Q7", "P1"], ["fresh", "Q8", "P2"]]);
  expect(reconcile(r.state, waiting).changed).toBe(false); // a steady state writes nothing
});

test("a merge awaiting approval is a row the captain can see, with its Q-number, and no answer script", () => {
  const m = ask("m1", "approve", { text: "PR ready" });
  const r = buildRows(inputs({ backlog: [], live: [], waiting: [m], wstate: wstate({ items: { "approve:m1": { id: 3 } } }) })).find((x) => x.id === "m1")!;
  expect(r).toMatchObject({ state: "waiting", needs: "approve merge: PR ready" });
  expect(qText(r)).toBe("Q3");
  expect(planAnswer(r.asks[0].w, "yes", "/fm/home")).toEqual({ refused: MERGE_REFUSED });
  expect(planDefer(r.asks[0].w, "2026-12-01", "/fm/home")).toHaveProperty("refused");
});

test("the pane's answers go through Firstmate's scripts with FM_HOME set, from a row's ask", () => {
  const waiting = [ask("w", "decision", { key: "layout" })];
  const r = buildRows(inputs({ backlog: [], live: [], waiting, wstate: wstate({ items: { "ask:w#layout": { id: 2 } } }) })).find((x) => x.id === "w")!;
  const plan = planAnswer(r.asks[0].w, "Use a new column.", "/fm/home") as any;
  expect(plan.call.argv).toEqual(["/fm/home/bin/fm-send.sh", "w", "--resolve-key", "layout", "Use a new column."]);
  expect(plan.call.env).toEqual({ FM_HOME: "/fm/home" });
  const defer = planDefer(r.asks[0].w, "2026-12-01", "/fm/home") as any;
  expect(defer.call.argv).toContain("--until");
  expect(defer.call.argv[0]).toBe("/fm/home/bin/fm-captain-hold.sh");
  expect(defer.call.env).toEqual({ FM_HOME: "/fm/home" });
});
