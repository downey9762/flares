// What the Flares pane lists: one row per piece of work, from Firstmate's own
// records, read only: data/backlog.md (in flight, queued, and the items done
// in the last day or two, with held-for-captain markers and notes),
// bin/fm-crew-state.sh <id> for the live workers, and what needs the captain
// (lib/waiting.ts). A row that needs the captain carries its asks (`asks`),
// most important first, each with its Q-number and tier from the answer state
// (lib/waitstate.ts); buildRows only looks them up, the pane numbers and saves.
//
// Pure functions over what was read (parseBacklog, parseCrewState, buildRows)
// plus the small readers that feed them; the pane (src/flares.ts) and the
// tests share them.

import { cfg } from "./config";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FLARES_HOME } from "./paths";
import type { Project } from "./projects";
import { cfg } from "./config";
import { defaultTier, idText, itemKey, KIND_RANK, tierRank, todayText, type Tier, type WaitState } from "./waitstate";
import type { Waiting, WaitKind } from "./waiting";

export type StatusState = "waiting" | "progress" | "planned" | "done";
// How the table sorts by state: status.state_order (waiting first by default).
export const stateOrder = (): StatusState[] => cfg().status.state_order as StatusState[];

// ---- the backlog ----

export type Section = "flight" | "queued" | "done";

export interface BacklogItem {
  id: string;
  title: string;
  section: Section;
  repo?: string;
  kind?: string;
  since?: string; // YYYY-MM-DD
  finished?: { what: string; date: string }; // (done D), (merged D), (reported D), (failed D), (dropped D)
  blockedBy: string[];
  url?: string; // a link in the title (the pull request)
  hold?: { kind: string; reason: string; until?: string };
  notes: string[]; // the indented lines under the row
}

// Trailing `(key: value)` groups and dated groups Firstmate appends.
const TAG = /\s*\((?:[a-z-]+:|(?:since|done|merged|reported|failed|dropped|queued) )[^()]*\)\s*$/;
const FINISHED = ["done", "merged", "reported", "failed", "dropped"];

export function parseBacklog(text: string): BacklogItem[] {
  const out: BacklogItem[] = [];
  let section: Section | undefined;
  let item: BacklogItem | undefined;
  for (const line of text.split("\n")) {
    const h = /^##\s+(.*?)\s*$/.exec(line);
    if (h) {
      const n = h[1].toLowerCase();
      section = n.startsWith("in flight") ? "flight" : n.startsWith("queued") ? "queued" : n.startsWith("done") ? "done" : undefined;
      item = undefined;
      continue;
    }
    if (!section) continue;
    const m = /^- \[[ xX]\] (\S+) - (.+)$/.exec(line);
    if (m) {
      const rest = m[2];
      const tag = (k: string) => new RegExp(`\\(${k}:?\\s+([^()]*)\\)`).exec(rest)?.[1].trim();
      let title = rest;
      while (TAG.test(title)) title = title.replace(TAG, "");
      const blockedBy = [...title.matchAll(/blocked-by:\s*(\S+)/g)].map((b) => b[1]);
      const url = /https?:\/\/\S+/.exec(title)?.[0];
      title = title.replace(/blocked-by:\s*\S+/g, "").replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
      let finished: BacklogItem["finished"];
      for (const w of FINISHED) {
        const d = /^\d{4}-\d{2}-\d{2}$/.exec(tag(w) ?? "")?.[0];
        if (d) finished = { what: w, date: d };
      }
      let reason = tag("hold") ?? "";
      const enc = /^fm-hold-v1:([A-Za-z0-9+/]*={0,2})$/.exec(reason);
      if (enc) reason = Buffer.from(enc[1], "base64").toString("utf8");
      const holdKind = tag("hold-kind");
      item = {
        id: m[1], title: title || m[1], section, repo: tag("repo"), kind: tag("kind"), since: tag("since"), finished, blockedBy, url,
        hold: holdKind || reason ? { kind: holdKind ?? "", reason: reason.replace(/\s+/g, " ").trim(), until: tag("hold-until") } : undefined,
        notes: [],
      };
      out.push(item);
    } else if (item && /^\s+\S/.test(line)) item.notes.push(line.trim());
  }
  return out;
}

