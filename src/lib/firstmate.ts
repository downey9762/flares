// Read-only view of a Firstmate home: the fleet activity ledger
// (docs/fleet-ledger.md) and live task metadata (state/<id>.meta). The main
// home by default; a second mate's home for its workers. Nothing here writes
// to a home.

import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { FLARES_HOME } from "./paths";

export interface Task {
  id: string;
  kind?: string;
  project?: string;
  model?: string;
  status?: { state: string | null; text: string; ts: number };
  meta?: Record<string, string>; // present only while the task is live
  home: string; // the Firstmate home that runs it
}

// The ledger is append-only: keep a byte offset and read only what is new.
// A shrunken file was truncated on purpose; start over.
export class Ledger {
  records: any[] = [];
  private offset = 0;
  private partial = "";

  constructor(readonly home = FLARES_HOME) {}

  refresh() {
    const LEDGER = join(this.home, "state", "fleet-ledger.jsonl");
    if (!existsSync(LEDGER)) return;
    const size = statSync(LEDGER).size;
    if (size < this.offset) {
      this.records = [];
      this.offset = 0;
      this.partial = "";
    }
    if (size === this.offset) return;
    const fd = openSync(LEDGER, "r");
    const buf = Buffer.alloc(size - this.offset);
    readSync(fd, buf, 0, buf.length, this.offset);
    closeSync(fd);
    this.offset = size;
    const lines = (this.partial + buf.toString("utf8")).split("\n");
    this.partial = lines.pop() ?? "";
    for (const line of lines) {
      try {
        const r = JSON.parse(line);
        if (typeof r?.task === "string" && typeof r?.event === "string") this.records.push(r);
      } catch {
        // Readers ignore what they cannot parse (docs/fleet-ledger.md).
      }
    }
  }
}

function readMeta(state: string, id: string): Record<string, string> | undefined {
  const f = join(state, `${id}.meta`);
  if (!existsSync(f)) return undefined;
  const out: Record<string, string> = {};
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1);
  }
  return out;
}

// Live tasks: every state/<id>.meta of the ledger's home, enriched with the
// ledger's latest status.
export function liveTasks(ledger: Ledger): Task[] {
  const STATE = join(ledger.home, "state");
  if (!existsSync(STATE)) return [];
  ledger.refresh();
  const latest = new Map<string, Task["status"]>();
  for (const r of ledger.records)
    if (r.event === "task.status") latest.set(r.task, { state: r.state ?? null, text: String(r.text ?? "").trim(), ts: r.ts });
  return readdirSync(STATE)
    .filter((f) => f.endsWith(".meta") && !f.startsWith("."))
    .map((f) => {
      const id = f.slice(0, -5);
      const meta = readMeta(STATE, id);
      return {
        id,
        meta,
        kind: meta?.kind,
        project: meta?.project ? basename(meta.project) : undefined,
        model: meta?.model && meta.model !== "default" ? meta.model : undefined,
        status: latest.get(id),
        home: ledger.home,
      };
    })
    .filter((t) => t.meta);
}

export function taskLabel(t: Task): string {
  const repo = t.project ?? t.id;
  return t.meta?.branch ? `${repo}/${t.meta.branch}` : repo;
}

// A backlog row: `- [ ] <id> - <title> (repo: x) (kind: ship) (since ...)`.
const ROW = /^\s*- \[.\] (\S+) - (.+)$/;
// Trailing tags Firstmate appends to the title: `(key: value)`, and dates
// such as `(since 2026-11-01)`.
const TAG = /\s*\((?:[a-z-]+:|(?:since|done|reported|failed|dropped|queued) )[^()]*\)\s*$/;

const backlogs = new Map<string, { mtime: number; titles: Map<string, string> }>();

function backlogTitles(home: string): Map<string, string> {
  const f = join(home, "data", "backlog.md");
  let mtime = 0;
  try {
    mtime = statSync(f).mtimeMs;
  } catch {
    return new Map();
  }
  const backlog = backlogs.get(home);
  if (mtime === backlog?.mtime) return backlog.titles;
  const titles = new Map<string, string>();
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = ROW.exec(line);
    if (!m) continue;
    let t = m[2];
    while (TAG.test(t)) t = t.replace(TAG, "");
    if (t.trim()) titles.set(m[1], t.trim());
  }
  backlogs.set(home, { mtime, titles });
  return titles;
}

// The first paragraph under the brief's `## Captain's intent` heading. The
// brief opens with the same worker preamble for every task, so its first line
// says nothing about this one.
function intentLine(home: string, id: string): string | undefined {
  const f = join(home, "data", id, "brief.md");
  if (!existsSync(f)) return undefined;
  const lines = readFileSync(f, "utf8").split("\n");
  const at = lines.findIndex((l) => /^#+\s*captain's intent\s*$/i.test(l.trim()));
  if (at < 0) return undefined;
  const para: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (/^#/.test(l.trim())) break;
    if (!l.trim()) {
      if (para.length) break;
      continue;
    }
    para.push(l.trim());
  }
  return para.join(" ") || undefined;
}

// The task's title: its backlog row, else the captain's intent from its brief.
export function taskTitle(id: string, home = FLARES_HOME): string | undefined {
  return backlogTitles(home).get(id) ?? intentLine(home, id);
}

// Projects registered in the home: `- <name> [mode] - <note>` rows of
// data/projects.md.
export function registeredProjects(home = FLARES_HOME): string[] {
  const f = join(home, "data", "projects.md");
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split("\n").flatMap((l) => /^- (\S+)/.exec(l)?.slice(1) ?? []);
}
