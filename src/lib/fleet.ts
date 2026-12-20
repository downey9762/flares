// The fleet as the flares's panes see it: the first mate, the second mates
// and every live crewmate (the second mates' own workers too), what is
// waiting on the captain, and where each Claude Code session belongs.
//
// Each flares pane (src/flares.ts) is its
// own program and runs this collector in its own process, asking only for
// the parts it shows (Need): Rex pane states, token usage, the captain's
// queue. Nothing is shared between the processes but the files they read.
//
// State is derived, never stored: Rex program status (OSC 7501) for what each
// agent is doing now, Firstmate's latest status line for whether a crewmate is
// waiting on a decision; the status logs, backlog holds and task metadata for
// what needs the captain. Read-only; no model calls.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { Ledger, liveTasks, registeredProjects, taskLabel, taskTitle, type Task } from "./firstmate";
import { cfg } from "./config";
import { FLARES_HOME } from "./paths";
import { inside, projectMap, projectOfMate, projectOfWork, repoOf, repoProject, secondMates, type Project, type SecondMate } from "./projects";
import { allBlocks, paneState, type RexBlock, type WorkState } from "./rex";
import { roleOf, Tokens, type SessionInfo, type Usage } from "./tokens";
import { waitingOnCaptain, type Waiting } from "./waiting";

const FIRSTMATE_BLOCK = "cos-firstmate";

export interface Row {
  role: "firstmate" | "secondmate" | "crew";
  title: string;
  label: string;
  model?: string;
  repo?: string;
  project?: Project;
  mate?: string; // the second mate this row is, or whose worker it is
  usage?: Usage; // today
  state: WorkState;
}

// One mate: its project, its own row's state, how many workers it runs and
// what it and they cost today. `mate` is unset for the first mate.
export interface MateSummary {
  mate?: SecondMate;
  project?: Project;
  state: WorkState;
  workers: number;
  today?: Usage;
}

// A live task's worktree (a second mate's: its home), and whose it is.
export interface TaskDir {
  dir: string;
  task: string;
  repo?: string;
  mate?: SecondMate; // the task is this second mate, or one of its workers
}

export interface Snapshot {
  rows: Row[];
  waiting: (Waiting & { group?: Project })[];
  worktrees: string[];
  taskDirs: TaskDir[];
  mates: SecondMate[];
  firstMate?: MateSummary; // when its pane is there
  secondMates: MateSummary[];
  repos: number; // registered in data/projects.md
  rexUp: boolean;
  at: Date;
}

// What a pane shows, so its collector skips the rest: Rex pane states (one
// Rex call per agent pane), token usage (Claude Code's logs), the captain's
// queue. Tasks and second mates are always read; they are cheap.
export interface Need {
  states?: boolean;
  tokens?: boolean;
  waiting?: boolean;
}

const ledger = new Ledger();
const mateLedgers = new Map<string, Ledger>();
export const tokens = new Tokens();
let tokensAt = 0;
export let snap: Snapshot = { rows: [], waiting: [], worktrees: [], taskDirs: [], mates: [], secondMates: [], repos: 0, rexUp: true, at: new Date() };

// A crewmate whose latest update asks for a decision, or reports a blocker,
// is waiting on someone even when its agent sits idle at the prompt.
function crewState(live: WorkState, t: Task): WorkState {
  if (live === "blocked" || live === "working") return live;
  if (t.status?.state === "needs-decision" || t.status?.state === "blocked") return "blocked";
  return live;
}

// Today's usage of a session counts for the second mate whose home or live
// worker it is; else for the first mate when it is the first mate's own,
// Firstmate's supervision (see roleOf in tokens.ts) or one of the main
// home's live workers. A finished worker's sessions count for neither.
const FIRST = "\0first mate";

