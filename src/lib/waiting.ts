// What is waiting on the captain, read from the Firstmate home: decisions and
// blockers a crewmate still holds open (state/<id>.status), backlog items held
// for the captain (data/backlog.md), and finished ship tasks that need the
// captain's merge approval (done + yolo=off). Read-only.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DATA, STATE } from "./paths";

export type WaitKind = "decision" | "blocked" | "hold" | "approve";

export interface Waiting {
  kind: WaitKind;
  project: string; // what the row names: the repository, else the task
  task: string;
  repo?: string;
  secondmate?: boolean; // the task is a second mate
  text: string;
  // What an answer needs. decision, blocked: the decision key in the task's
  // status log (`default` when unkeyed). hold: the backlog title and the
  // hold's own reason, apart (text is both), and the date the hold runs to
  // when the captain deferred it (YYYY-MM-DD).
  key?: string;
  title?: string;
  reason?: string;
  until?: string;
}

const VERBS = new Set(["working", "needs-decision", "blocked", "done", "failed", "note", "paused", "resolved", "captain-held"]);

// A status line, parsed the way bin/fm-classify-lib.sh reads it: the verb is
// the head before the first colon, minus [at=], [key=] and corr= tags; the
// decision key is a [key=<slug>] in the head or at the start of the note.
export interface StatusLine {
  verb: string;
  key: string;
  note: string;
}

function parseStatus(raw: string): StatusLine | undefined {
  // Time tags carry no meaning here, and a readable [at=10:30] would move the colon.
  let line = raw;
  for (let m; (m = /\[at=[^\]]*\]/.exec(line)) && !line.slice(0, m.index).includes(":"); )
    line = line.slice(0, m.index).trimEnd() + line.slice(m.index + m[0].length);
  const colon = line.indexOf(":");
  if (colon < 0) return undefined;
  const head = line.slice(0, colon);
  const verb = head.replace(/\[.*$/, "").split(/\s+/).filter((w) => w && !/^corr(=|$)/.test(w)).join(" ");
  if (!VERBS.has(verb)) return undefined;
  let note = line.slice(colon + 1).trim();
  let key = /\[key=([A-Za-z0-9._-]+)\]/.exec(head)?.[1];
  if (!key) {
    const m = /^\[key=([A-Za-z0-9._-]+)\]\s*/.exec(note);
    if (m) {
      key = m[1];
      note = note.slice(m[0].length);
    }
  }
  return { verb, key: key ?? "default", note };
}

function readMeta(id: string): Record<string, string> {
  const out: Record<string, string> = {};
  const f = join(STATE, `${id}.meta`);
  if (!existsSync(f)) return out;
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1);
  }
  return out;
}

// Fold a task's status log the way status_open_decisions does: needs-decision
// and blocked open a keyed decision, resolved and captain-held close it, and a
// ship or scout task's done or failed closes everything. `open` is what is still
// asked, by key; `last` is the latest line. The Flares pane and the Fleet pane
// both read a log through this.
export function foldStatus(log: string, kind: string): { open: Map<string, StatusLine>; last?: StatusLine } {
  const open = new Map<string, StatusLine>();
  let last: StatusLine | undefined;
  for (const raw of log.split("\n")) {
    const s = parseStatus(raw);
    if (!s) continue;
    last = s;
    if ((s.verb === "done" || s.verb === "failed") && (kind === "ship" || kind === "scout")) open.clear();
    else if (s.verb === "needs-decision" || s.verb === "blocked") {
      open.delete(s.key);
      open.set(s.key, s);
    } else if (s.verb === "resolved" || s.verb === "captain-held") open.delete(s.key);
  }
  return { open, last };
}

// A task's open asks, from its status log (see foldStatus).
function fromStatus(id: string): Waiting[] {
  const meta = readMeta(id);
  if (Object.keys(meta).length === 0) return []; // no longer live
  const kind = meta.kind || "ship";
  const project = meta.project ? basename(meta.project) : id;
  let log = "";
  try {
    log = readFileSync(join(STATE, `${id}.status`), "utf8");
  } catch {
    return []; // removed mid-refresh
  }
  const { open, last } = foldStatus(log, kind);
  const where = { project, task: id, repo: meta.project ? basename(meta.project) : undefined, secondmate: kind === "secondmate" };
  const out: Waiting[] = [...open.entries()].map(([key, s]) => ({
    kind: s.verb === "blocked" ? "blocked" : "decision",
    ...where,
    key,
    text: s.note,
  }));
  if (out.length === 0 && last?.verb === "done" && kind === "ship" && meta.yolo === "off" && /ready in branch|pr ready|\/pull\/\d+/i.test(last.note))
    out.push({ kind: "approve", ...where, text: last.note });
  return out;
}

// Captain-held rows in a markdown backlog: an open item tagged
// (hold-kind: captain). Reasons may be stored as fm-hold-v1:<base64>
// (bin/fm-hold-reason-lib.sh).
export function holdsIn(backlog: string): Waiting[] {
  const out: Waiting[] = [];
  for (const line of backlog.split("\n")) {
    if (!/^[-*] \[ \] /.test(line) || !/\(hold-kind:\s*captain\)/.test(line)) continue;
    const id = /^[-*] \[ \] (\S+)/.exec(line)![1];
    const title = /^[-*] \[ \] \S+ - (.*?)(?: \((?:\w[\w-]*:|since|merged|reported|done) [^)]*\))*$/.exec(line)?.[1] ?? id;
    const repo = /\(repo:\s*([^)]+)\)/.exec(line)?.[1].trim();
    let reason = /\(hold:\s*([^)]*)\)/.exec(line)?.[1].trim() ?? "";
    const enc = /^fm-hold-v1:([A-Za-z0-9+/]*={0,2})$/.exec(reason);
    if (enc) reason = Buffer.from(enc[1], "base64").toString("utf8");
    const until = /\(hold-until:\s*(\d{4}-\d{2}-\d{2})\)/.exec(line)?.[1];
    reason = reason.replace(/\s+/g, " ");
    out.push({ kind: "hold", project: repo ?? id, task: id, repo, title, reason, until, text: reason ? `${title}: ${reason}` : title });
  }
  return out;
}

function fromBacklog(): Waiting[] {
  const f = join(DATA, "backlog.md");
  return existsSync(f) ? holdsIn(readFileSync(f, "utf8")) : [];
}

const ORDER: Record<WaitKind, number> = { decision: 0, blocked: 1, hold: 2, approve: 3 };

export function waitingOnCaptain(): Waiting[] {
  const tasks = existsSync(STATE)
    ? readdirSync(STATE).filter((f) => f.endsWith(".status") && !f.startsWith(".")).map((f) => f.slice(0, -7))
    : [];
  return [...tasks.flatMap(fromStatus), ...fromBacklog()].sort(
    (a, b) => ORDER[a.kind] - ORDER[b.kind] || a.project.localeCompare(b.project),
  );
}
