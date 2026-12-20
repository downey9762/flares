// A file several flares panes write: changes to it go through here, so each is
// made on the file as it is NOW (under a lock), not on a copy the pane read
// earlier, and one pane never writes over another's change.

import { mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Written beside and renamed over, so a reader never sees half a file. The
// beside-file is this process's own, so two writers never share it.
export function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

// Run `fn` holding `<path>.lock`. The lock is a directory (making one is atomic);
// one left by a process that died is cleared after 10 seconds, and a lock still
// held after 3 seconds is an error.
export function withLock<T>(path: string, fn: () => T): T {
  mkdirSync(dirname(path), { recursive: true });
  const lock = `${path}.lock`;
  const until = Date.now() + 3000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10_000) rmdirSync(lock);
      } catch {}
      if (Date.now() > until) throw new Error(`${lock} is held by another pane`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
    }
  }
  try {
    return fn();
  } finally {
    try {
      rmdirSync(lock);
    } catch {}
  }
}

// Read the file's text (undefined when it is not there), let `change` make the
// new text from it (undefined: write nothing), and write that, all under the lock.
export function updateText(path: string, change: (text: string | undefined) => string | undefined): void {
  withLock(path, () => {
    let text: string | undefined;
    try {
      text = readFileSync(path, "utf8");
    } catch {}
    const next = change(text);
    if (next !== undefined) writeAtomic(path, next);
  });
}
