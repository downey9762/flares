// Report links for the Flares pane: a row whose task has a report note in the
// Obsidian vault opens it when clicked. The map of task id to the note's
// vault-relative path (data/flares/report-links.json) is Firstmate's file;
// this reads it and never writes it. The terminal doesn't make custom links
// clickable, so the pane runs macOS `open` on an obsidian:// URL itself.

import { readFileSync } from "node:fs";

// Task id to vault-relative path, `.md` and all; entries that aren't a
// non-empty string are ignored, and an unreadable file is no links at all.
export function loadLinks(path: string): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const j = JSON.parse(readFileSync(path, "utf8"));
    if (j && typeof j === "object" && !Array.isArray(j))
      for (const [id, p] of Object.entries<unknown>(j)) if (typeof p === "string" && p.trim()) out.set(id, p.trim());
  } catch {
    // missing, or replaced mid-read: the next refresh looks again
  }
  return out;
}

// obsidian://open?vault=<vault>&file=<path without .md>, both percent-encoded
// (spaces, `+`, `/` and all).
export function obsidianUrl(vault: string, path: string): string {
  const file = path.replace(/\.md$/i, "");
  return `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(file)}`;
}

export interface Opened {
  ok: boolean;
  detail: string; // why it failed, else empty
}

export type Spawn = (argv: string[]) => Promise<{ code: number; err: string }>;

const spawn: Spawn = async (argv) => {
  const proc = Bun.spawn(argv, { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill(), 10_000);
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  return { code, err };
};

// Run `open <url>`. `run` is for the tests.
export async function openUrl(url: string, run: Spawn = spawn): Promise<Opened> {
  try {
    const { code, err } = await run(["open", url]);
    return code === 0 ? { ok: true, detail: "" } : { ok: false, detail: err.trim().split("\n").pop()?.slice(0, 200) || `open exited ${code}` };
  } catch (e) {
    return { ok: false, detail: (e as Error).message };
  }
}
