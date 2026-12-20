// Where the flares and its Firstmate home are. Split out of paths.ts so the
// config loader (which paths.ts itself reads) can find the home without a cycle.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

// The Firstmate home is the flares repo's parent directory, or its
// grandparent when that parent is projects/ (<home>/projects/flares).
export function homeOf(flares: string): string {
  const parent = dirname(flares);
  return basename(parent) === "projects" ? dirname(parent) : parent;
}

// The flares repo. A binary from bin/build (<flares>/build/<name>) sees
// Bun's embedded filesystem as import.meta.dir, so it goes by its own path.
const compiled = import.meta.dir.startsWith("/$bunfs") || import.meta.dir.includes("~BUN");
export const FLARES = compiled ? dirname(dirname(process.execPath)) : join(import.meta.dir, "..", "..");

// A flares run from a task worktree (~/.treehouse/<pool>/<n>/flares) is not inside
// a home, so what it derives has no state/ directory: the FM_HOME of the
// environment it was started in, else ~/firstmate, is the home then.
function findHome(): string {
  const derived = homeOf(FLARES);
  if (existsSync(join(derived, "state"))) return derived;
  for (const h of [process.env.FM_HOME, join(homedir(), "firstmate")])
    if (h && existsSync(join(h, "state"))) return h;
  return derived;
}

export const FLARES_HOME = process.env.FLARES_HOME || findHome();
