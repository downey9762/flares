// Read-only access to Rex through its CLI. Every call passes
// --autostart=false so a dashboard never starts a server, and every block call
// names the session explicitly (the CLI otherwise defaults to the caller's).

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function rexBin(): string {
  const dir = process.env.REX_BIN_DIR;
  if (dir && existsSync(join(dir, "rex"))) return join(dir, "rex");
  return (
    Bun.which("rex") ??
    join(homedir(), "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex")
  );
}

const REX = rexBin();

export async function rex(args: string[], timeoutMs = 4000): Promise<any | undefined> {
  const proc = Bun.spawn([REX, ...args, "--autostart=false"], { stdout: "pipe", stderr: "ignore" });
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  const text = await new Response(proc.stdout).text();
  clearTimeout(timer);
  if ((await proc.exited) !== 0) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export interface RexBlock {
  sessionId: string;
  sessionLabel: string;
  windowId: string;
  blockId: string;
  blockLabel: string;
}

export const allBlocks = (): Promise<RexBlock[] | undefined> => rexTree();

export interface StatusRecord {
  id?: string;
  state: "idle" | "working" | "done" | "blocked" | "error";
  kind?: string;
  msg?: string;
  app?: string; // the program reporting (claude-code, codex...)
  effective_app?: string;
  owner?: { pid: number; name: string };
}

export interface ProcessInfo {
  foreground?: { name: string; pid: number; cwd?: string };
  ancestors?: { name: string; pid: number }[];
}

export async function paneState(b: RexBlock): Promise<{ state: WorkState; msg?: string }> {
  const { state, msg } = await probeBlock(b);
  return { state, msg };
}

export type WorkState = "working" | "idle" | "blocked" | "error" | "exited" | "unknown";

// A pane's state from Rex's program-status records (OSC 7501). A record counts
// only while the process that reported it is still in the foreground chain,
// the same rule Firstmate's Rex backend uses. A finished turn ("done") is an
// agent waiting at its prompt, so it reads as idle.
export function trustedRecords(records: StatusRecord[] | undefined, proc: ProcessInfo | undefined): StatusRecord[] {
  const live = new Set<number>();
  if (proc?.foreground) live.add(proc.foreground.pid);
  for (const a of proc?.ancestors ?? []) live.add(a.pid);
  return (records ?? []).filter((r) => !r.owner || live.has(r.owner.pid) || r.state === "done" || r.state === "error");
}

export function deriveState(records: StatusRecord[] | undefined, proc: ProcessInfo | undefined): { state: WorkState; msg?: string } {
  return stateOf(trustedRecords(records, proc), proc);
}

// The state from the records already filtered by trustedRecords.
function stateOf(trusted: StatusRecord[], proc: ProcessInfo | undefined): { state: WorkState; msg?: string } {
  if (!proc) return { state: "unknown" };
  const root = trusted.find((r) => !r.id);
  const blockedChild = trusted.find((r) => r.id && r.state === "blocked");
  if (root?.state === "blocked") return { state: "blocked", msg: root.msg };
  if (blockedChild) return { state: "blocked", msg: blockedChild.msg };
  if (root) return { state: root.state === "done" ? "idle" : root.state, msg: root.msg };
  if (/^-?(zsh|bash|fish|sh|login)$/.test(proc.foreground?.name ?? "")) return { state: "exited" };
  return { state: "unknown" };
}

// ---- the whole of Rex, windows (tabs) and their labels included (the Fleet pane) ----

export interface TreeBlock extends RexBlock {
  windowLabel: string;
}

// Every block of every session in Rex's own order (sessions, then tabs, then
// panes), with the label of the tab it is in. undefined when Rex is unreachable.
export async function rexTree(timeoutMs = 4000, parallel = 8): Promise<TreeBlock[] | undefined> {
  const ls = await rex(["ls", "--json"], timeoutMs);
  if (!ls?.sessions) return undefined;
  const views = await pool<any, any>(ls.sessions, parallel, (s) => rex(["session", "inspect", s.session_id, "--json"], timeoutMs));
  const out: TreeBlock[] = [];
  ls.sessions.forEach((s: any, i: number) => {
    for (const w of views[i]?.windows ?? [])
      for (const layer of w.layers ?? [])
        for (const b of layer.blocks ?? [])
          out.push({
            sessionId: s.session_id, sessionLabel: s.label ?? "", windowId: w.window_id, windowLabel: w.label ?? "",
            blockId: b.block_id, blockLabel: b.label ?? "",
          });
  });
  return out;
}

export interface Probe {
  state: WorkState;
  msg?: string;
  app?: string; // which agent program it is, as it reports itself
  agent: boolean; // an agent (Claude Code, Codex...) reports its status to this pane: it is not a plain shell
}

export async function probeBlock(b: RexBlock, timeoutMs = 4000): Promise<Probe> {
  const [status, proc] = await Promise.all([
    rex(["block", "call", "-s", b.sessionId, "-b", b.blockId, "program_status"], timeoutMs),
    rex(["block", "call", "-s", b.sessionId, "-b", b.blockId, "process"], timeoutMs),
  ]);
  const trusted = trustedRecords(status?.records, proc);
  const { state, msg } = stateOf(trusted, proc);
  return { state, msg, app: trusted.find((r) => r.effective_app || r.app)?.effective_app ?? trusted.find((r) => r.app)?.app, agent: trusted.length > 0 };
}

// Map `items` through `fn`, at most `n` at a time, keeping the order.
export async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

async function run(args: string[]): Promise<string | undefined> {
  const proc = Bun.spawn([REX, ...args, "--autostart=false"], { stdout: "ignore", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill(), 4000);
  const err = await new Response(proc.stderr).text();
  clearTimeout(timer);
  return (await proc.exited) === 0 ? undefined : err.trim().split("\n")[0] || `rex ${args[0]} failed`;
}

// Go to a block: its tab and pane in its session, and (when `from` is another
// session, or not known) make the app show that session. The first is a server
// call, which always works; the second is a client action of the Rex app
// (session.select), which the app takes only with Remote Control on (Rex
// Settings, General). undefined when it worked, else why not.
export async function focusBlock(b: { sessionId: string; windowId: string; blockId: string }, from?: string): Promise<string | undefined> {
  const why = await run(["block", "focus", "-s", b.sessionId, "-w", b.windowId, b.blockId]);
  if (why) return why;
  if (from === b.sessionId) return undefined;
  const sel = await run(["do", "session.select", `session_id=${b.sessionId}`, `window_id=${b.windowId}`]);
  if (!sel) return undefined;
  return /Remote Control/i.test(sel)
    ? "tab focused, but the app won't switch session: turn on Remote Control (Rex Settings, General)"
    : `went to its tab, but could not switch sessions: ${sel}`;
}