export async function collect(need: Need, force = false): Promise<Snapshot> {
  if (need.tokens && (force || Date.now() - tokensAt > cfg().flares.tokens_refresh_ms)) {
    tokens.refresh();
    tokensAt = Date.now();
  }
  const blocks = need.states ? await allBlocks() : undefined;
  const byId = new Map((blocks ?? []).map((b) => [b.blockId, b]));
  const state = async (b: RexBlock) => (await paneState(b)).state;
  const mates = secondMates();
  const mateById = new Map(mates.map((m) => [m.id, m]));
  const rows: Row[] = [];

  const fm = blocks?.find((b) => b.blockLabel === FIRSTMATE_BLOCK);
  if (fm) {
    const s = need.tokens ? tokens.latestIn(FLARES_HOME, true) : undefined;
    rows.push({
      role: "firstmate",
      title: s?.title ?? "First mate",
      label: "first mate",
      model: s?.model,
      usage: s ? tokens.sessionToday(s.id) : undefined,
      state: await state(fm),
    });
  }

  // The main home's tasks, then the workers of each second mate that runs
  // on this machine, from that second mate's own home.
  const taskDirs: TaskDir[] = [];
  const homes: { tasks: Task[]; mate?: SecondMate }[] = [{ tasks: liveTasks(ledger) }];
  for (const m of mates) {
    if (m.home === FLARES_HOME || !existsSync(join(m.home, "state"))) continue;
    let l = mateLedgers.get(m.home);
    if (!l) mateLedgers.set(m.home, (l = new Ledger(m.home)));
    homes.push({ tasks: liveTasks(l), mate: m });
  }
  const crew = await Promise.all(
    homes.flatMap(({ tasks, mate }) =>
      tasks.map(async (t): Promise<Row> => {
        const self = !mate && t.kind === "secondmate" ? mateById.get(t.id) : undefined;
        const owner = mate ?? self;
        if (t.meta?.worktree) taskDirs.push({ dir: t.meta.worktree, task: t.id, repo: t.project, mate: owner });
        const block: RexBlock | undefined = t.meta?.rex_block_id ? byId.get(t.meta.rex_block_id) : undefined;
        const live: WorkState = block ? await state(block) : blocks && t.meta?.rex_block_id ? "exited" : "unknown";
        const s = need.tokens && t.meta?.worktree ? tokens.latestIn(t.meta.worktree) : undefined;
        const project = self ? projectOfMate(self) : projectOfWork(t.id, t.project) ?? (owner ? projectOfMate(owner) : undefined);
        return {
          role: self ? "secondmate" : "crew",
          title: self ? `${project?.name ?? t.id} · second mate` : taskTitle(t.id, t.home) ?? t.id,
          label: taskLabel(t),
          model: s?.model ?? t.model,
          repo: self ? self.projects.join(", ") || t.id : t.project,
          project,
          mate: owner?.id,
          usage: s ? tokens.sessionToday(s.id) : undefined,
          state: crewState(live, t),
        };
      }),
    ),
  );
  rows.push(...crew);
  const waiting = need.waiting
    ? waitingOnCaptain().map((x) => {
        const mate = x.secondmate ? mateById.get(x.task) : undefined;
        return { ...x, group: mate ? projectOfMate(mate) : projectOfWork(x.task, x.repo) };
      })
    : [];
  projectsOf.clear();
  const worktrees = taskDirs.map((d) => d.dir);
  const homesOfMates = mates.map((m) => m.home);
  const today = need.tokens
    ? tokens.byGroup(1, (s) => {
        if (!s?.cwd) return "";
        const m = placeSession(s.cwd, mates, taskDirs).mate;
        if (m) return m.id;
        if (taskDirs.some((d) => !d.mate && inside(s.cwd!, d.dir))) return FIRST;
        const role = roleOf(s, worktrees, homesOfMates);
        return role === "firstmate" || role === "supervision" ? FIRST : "";
      })
    : new Map<string, Usage>();
  const own = rows.find((r) => r.role === "firstmate");
  const firstMate: MateSummary | undefined = own && {
    state: own.state, workers: rows.filter((r) => r.role === "crew" && !r.mate).length, today: today.get(FIRST),
  };
  const summaries = mates.map((m): MateSummary => {
    const own = rows.find((r) => r.role === "secondmate" && r.mate === m.id);
    return {
      mate: m, project: own?.project ?? projectOfMate(m), state: own?.state ?? "unknown",
      workers: rows.filter((r) => r.role === "crew" && r.mate === m.id).length, today: today.get(m.id),
    };
  });
  snap = {
    rows, waiting, taskDirs, mates, firstMate, secondMates: summaries, worktrees,
    repos: registeredProjects().length, rexUp: !need.states || blocks !== undefined, at: new Date(),
  };
  return snap;
}

// A Claude Code session's project, by its working directory: a second
// mate's home counts for that second mate's project; a live task's worktree
// for the task's project (else its second mate's); anything else for the
// project of its repository. A session the map places nowhere belongs to its
// repository's own project (repoProject), never to nothing.
const projectsOf = new Map<string, string>();
let projectsMap = projectMap();

function placeSession(cwd: string, mates: SecondMate[], taskDirs: TaskDir[], map = projectMap()): { mate?: SecondMate; project?: Project } {
  const home = mates.find((m) => inside(cwd, m.home));
  if (home) return { mate: home, project: projectOfMate(home, map) };
  const task = taskDirs.find((d) => inside(cwd, d.dir));
  if (task) return { mate: task.mate, project: projectOfWork(task.task, task.repo, map) ?? (task.mate ? projectOfMate(task.mate, map) : undefined) };
  return { project: projectOfWork(undefined, repoOf(cwd), map) };
}

export function sessionProject(s: SessionInfo | undefined): string {
  if (!s?.cwd) return repoProject(undefined);
  const map = projectMap();
  if (map !== projectsMap) {
    projectsMap = map;
    projectsOf.clear();
  }
  let name = projectsOf.get(s.id);
  if (name !== undefined) return name;
  name = placeSession(s.cwd, snap.mates, snap.taskDirs, map).project?.name ?? repoProject(s.cwd);
  projectsOf.set(s.id, name);
  return name;
}