export function readBacklog(home = FLARES_HOME): BacklogItem[] {
  const f = join(home, "data", "backlog.md");
  try {
    return existsSync(f) ? parseBacklog(readFileSync(f, "utf8")) : [];
  } catch {
    return []; // replaced mid-refresh
  }
}

// ---- live workers ----

export type CrewKind = "working" | "parked" | "done" | "blocked" | "paused" | "failed" | "unknown";
export interface Crew {
  state: CrewKind;
  source: string;
  detail: string;
}

// `state: <s> · source: <x> · <detail>`, as bin/fm-crew-state.sh prints it.
export function parseCrewState(out: string): Crew | undefined {
  const m = /^state:\s*([a-z-]+)\s*·\s*source:\s*([^·]*?)\s*(?:·\s*(.*))?$/m.exec(out);
  if (!m) return undefined;
  const state = (["working", "parked", "done", "blocked", "paused", "failed"] as const).find((s) => s === m[1]) ?? "unknown";
  return { state, source: m[2], detail: (m[3] ?? "").trim() };
}


// One read of bin/fm-crew-state.sh, with FM_HOME set to the home explicitly. It
// is read-only by its own contract. undefined when it can't run or says nothing parseable.
export async function crewState(id: string, home = FLARES_HOME, timeoutMs = cfg().status.crew_state_timeout_ms): Promise<Crew | undefined> {
  const script = join(home, "bin", "fm-crew-state.sh");
  if (!existsSync(script)) return undefined;
  try {
    const proc = Bun.spawn([script, id], { env: { ...process.env, FM_HOME: home }, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    const [out] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    clearTimeout(timer);
    return parseCrewState(out);
  } catch {
    return undefined;
  }
}

// Read `ids` with at most `limit` scripts at a time.
export async function crewStates(ids: string[], home = FLARES_HOME, limit = cfg().status.crew_state_parallel): Promise<Map<string, Crew>> {
  const got = new Map<string, Crew>();
  const queue = [...ids];
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        const c = await crewState(id, home);
        if (c) got.set(id, c);
      }
    }),
  );
  return got;
}

// ---- rows ----

// How a row's "needs" text reads: the colour the pane gives it.
export type Tone = WaitKind | "alert" | "warn" | "muted" | "none";

// One thing Firstmate asks the captain: the record, its Q-number (unnumbered
// until the pane reconciles), its tier, and the date it is deferred to.
export interface Ask {
  w: Waiting & { group?: Project };
  ref: string; // the state file's key for it (itemKey)
  q?: number;
  tier: Tier;
  deferred?: string;
}

// Most important first: tier, the kind of ask, then the oldest Q.
export const byAsk = (a: Ask, b: Ask) =>
  tierRank(a.tier) - tierRank(b.tier) || KIND_RANK[a.w.kind] - KIND_RANK[b.w.kind] || (a.q ?? Infinity) - (b.q ?? Infinity);

export interface StatusRow {
  id: string; // the task id
  title: string;
  state: StatusState;
  project: string; // the tag: the mapped project's name, else the repository, else the id
  group?: Project;
  qs: number[]; // the Q-numbers of what needs the captain now, most important first
  unnumbered: boolean; // something waits that has no Q-number yet
  asks: Ask[]; // everything asked of the captain on this work: open ones first (most important first), then deferred ones
  tier?: Tier; // the most important open ask's tier, when something waits
  needs: string;
  tone: Tone;
  more: number; // further things waiting beyond the first
  date?: string; // a deferred item's date, a finished item's date
  dateKind?: "deferred" | "finished";
  kind?: string;
  since?: string;
  url?: string;
  notes: string[];
  crew?: Crew;
  report?: string; // the report note's vault-relative path, when Firstmate maps one
}

const WAIT_WORD: Record<WaitKind, string> = { decision: "decide", blocked: "blocked", hold: "held", approve: "approve merge" };

