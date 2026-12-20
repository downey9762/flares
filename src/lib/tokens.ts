// Token usage from Claude Code's own session logs
// (~/.claude/projects/<dir>/<session>.jsonl): one line per message, with
// message.model and message.usage. Streaming can repeat a message, so usage
// counts once per (message.id, requestId). Files are read incrementally: each
// refresh reads only bytes appended since the last one.
//
// The headline figure leaves out cache reads: every turn re-reads the whole
// cached context, so they grow with turns x context size (often ~98% of all
// tokens) and are billed at a tenth of input. Input + output + cache writes
// counts each token the model newly took in or produced once.
//
// Each message is also priced at API list prices (prices.ts) as it is read;
// a message from a model without a price adds to `unpriced` instead.
//
// Each session is also put down to who ran it (roleOf): the first mate, a
// second mate, a worker, Firstmate's background supervision, or anything
// else on the machine. Usage is kept per session and model, so every figure
// can be narrowed to some sessions (a project's, see sessionProject in
// lib/fleet.ts) or split by any grouping of them.

import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { cfg } from "./config";
import { CLAUDE_PROJECTS, FLARES_HOME, TREEHOUSE } from "./paths";
import { messageCost } from "./prices";
import { inside } from "./projects";

const DAY = 86400e3;
const MIN_WINDOW_DAYS = 31;
// The finest step the chart can draw at (see timeline.ts).
export const SLOT = 5 * 60e3;

export interface Usage {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  cost: number; // USD, for the messages that have a price
  unpriced: number; // tokens (cache reads included) of messages without one
}

export interface SessionInfo {
  id: string;
  title?: string;
  cwd?: string;
  model?: string;
  entrypoint?: string; // "cli" interactive, "sdk-cli" print mode (claude -p)
  prompt?: string; // start of the first prompt
  lastTs: number;
}

export type Role = "firstmate" | "secondmates" | "workers" | "supervision" | "other";
export const ROLES: Role[] = ["firstmate", "secondmates", "workers", "supervision", "other"];

const HEADLESS = new Set(["sdk-cli", "sdk-ts", "sdk-py"]);
// What Firstmate types into a crewmate's pane to start it (bin/fm-operational-input.sh).
const DOORBELL = "Firstmate operational input waiting";

// Who ran a session. Second mates: anything in a second mate's own home
// (data/secondmates.md), its supervision included; those homes are
// treehouse slots too, so this is decided first. Workers: its directory is a
// task worktree (live state/<id>.meta worktree=, or any treehouse slot), or
// Firstmate started it with the doorbell prompt. Supervision: print mode in
// the Firstmate home, which is how the supervision host runs its engine
// turns. First mate: an interactive session in the home itself.
export function roleOf(s: SessionInfo, worktrees: string[], mateHomes: string[] = []): Role {
  const cwd = s.cwd ?? "";
  if (mateHomes.some((h) => inside(cwd, h))) return "secondmates";
  if (worktrees.some((w) => inside(cwd, w)) || inside(cwd, TREEHOUSE)) return "workers";
  if (s.entrypoint && HEADLESS.has(s.entrypoint)) return inside(cwd, FLARES_HOME) ? "supervision" : "other";
  if (cwd === FLARES_HOME) return "firstmate";
  if (s.prompt?.startsWith(DOORBELL) || s.prompt?.startsWith(": " + DOORBELL)) return "workers";
  return "other";
}

export const total = (u: Usage) => u.input + u.output + u.cacheWrite;
export const zero = (): Usage => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, cost: 0, unpriced: 0 });
export const add = (a: Usage, u: Usage) => {
  a.input += u.input;
  a.output += u.output;
  a.cacheWrite += u.cacheWrite;
  a.cacheRead += u.cacheRead;
  a.cost += u.cost;
  a.unpriced += u.unpriced;
};

// Which sessions a figure counts; all of them when absent.
export type Keep = ((sid: string) => boolean) | undefined;

