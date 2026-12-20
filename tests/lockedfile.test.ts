import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { updateText, withLock } from "../src/lib/lockedfile";

test("a change is made on the file as it is now, and a stale lock is cleared", () => {
  const dir = mkdtempSync(join(tmpdir(), "locked-"));
  const path = join(dir, "f.json");
  try {
    updateText(path, (t) => (t === undefined ? "1" : undefined));
    updateText(path, (t) => String(Number(t) + 1));
    expect(readFileSync(path, "utf8")).toBe("2");
    updateText(path, () => undefined); // nothing to write
    expect(readFileSync(path, "utf8")).toBe("2");
    mkdirSync(`${path}.lock`);
    utimesSync(`${path}.lock`, 1, 1); // left by a process that died
    expect(withLock(path, () => "ok")).toBe("ok");
    expect(existsSync(`${path}.lock`)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("four processes counting in one file lose no count", async () => {
  const dir = mkdtempSync(join(tmpdir(), "locked-"));
  const path = join(dir, "n");
  try {
    const script = join(dir, "count.ts");
    await Bun.write(script, `import { updateText } from ${JSON.stringify(join(import.meta.dir, "../src/lib/lockedfile"))};\nfor (let i = 0; i < 25; i++) updateText(${JSON.stringify(path)}, (t) => String(Number(t ?? 0) + 1));\n`);
    const procs = [1, 2, 3, 4].map(() => Bun.spawn([process.execPath, script], { stdout: "ignore", stderr: "pipe" }));
    expect(await Promise.all(procs.map((p) => p.exited))).toEqual([0, 0, 0, 0]);
    expect(readFileSync(path, "utf8")).toBe("100");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