// What the captain is asked, in a row's words.
function askText(w: Waiting): string {
  const body = w.kind === "hold" ? w.reason || w.title || w.text : w.text;
  return body && w.kind !== "approve" ? `${WAIT_WORD[w.kind]}: ${body}` : w.kind === "approve" ? `${WAIT_WORD[w.kind]}${body ? `: ${body}` : ""}` : WAIT_WORD[w.kind];
}

function crewNeeds(c: Crew | undefined, live: boolean): { text: string; tone: Tone } {
  if (!c || (c.state === "unknown" && !live)) return { text: live ? "" : "no worker running", tone: "muted" };
  const detail = c.detail ? `: ${c.detail}` : "";
  switch (c.state) {
    case "blocked": case "failed": return { text: `${c.state}${detail}`, tone: "alert" };
    case "parked": case "paused": return { text: `${c.state}${detail}`, tone: "warn" };
    case "done": return { text: `worker done${detail}`, tone: "muted" };
    default: return { text: c.detail || c.state, tone: "muted" };
  }
}

export interface Inputs {
  backlog: BacklogItem[];
  waiting: (Waiting & { group?: Project })[];
  live: { id: string; repo?: string; kind?: string }[]; // live tasks of the home
  crew: Map<string, Crew>;
  wstate: WaitState; // the answer state, as it is
  reports?: Map<string, string>; // task id to its report note (lib/reportlink.ts)
  groupOf?: (task: string, repo?: string) => Project | undefined;
  titleOf?: (id: string) => string | undefined;
  now?: number;
  doneDays?: number; // finished items stay this many days, today included (status.done_days)
  maxDone?: number;
}


const stateRank = (s: StatusState): number => {
  const i = stateOrder().indexOf(s);
  return i < 0 ? 99 : i;
};

// The date `days` days before `today` (YYYY-MM-DD).
export function daysBefore(today: string, days: number): string {
  const [y, m, d] = today.split("-").map(Number);
  return todayText(new Date(y, m - 1, d - days, 12).getTime());
}

const shortDate = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(cfg().flares.locale, { month: "short", day: "numeric" });
};
export { shortDate };

const prLabel = (url: string) => /\/pull\/(\d+)/.exec(url)?.[1] ?? "";