// Start (ms) of the window of the last `days` days, today counting as day 1.
// Calendar days, not 24h steps: a day across a DST change is 23h or 25h.
export function since(days: number): number {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (days - 1));
  return start.getTime();
}

// The Stats chart's first day (local midnight): stats.since, else stats.default_days days
// back when that is not a date or lies in the future.
export function statsFrom(now = new Date(), since_ = cfg().stats.since, days = cfg().stats.default_days): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(since_.trim());
  const t = m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : NaN;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (!(t <= today.getTime())) return new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1)).getTime();
  return t;
}

// Days from the chart's first day to today, both counted (today is day 1 of since()).
export function statsDays(now = new Date(), since_ = cfg().stats.since, days = cfg().stats.default_days): number {
  const a = statsFrom(now, since_, days), b = new Date(now);
  b.setHours(0, 0, 0, 0);
  return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(new Date(a).getFullYear(), new Date(a).getMonth(), new Date(a).getDate())) / DAY) + 1;
}

export class Tokens {
  // model -> day start (ms) -> usage
  // session id -> model -> day start (ms) -> usage
  byDay = new Map<string, Map<string, Map<number, Usage>>>();
  // session id -> day start (ms) -> usage, all models
  bySessionDay = new Map<string, Map<number, Usage>>();
  // session id -> model -> SLOT start (ms) -> total tokens and cost, for the chart
  bySlot = new Map<string, Map<string, Map<number, number>>>();
  bySlotCost = new Map<string, Map<string, Map<number, number>>>();
  sessions = new Map<string, SessionInfo>();
  private offsets = new Map<string, number>();
  private partial = new Map<string, string>();
  private seen = new Set<string>();

