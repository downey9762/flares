// What the Flares pane does for the captain: answer an item, release a hold,
// defer an item. Every write goes through Firstmate's own scripts, run with
// FM_HOME set to the home explicitly; nothing here touches state/ or data/.
//
//   decision, blocked  bin/fm-send.sh <task> --resolve-key <key> <answer>
//                      sends the answer to the worker and closes the key in
//                      the task's status log (fm-send's own "answerer-closes")
//   hold               bin/fm-captain-hold.sh answer <task> --decision-file <f>
//                      records the captain's exact words and closes the call;
//                      with --release, lifts the hold so held work resumes
//   defer              bin/fm-captain-hold.sh hold <task> --reason <r> --until D
//                      the existing hold --until mechanism
//
// A merge awaiting approval has no script call for an answer here: it is
// listed and ranked, and approved with Firstmate in chat, by its Q number.
//
// plan() builds the call and runs nothing; run() executes it. The pane and
// the tests share them.

import { cfg } from "./config";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Waiting } from "./waiting";

export type Mode = "answer" | "release";

export interface Call {
  argv: string[];
  env: Record<string, string>;
  // For a hold answer: the decision file's text, which run() writes to a temp
  // file and passes as the one argument that is a placeholder in argv.
  decision?: string;
  what: string; // the result's verb on success: "answered", "released"
}

export type Plan = { call: Call } | { refused: string };

// fm-captain-hold's own limit on a decision file.
// The longest answer sent is status.max_answer_bytes, and a script may take status.answer_timeout_ms.
export const maxAnswerBytes = (): number => cfg().status.max_answer_bytes;
export const DECISION_FILE = "<decision-file>";
// Said in full wherever it is shown (never cut): it is the one thing to do.
export const MERGE_REFUSED = "a merge approval is not answered in this pane: approve it with Firstmate in chat, by its Q number";

const FM_SEND = (home: string) => join(home, "bin", "fm-send.sh");
const FM_HOLD = (home: string) => join(home, "bin", "fm-captain-hold.sh");

// An answer, with its words kept exactly as typed except that fm-send reads a
// leading `--word` as an option of its own, so such an answer is led by a word.
function sendText(text: string): string {
  return /^--/.test(text) ? `Answer: ${text}` : text;
}

export function planAnswer(w: Waiting, text: string, home: string, mode: Mode = "answer"): Plan {
  if (w.kind === "approve") return { refused: MERGE_REFUSED };
  const answer = text.trim();
  if (!answer) return { refused: "an answer needs some text" };
  const env = { FM_HOME: home };
  if (w.kind === "decision" || w.kind === "blocked") {
    if (mode === "release") return { refused: "only a hold can be released" };
    if (!w.key) return { refused: "this item has no decision key to close" };
    return { call: { argv: [FM_SEND(home), w.task, "--resolve-key", w.key, sendText(answer)], env, what: "answered" } };
  }
  if (Buffer.byteLength(answer) > maxAnswerBytes()) {
    return { refused: `the answer is ${Buffer.byteLength(answer)} bytes; a hold takes at most ${maxAnswerBytes()}` };
  }
  return {
    call: {
      argv: [FM_HOLD(home), "answer", w.task, "--decision-file", DECISION_FILE, ...(mode === "release" ? ["--release"] : [])],
      env, decision: answer, what: mode === "release" ? "answered and released" : "answered",
    },
  };
}

// Deferral goes through hold --until. The reason is the hold's own when the
// item is a hold already; else it names the question the deferral is for.
export function planDefer(w: Waiting, until: string, home: string): Plan {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until)) return { refused: "a deferral needs a date, YYYY-MM-DD" };
  if (w.kind === "approve") return { refused: "a merge approval is not deferred here: tell Firstmate in chat" };
  const base = (w.kind === "hold" ? w.reason || w.title : w.text) || w.task;
  const reason = (w.kind === "hold" ? base : `Deferred by the captain: ${base}`)
    // tasks-axi takes one line and no parentheses
    .replace(/[()]/g, "").replace(/\s+/g, " ").trim().slice(0, 300);
  return { call: { argv: [FM_HOLD(home), "hold", w.task, "--reason", reason, "--until", until], env: { FM_HOME: home }, what: `deferred to ${until}` } };
}

export interface Outcome {
  ok: boolean;
  what: string;
  detail: string; // the script's own words, last lines
}


function tail(s: string): string {
  const lines = s.split("\n").map((l) => l.trim()).filter(Boolean);
  return lines.slice(-3).join(" · ").slice(0, 300);
}

export async function run(call: Call, timeoutMs = cfg().status.answer_timeout_ms): Promise<Outcome> {
  let dir: string | undefined;
  try {
    const argv = [...call.argv];
    if (call.decision !== undefined) {
      dir = mkdtempSync(join(tmpdir(), "flares-answer-"));
      const file = join(dir, "decision.txt");
      writeFileSync(file, call.decision + "\n", { mode: 0o600 });
      argv[argv.indexOf(DECISION_FILE)] = file;
    }
    const proc = Bun.spawn(argv, { env: { ...process.env, ...call.env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    clearTimeout(timer);
    const detail = tail(code === 0 ? out || err : err || out);
    if (code === 0) return { ok: true, what: call.what, detail };
    return { ok: false, what: call.what, detail: detail || `exit ${code}` };
  } catch (e) {
    return { ok: false, what: call.what, detail: (e as Error).message };
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}