// The rows, sorted: waiting on the captain (by priority), working, planned,
// done recently; within a state by project (map order, unmapped last), then
// Q-number or id; done newest first.
export function buildRows(inp: Inputs): StatusRow[] {
  const now = inp.now ?? Date.now();
  const today = todayText(now);
  const cutoff = daysBefore(today, Math.max(1, inp.doneDays ?? cfg().status.done_days) - 1);
  const live = new Map(inp.live.map((t) => [t.id, t]));
  const projectOf = (id: string, repo?: string) => inp.groupOf?.(id, repo);

  // What waits on the captain, by task: its Q-numbers, tiers and deferrals (a
  // deferral still in the future means not now).
  const asks = new Map<string, Ask[]>();
  for (const w of inp.waiting) {
    const ref = itemKey(w);
    const e = inp.wstate.items[ref];
    const until = e?.until ?? w.until;
    const a: Ask = { w, ref, q: e && !e.gone ? e.id : undefined, tier: e?.tier ?? defaultTier(), deferred: until && until > today ? until : undefined };
    asks.set(w.task, [...(asks.get(w.task) ?? []), a]);
  }

  const rows: StatusRow[] = [];
  const add = (
    base: { id: string; title: string; repo?: string; kind?: string; since?: string; url?: string; notes: string[]; group?: Project },
    section: Section | "live",
    b?: BacklogItem,
  ) => {
    const group = base.group ?? projectOf(base.id, base.repo);
    const mine = asks.get(base.id) ?? [];
    const open = mine.filter((a) => !a.deferred).sort(byAsk);
    const later = mine.filter((a) => a.deferred).sort((a, c) => (a.deferred! < c.deferred! ? -1 : a.deferred! > c.deferred! ? 1 : byAsk(a, c)));
    const crew = inp.crew.get(base.id);
    const row: StatusRow = {
      id: base.id, title: base.title, state: "planned", project: group?.name ?? base.repo ?? base.id, group,
      qs: open.flatMap((a) => (a.q ? [a.q] : [])), unnumbered: open.some((a) => !a.q), needs: "", tone: "none", more: Math.max(0, open.length - 1),
      asks: [...open, ...later], tier: open[0]?.tier,
      kind: base.kind, since: base.since, url: base.url, notes: base.notes, crew, report: inp.reports?.get(base.id),
    };
    if (open.length) {
      row.state = "waiting";
      row.needs = askText(open[0].w);
      row.tone = open[0].w.kind;
    } else if (section === "done") {
      if (!b?.finished || b.finished.date < cutoff) return;
      const note = [...b.notes].reverse().find((n) => n.length <= 40 && !/^(captain|decision|resolution|deliverable)/i.test(n));
      const pr = b.url ? prLabel(b.url) : "";
      row.state = "done";
      row.date = b.finished.date;
      row.dateKind = "finished";
      row.needs = [b.finished.what, pr ? `PR #${pr}` : "", note ?? ""].filter(Boolean).join(" · ");
      row.tone = b.finished.what === "failed" ? "alert" : "muted";
    } else if (section === "flight" || section === "live") {
      row.state = "progress";
      const n = crewNeeds(crew, live.has(base.id));
      row.needs = n.text;
      row.tone = n.tone;
    } else {
      row.state = "planned";
      if (later.length) {
        row.needs = `deferred to ${shortDate(later[0].deferred!)}`;
        row.date = later[0].deferred;
        row.dateKind = "deferred";
        row.tone = "muted";
      } else if (b?.blockedBy.length) {
        row.needs = `after ${b.blockedBy.join(", ")}`;
        row.tone = "muted";
      } else if (b?.hold) {
        row.needs = b.hold.reason ? `held: ${b.hold.reason}` : "held";
        row.tone = "muted";
      }
    }
    rows.push(row);
  };

  for (const b of inp.backlog) {
    const g = inp.waiting.find((w) => w.task === b.id)?.group;
    add({ id: b.id, title: b.title, repo: b.repo, kind: b.kind, since: b.since, url: b.url, notes: b.notes, group: g }, b.section, b);
  }
  // Work the backlog doesn't list but Firstmate knows: a live task (never a
  // second mate on its own: that is a place, not a piece of work) or a task
  // with something waiting on the captain.
  const known = new Set(inp.backlog.map((b) => b.id));
  const extra = new Set([...asks.keys(), ...inp.live.filter((t) => t.kind !== "secondmate").map((t) => t.id)]);
  for (const id of extra) {
    if (known.has(id)) continue;
    const w = asks.get(id)?.[0]?.w;
    const t = live.get(id);
    add({ id, title: inp.titleOf?.(id) ?? w?.title ?? id, repo: t?.repo ?? w?.repo, kind: t?.kind, notes: [], group: asks.get(id)?.[0]?.w.group }, "live");
  }

  const rank = (r: StatusRow) => r.group?.rank ?? Number.MAX_SAFE_INTEGER;
  const done = rows.filter((r) => r.state === "done").sort((a, b) => (a.date! < b.date! ? 1 : a.date! > b.date! ? -1 : a.id.localeCompare(b.id))).slice(0, inp.maxDone ?? cfg().status.max_done);
  // What waits on the captain is ranked as the Waiting pane ranked it: tier,
  // kind of ask, oldest Q. The other states go by project.
  const rest = rows.filter((r) => r.state !== "done").sort(
    (a, b) =>
      stateRank(a.state) - stateRank(b.state) ||
      (a.state === "waiting" ? byAsk(a.asks[0], b.asks[0]) : 0) ||
      rank(a) - rank(b) || a.project.localeCompare(b.project) ||
      (a.qs[0] ?? Infinity) - (b.qs[0] ?? Infinity) || a.id.localeCompare(b.id),
  );
  // Within a state the order above stands (the sort is stable); the states go by status.state_order.
  return [...rest, ...done].sort((a, b) => stateRank(a.state) - stateRank(b.state));
}

// "Q7", "Q7+2" (two more waiting), "Q?" (not numbered yet), or nothing.
export function qText(r: StatusRow): string {
  if (r.qs.length === 0) return r.unnumbered ? "Q?" : "";
  return idText(r.qs[0]) + (r.more ? `+${r.more}` : "");
}
