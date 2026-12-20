import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DECISION_FILE, maxAnswerBytes, MERGE_REFUSED, planAnswer, planDefer, run } from "../src/lib/waitact";
import type { Waiting } from "../src/lib/waiting";

const HOME = "/fm/home";
const ask: Waiting = { kind: "decision", project: "p", task: "t1", key: "layout", text: "Which column?" };
const blocked: Waiting = { kind: "blocked", project: "p", task: "t2", key: "default", text: "stuck" };
const hold: Waiting = { kind: "hold", project: "p", task: "h1", title: "Pick one", reason: "two drafted (A) or (B)", text: "Pick one: two drafted (A) or (B)" };
const merge: Waiting = { kind: "approve", project: "p", task: "m1", text: "PR ready" };

test("a worker decision goes through fm-send --resolve-key, FM_HOME set, words untouched", () => {
  const p = planAnswer(ask, "  Use a new column.\nSecond line  ", HOME) as any;
  expect(p.call.argv).toEqual([`${HOME}/bin/fm-send.sh`, "t1", "--resolve-key", "layout", "Use a new column.\nSecond line"]);
  expect(p.call.env).toEqual({ FM_HOME: HOME });
  expect((planAnswer(blocked, "retry", HOME) as any).call.argv.slice(1, 4)).toEqual(["t2", "--resolve-key", "default"]);
});

test("an answer that starts with -- is led by a word, so fm-send does not read it as an option", () => {
  expect((planAnswer(ask, "--resolve-key x", HOME) as any).call.argv[4]).toBe("Answer: --resolve-key x");
  expect((planAnswer(ask, "-1 for that", HOME) as any).call.argv[4]).toBe("-1 for that");
});

test("a captain hold goes through fm-captain-hold answer with a decision file, or answer --release", () => {
  const a = planAnswer(hold, "Take B.", HOME) as any;
  expect(a.call.argv).toEqual([`${HOME}/bin/fm-captain-hold.sh`, "answer", "h1", "--decision-file", DECISION_FILE]);
  expect(a.call.decision).toBe("Take B.");
  expect(a.call.env).toEqual({ FM_HOME: HOME });
  const r = planAnswer(hold, "Take B.", HOME, "release") as any;
  expect(r.call.argv.at(-1)).toBe("--release");
  expect(r.call.what).toBe("answered and released");
});

test("refused before anything runs: empty, too long, merge approval, release of a decision", () => {
  expect(planAnswer(ask, "   ", HOME)).toHaveProperty("refused");
  expect((planAnswer(hold, "x".repeat(maxAnswerBytes() + 1), HOME) as any).refused).toContain("8192");
  expect(planAnswer(hold, "é".repeat(maxAnswerBytes() / 2 + 1), HOME)).toHaveProperty("refused"); // bytes, not characters
  expect((planAnswer(merge, "yes", HOME) as any).refused).toBe(MERGE_REFUSED);
  expect((planAnswer(merge, "", HOME) as any).refused).toBe(MERGE_REFUSED); // refused in full even with nothing typed
  expect(MERGE_REFUSED).toContain("approve it with Firstmate in chat, by its Q number");
  expect(planAnswer(ask, "x", HOME, "release")).toHaveProperty("refused");
  expect(planAnswer({ ...ask, key: undefined }, "x", HOME)).toHaveProperty("refused");
});

test("deferral is hold --until; a hold keeps its own reason, a decision names the question; one line, no parentheses", () => {
  const h = planDefer(hold, "2026-12-01", HOME) as any;
  expect(h.call.argv).toEqual([`${HOME}/bin/fm-captain-hold.sh`, "hold", "h1", "--reason", "two drafted A or B", "--until", "2026-12-01"]);
  expect(h.call.env).toEqual({ FM_HOME: HOME });
  const d = planDefer({ ...ask, text: "Which (old)\ncolumn?" }, "2026-12-01", HOME) as any;
  expect(d.call.argv.slice(1, 4)).toEqual(["hold", "t1", "--reason"]);
  expect(d.call.argv[4]).toBe("Deferred by the captain: Which old column?");
  expect(planDefer(ask, "soon", HOME)).toHaveProperty("refused");
  expect(planDefer(merge, "2026-12-01", HOME)).toHaveProperty("refused");
});

// A stand-in home whose scripts record how they were called.
function fakeHome() {
  const dir = mkdtempSync(join(tmpdir(), "waitact-"));
  mkdirSync(join(dir, "bin"));
  for (const n of ["fm-send.sh", "fm-captain-hold.sh"]) {
    const f = join(dir, "bin", n);
    writeFileSync(f, `#!/bin/sh
{ echo "FM_HOME=$FM_HOME"; for a in "$@"; do echo "arg:$a"; done; [ "$1" = answer ] && echo "file:$(cat "$4")"; } > "$FM_HOME/call.txt"
[ -z "$FAKE_FAIL" ] || { echo "error: no open decision with that key" >&2; exit 1; }
echo "answered"
`);
    chmodSync(f, 0o755);
  }
  return dir;
}

test("run: executes the call with FM_HOME, the decision file holding the exact words, and reports the script's words", async () => {
  const home = fakeHome();
  try {
    const p = planAnswer(hold, "Take B.\nBecause.", home) as any;
    const o = await run(p.call);
    expect(o).toEqual({ ok: true, what: "answered", detail: "answered" });
    const rec = readFileSync(join(home, "call.txt"), "utf8");
    expect(rec).toContain(`FM_HOME=${home}`);
    expect(rec).toContain("arg:answer\narg:h1\narg:--decision-file");
    expect(rec).toContain("file:Take B.\nBecause.");
    const s = planAnswer(ask, "go", home) as any;
    expect((await run(s.call)).ok).toBe(true);
    expect(readFileSync(join(home, "call.txt"), "utf8")).toContain("arg:--resolve-key\narg:layout\narg:go");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("run: a failing script is a failed outcome carrying its error", async () => {
  const home = fakeHome();
  process.env.FAKE_FAIL = "1";
  try {
    const o = await run((planAnswer(ask, "go", home) as any).call);
    expect(o.ok).toBe(false);
    expect(o.detail).toBe("error: no open decision with that key");
    expect((await run({ argv: [join(home, "bin", "missing.sh")], env: {}, what: "x" })).ok).toBe(false);
  } finally {
    delete process.env.FAKE_FAIL;
    rmSync(home, { recursive: true, force: true });
  }
});
