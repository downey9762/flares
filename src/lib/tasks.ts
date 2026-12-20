// The executive briefing's input: one normalized task file that a collector
// writes from the company's sources (Jira, Wiki, Notion, ...); see README.
// The briefing only reads it. Days are local calendar days.

import { readFileSync, statSync } from "node:fs";
import { projectOfItem } from "./projects";
import { midnight } from "./timeline";

export interface Item {
  id: string;
  title: string;
  source: string; // jira | wiki | notion | ...
  url?: string;
  due?: string; // YYYY-MM-DD (local), or an ISO time
  status: "open" | "done";
  completed_at?: string; // ISO time, for done items
  state?: string; // the source's own status name (Jira: "In Review"), which the task list groups by
  space?: string; // the source's space or project key (Jira: "VE")
  priority?: string; // as the source names it: P1, high, ...
  project?: string; // a project of the project map, else the source's own project
  labels?: string[]; // Jira labels, Notion tags
  database?: string; // Notion database
  tags?: string[]; // the project's tags, as the collector copied them
  assignee?: string; // display names, for the task list's detail box
  assigneeId?: string; // the Jira accountId, which the team list sorts by
  reporter?: string;
  created?: string; // ISO time
  updated?: string;
  description?: string; // a short plain-text excerpt
  type?: string; // Jira issue type: Task, Bug, Epic
  creator?: string;
  resolution?: string;
  components?: string[];
  parent?: string; // the parent or epic, "KEY title"
  sprint?: string; // the active, else latest, sprint
  commentCount?: number;
  lastCommentBy?: string;
  lastCommentAt?: string; // ISO time
}

export interface TaskFile {
  items: Item[];
  at?: Date; // generated_at, else the file's mtime
  missing?: boolean;
  error?: string;
}

export function loadTasks(path: string): TaskFile {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { items: [], missing: true };
  }
  try {
    const j = JSON.parse(text);
    const raw: unknown[] = Array.isArray(j) ? j : j?.items;
    if (!Array.isArray(raw)) return { items: [], error: "no items array" };
    const items = raw.flatMap((x: any): Item[] =>
      x && typeof x.title === "string"
        ? [{
          ...x, id: String(x.id ?? ""), source: String(x.source ?? "?").toLowerCase(), status: x.status === "done" ? "done" : "open",
          state: typeof x.state === "string" ? x.state : undefined, space: typeof x.space === "string" ? x.space : undefined,
          labels: strings(x.labels), tags: strings(x.tags), database: typeof x.database === "string" ? x.database : undefined,
          assignee: str(x.assignee), assigneeId: str(x.assigneeId), reporter: str(x.reporter), created: str(x.created), updated: str(x.updated), description: str(x.description),
          type: str(x.type), creator: str(x.creator), resolution: str(x.resolution), components: strings(x.components), parent: str(x.parent), sprint: str(x.sprint),
          commentCount: typeof x.commentCount === "number" ? x.commentCount : undefined, lastCommentBy: str(x.lastCommentBy), lastCommentAt: str(x.lastCommentAt),
        }]
        : [],
    );
    const at = j?.generated_at ? new Date(j.generated_at) : statSync(path).mtime;
    return { items, at };
  } catch (e) {
    return { items: [], error: (e as Error).message };
  }
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const strings = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : undefined);

// The items of the selected project (lib/projects.ts), or all of them.
export function ofProject(items: Item[], sel: string | undefined): Item[] {
  return sel ? items.filter((x) => projectOfItem(x)?.name === sel) : items;
}

export const DAY = 24 * 60 * 60e3;

// Local midnight of a date-only string (taken as a local date, not UTC) or
// an ISO time; NaN when absent or unreadable.
export function dayOf(s?: string): number {
  if (!s) return NaN;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const t = m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : Date.parse(s);
  return Number.isNaN(t) ? NaN : midnight(t);
}

// Local midnight `n` days after the day of `t` (DST-safe).
export function addDays(t: number, n: number): number {
  const d = new Date(t);
  d.setDate(d.getDate() + n);
  return midnight(d.getTime());
}

const RANKS: Record<string, number> = { blocker: 0, highest: 0, critical: 0, p0: 0, high: 1, p1: 1, medium: 2, p2: 2, low: 3, p3: 3, lowest: 4, p4: 4 };

// 0 most urgent; unknown or missing priorities sort last.
export function priorityRank(p?: string): number {
  return RANKS[p?.toLowerCase() ?? ""] ?? 5;
}

export interface Sections {
  pastDue: Item[]; // oldest first
  today: Item[];
  week: Item[]; // the next 7 days: tomorrow through today + 7
}

// Open items by due day; done items and those with no due date are left out.
export function sections(items: Item[], now = Date.now()): Sections {
  const today = midnight(now);
  const end = addDays(today, 8);
  const open = items.filter((x) => x.status === "open" && !Number.isNaN(dayOf(x.due)));
  const by = (a: Item, b: Item) => dayOf(a.due) - dayOf(b.due) || priorityRank(a.priority) - priorityRank(b.priority) || a.title.localeCompare(b.title);
  return {
    pastDue: open.filter((x) => dayOf(x.due) < today).sort(by),
    today: open.filter((x) => dayOf(x.due) === today).sort(by),
    week: open.filter((x) => dayOf(x.due) > today && dayOf(x.due) < end).sort(by),
  };
}

export interface Daily {
  starts: number[]; // local midnights, oldest first; the last is today
  done: number[]; // items completed that day
  due: number[]; // items due that day, done or not
}

export function perDay(items: Item[], days = 7, now = Date.now()): Daily {
  const today = midnight(now);
  const starts = Array.from({ length: days }, (_, i) => addDays(today, i - days + 1));
  const count = (pick: (x: Item) => number) => starts.map((s) => items.filter((x) => pick(x) === s).length);
  return {
    starts,
    done: count((x) => (x.status === "done" ? dayOf(x.completed_at) : NaN)),
    due: count((x) => dayOf(x.due)),
  };
}