  refresh() {
    if (!existsSync(CLAUDE_PROJECTS)) return;
    const cutoff = Date.now() - Math.max(MIN_WINDOW_DAYS, statsDays() + 1) * DAY;
    const walk = (dir: string, depth: number) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory() && depth < 3) walk(p, depth + 1);
        else if (e.isFile() && e.name.endsWith(".jsonl")) this.read(p, cutoff);
      }
    };
    walk(CLAUDE_PROJECTS, 0);
  }

  private read(file: string, cutoff: number) {
    let st;
    try {
      st = statSync(file);
    } catch {
      return;
    }
    const from = this.offsets.get(file) ?? 0;
    if (st.mtimeMs < cutoff || st.size <= from) return;
    const fd = openSync(file, "r");
    const buf = Buffer.alloc(st.size - from);
    readSync(fd, buf, 0, buf.length, from);
    closeSync(fd);
    this.offsets.set(file, st.size);
    const lines = ((this.partial.get(file) ?? "") + buf.toString("utf8")).split("\n");
    this.partial.set(file, lines.pop() ?? "");
    for (const line of lines) this.line(line);
  }

  private line(line: string) {
    if (!line.includes('"usage"') && !line.includes("itle") && !line.includes('"cwd"')) return;
    let j: any;
    try {
      j = JSON.parse(line);
    } catch {
      return;
    }
    const sid = j.sessionId;
    if (!sid) return;
    let s = this.sessions.get(sid);
    if (!s) this.sessions.set(sid, (s = { id: sid, lastTs: 0 }));
    if (j.type === "custom-title" && j.customTitle) s.title = j.customTitle;
    else if (j.type === "ai-title" && j.aiTitle && !s.title) s.title = j.aiTitle;
    if (j.cwd && !s.cwd) s.cwd = j.cwd;
    if (j.entrypoint && !s.entrypoint) s.entrypoint = j.entrypoint;
    // A subagent's transcript shares its parent's session id; its prompt is not the session's.
    if (j.type === "user" && !j.isMeta && !j.isSidechain && s.prompt === undefined) {
      const c = j.message?.content;
      const text = typeof c === "string" ? c : Array.isArray(c) ? c.find((x: any) => x?.type === "text")?.text : undefined;
      if (typeof text === "string") s.prompt = text.slice(0, 200);
    }
    const ts = j.timestamp ? Date.parse(j.timestamp) : 0;
    if (ts > s.lastTs) s.lastTs = ts;
    // The /model command prints "Set model to `Opus 5.5` ..." into the log; until the
    // agent next replies, that is the model it is on (an assistant line after it says so itself).
    if (j.type === "user" && typeof j.message?.content === "string") {
      const set = /<local-command-stdout>Set model to `([^`]+)`/.exec(j.message.content)?.[1];
      if (set) s.model = modelFromName(set);
    }
    const u = j.message?.usage;
    const model = j.message?.model;
    if (j.type !== "assistant" || !u || !model || model === "<synthetic>") return;
    const key = `${j.message.id}:${j.requestId ?? ""}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    s.model = model;
    const day = new Date(ts);
    day.setHours(0, 0, 0, 0);
    // Cache writes split by lifetime when the log has it; else all 5-minute,
    // the API's default.
    const cacheWrite = u.cache_creation_input_tokens ?? 0;
    const cacheWrite1h = Math.min(cacheWrite, u.cache_creation?.ephemeral_1h_input_tokens ?? 0);
    const t = {
      input: u.input_tokens ?? 0,
      output: u.output_tokens ?? 0,
      cacheWrite5m: cacheWrite - cacheWrite1h,
      cacheWrite1h,
      cacheRead: u.cache_read_input_tokens ?? 0,
    };
    const cost = messageCost(model, t);
    const n: Usage = {
      input: t.input,
      output: t.output,
      cacheWrite,
      cacheRead: t.cacheRead,
      cost: cost ?? 0,
      unpriced: cost === undefined ? t.input + t.output + cacheWrite + t.cacheRead : 0,
    };
    for (const days of [child(child(this.byDay, sid), model), child(this.bySessionDay, sid)]) {
      const acc = days.get(day.getTime()) ?? zero();
      add(acc, n);
      days.set(day.getTime(), acc);
    }
    const slot = Math.floor(ts / SLOT) * SLOT;
    for (const [map, v] of [[this.bySlot, total(n)], [this.bySlotCost, n.cost]] as const) {
      const slots = child(child(map, sid), model);
      slots.set(slot, (slots.get(slot) ?? 0) + v);
    }
  }

  // Usage per model over the last `days` days (today counts as day 1).
  window(days: number, keep?: Keep): Map<string, Usage> {
    const from = since(days);
    const out = new Map<string, Usage>();
    for (const [sid, models] of this.byDay) {
      if (keep && !keep(sid)) continue;
      for (const [model, byDay] of models)
        for (const [d, u] of byDay) if (d >= from) add(child(out, model, zero), u);
    }
    for (const [model, u] of out) if (total(u) + u.cacheRead === 0) out.delete(model);
    return out;
  }

  // Usage over the last `days` days split by `group` of each session; the
  // groups named in `all` are present even when unused.
  byGroup<G>(days: number, group: (s: SessionInfo | undefined, sid: string) => G, all: G[] = [], keep?: Keep): Map<G, Usage> {
    const from = since(days);
    const out = new Map(all.map((g) => [g, zero()]));
    for (const [sid, byDay] of this.bySessionDay) {
      if (keep && !keep(sid)) continue;
      const acc = child(out, group(this.sessions.get(sid), sid), zero);
      for (const [d, u] of byDay) if (d >= from) add(acc, u);
    }
    return out;
  }

  // Usage per role (see roleOf) over the last `days` days; every role is present.
  byRole(days: number, worktrees: string[], mateHomes: string[], keep?: Keep): Map<Role, Usage> {
    return this.byGroup(days, (s) => (s ? roleOf(s, worktrees, mateHomes) : "other"), ROLES, keep);
  }

  // Start (ms) of the earliest usage record at or after `from`, if any.
  earliest(from: number, keep?: Keep): number | undefined {
    let min: number | undefined;
    for (const [sid, models] of this.bySlot) {
      if (keep && !keep(sid)) continue;
      for (const slots of models.values())
        for (const [t, v] of slots) if (t >= from && v > 0 && (min === undefined || t < min)) min = t;
    }
    return min;
  }

  // Total tokens (or cost) for `model` in each bucket, given each bucket's
  // start (ascending) and `floor`, which maps a time to its bucket's start.
  bucketed(model: string, starts: number[], floor: (t: number) => number, cost = false, keep?: Keep): number[] {
    const at = new Map(starts.map((s, i) => [s, i]));
    const out = new Array<number>(starts.length).fill(0);
    for (const [sid, models] of cost ? this.bySlotCost : this.bySlot) {
      if (keep && !keep(sid)) continue;
      for (const [t, v] of models.get(model) ?? []) {
        const i = at.get(floor(t));
        if (i !== undefined) out[i] += v;
      }
    }
    return out;
  }

  // Like bucketed, but summed per `group` of each session instead of per
  // model: group name -> its total in each bucket (all models together).
  bucketedBy(group: (sid: string) => string, starts: number[], floor: (t: number) => number, cost = false, keep?: Keep): Map<string, number[]> {
    const at = new Map(starts.map((s, i) => [s, i]));
    const out = new Map<string, number[]>();
    for (const [sid, models] of cost ? this.bySlotCost : this.bySlot) {
      if (keep && !keep(sid)) continue;
      const g = group(sid);
      for (const slots of models.values())
        for (const [t, v] of slots) {
          const i = at.get(floor(t));
          if (i === undefined) continue;
          let a = out.get(g);
          if (!a) out.set(g, (a = new Array<number>(starts.length).fill(0)));
          a[i] += v;
        }
    }
    return out;
  }

  // A session's usage today.
  sessionToday(sid: string): Usage | undefined {
    return this.bySessionDay.get(sid)?.get(since(1));
  }

  // The newest session whose working directory is exactly `dir` or inside it.
  // `interactive`: only a session someone is in (not print mode, which the
  // supervision engine and tools run in the same directory) and that has a model.
  latestIn(dir: string, exact = false, interactive = false): SessionInfo | undefined {
    let best: SessionInfo | undefined;
    for (const s of this.sessions.values()) {
      if (!s.cwd) continue;
      if (interactive && (!s.model || (s.entrypoint && HEADLESS.has(s.entrypoint)))) continue;
      const hit = exact ? s.cwd === dir : s.cwd === dir || s.cwd.startsWith(dir + "/");
      if (hit && (!best || s.lastTs > best.lastTs)) best = s;
    }
    return best;
  }
}

// The value under `key`, created by `make` (a new Map by default) when absent.
function child<K, V = Map<any, any>>(m: Map<K, V>, key: K, make: () => V = () => new Map() as V): V {
  let v = m.get(key);
  if (v === undefined) m.set(key, (v = make()));
  return v;
}

export function fmtTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
  return `${n}`;
}

// A model as the /model command names it ("Opus 5.5") in the form the logs
// use ("claude-opus-5-5"); anything it does not recognise, lower-cased.
export function modelFromName(name: string): string {
  const m = /^(opus|sonnet|haiku|fable|mythos)\s+(\d+)(?:\.(\d+))?/i.exec(name.trim());
  return m ? `claude-${m[1].toLowerCase()}-${m[2]}${m[3] ? "-" + m[3] : ""}` : name.trim().toLowerCase();
}

export function prettyModel(model: string): string {
  const m = model.replace(/^claude-/, "").replace(/-\d{8}$/, "");
  const c = /^(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d+))?/.exec(m);
  return c ? `${c[1][0].toUpperCase()}${c[1].slice(1)} ${c[2]}${c[3] ? "." + c[3] : ""}` : m;
}
