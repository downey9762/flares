// The project map: the captain's major work projects, and how sessions,
// tasks and briefing items find their project. One file in the Firstmate home,
// <home>/config/project-map (or FLARES_PROJECT_MAP), in the rule format of
// Firstmate's config/herdr-project-groups (docs/herdr-backend.md "Project
// groups"): a group name, then selectors. This file adds selectors for tags,
// a color and the work sources (README). Without it, the rule
// lines of config/herdr-project-groups are used, so a home that already
// groups its Herdr agents gets the same groups here.
//
// Also here: the selected project, shared by the flares and the briefing
// through one small file, and the second mates of data/secondmates.md, whose
// homes and workers count toward their projects.

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { cfg, SPEC } from "./config";
import { CONFIG, DATA, PROJECT_MAP, SELECTION, TREEHOUSE } from "./paths";
import { PALETTE as palette } from "./theme";

export interface Project {
  name: string;
  color: string;
  tags: string[];
  rank: number; // 0-based order of first appearance
}

type Kind = "task" | "repo" | "any" | "jira" | "jira-label" | "wiki" | "notion" | "notion-tag";
interface Rule {
  project: Project;
  kind: Kind;
  value: string; // lower case; "" for *
}

export interface ProjectMap {
  projects: Project[];
  rules: Rule[];
  file?: string; // the file read, if any
  warnings: string[];
}

// Aura's named colors, for color:<name>.
const NAMED: Record<string, string> = {
  purple: palette.series[0], pink: palette.series[1], cyan: palette.series[2], orange: palette.series[3],
  green: palette.series[4], blue: palette.series[5], red: palette.series[6], white: palette.series[7],
};

// Whitespace-separated words; a selector value may be double-quoted to hold
// spaces (wiki:"Atlas Core").
function words(line: string): string[] {
  return [...line.matchAll(/(?:[^\s"]+|"[^"]*")+/g)].map((m) => m[0].replaceAll('"', ""));
}

export function parseMap(text: string, file?: string): ProjectMap {
  const map: ProjectMap = { projects: [], rules: [], file, warnings: [] };
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  // `on`, `off` or nothing: Herdr's switch with no rules.
  if (lines.length <= 1 && /^(on|off)?$/i.test(lines[0] ?? "")) return map;
  const byName = new Map<string, Project>();
  for (const line of lines) {
    const [name, ...sels] = words(line);
    if (!/^[A-Za-z0-9._+-]{1,32}$/.test(name)) {
      map.warnings.push(`ignoring rule with invalid group name "${name}"`);
      continue;
    }
    let p = byName.get(name);
    if (!p) {
      p = { name, color: "", tags: [], rank: map.projects.length };
      byName.set(name, p);
      map.projects.push(p);
    }
    for (const s of sels) {
      if (s === "*") {
        map.rules.push({ project: p, kind: "any", value: "" });
        continue;
      }
      const i = s.indexOf(":");
      const key = s.slice(0, i).toLowerCase(), value = s.slice(i + 1);
      if (i <= 0 || !value) map.warnings.push(`${name}: ignoring selector "${s}"`);
      else if (key === "tag") p.tags.push(value.replace(/^#/, ""));
      else if (key === "color") {
        const c = NAMED[value.toLowerCase()] ?? (/^#[0-9a-f]{6}$/i.test(value) ? value : "");
        if (c) p.color = c;
        else map.warnings.push(`${name}: ignoring color "${value}" (#rrggbb or ${Object.keys(NAMED).join(", ")})`);
      } else if (["task", "repo", "jira", "jira-label", "wiki", "notion", "notion-tag"].includes(key))
        map.rules.push({ project: p, kind: key as Kind, value: value.toLowerCase() });
      else map.warnings.push(`${name}: ignoring unknown selector "${s}"`);
    }
  }
  // Projects without a color take the series colors in order.
  for (const p of map.projects) if (!p.color) p.color = palette.series[p.rank % (palette.series.length - 1)];
  return map;
}

let cache: { key: string; map: ProjectMap } | undefined;

// The project map, re-read when its file changes.
export function projectMap(): ProjectMap {
  // A map named by FLARES_PROJECT_MAP or paths.project_map stands alone; the default also falls back to Firstmate's own.
  const named = !!process.env.FLARES_PROJECT_MAP || cfg().paths.project_map !== SPEC.paths.project_map.def;
  const files = named ? [PROJECT_MAP] : [PROJECT_MAP, join(CONFIG, "herdr-project-groups")];
  const file = files.find((f) => existsSync(f));
  let key = "";
  try {
    key = file ? `${file}:${statSync(file).mtimeMs}` : "";
  } catch {}
  if (cache?.key === key) return cache.map;
  let map: ProjectMap = { projects: [], rules: [], warnings: [] };
  try {
    if (file) map = parseMap(readFileSync(file, "utf8"), file);
  } catch {}
  cache = { key, map };
  return map;
}

export function projectNamed(name: string | undefined, map = projectMap()): Project | undefined {
  const n = name?.toLowerCase();
  return n ? map.projects.find((p) => p.name.toLowerCase() === n) : undefined;
}

// First rule of `kind` that `hit` accepts, in file order.
function first(map: ProjectMap, kind: Kind, hit: (value: string) => boolean): Project | undefined {
  return map.rules.find((r) => r.kind === kind && hit(r.value))?.project;
}

// A Firstmate task or a working directory's repository, as Herdr groups it:
// task-id prefixes win over repository names, which win over *.
export function projectOfWork(task: string | undefined, repo: string | undefined, map = projectMap()): Project | undefined {
  const t = task?.toLowerCase(), r = repo?.toLowerCase();
  return (t ? first(map, "task", (v) => t === v || t.startsWith(v + "-")) : undefined) ??
    (r ? first(map, "repo", (v) => r === v) : undefined) ??
    first(map, "any", () => true);
}

// What a briefing item carries for matching (see Item in tasks.ts).
export interface SourceItem {
  id: string;
  source: string;
  project?: string;
  labels?: string[];
  database?: string;
}

// A briefing item's project: the project the collector named, else the
// source's container (Jira key, Wiki project, Notion database), else its
// labels or tags, else *.
export function projectOfItem(x: SourceItem, map = projectMap()): Project | undefined {
  const named = projectNamed(x.project, map);
  if (named) return named;
  const src = x.source.toLowerCase(), id = x.id.toLowerCase(), proj = x.project?.toLowerCase();
  const labels = (x.labels ?? []).map((l) => l.toLowerCase());
  const db = x.database?.toLowerCase();
  const container =
    src === "jira" ? first(map, "jira", (v) => id.startsWith(v + "-") || proj === v)
    : src === "wiki" ? first(map, "wiki", (v) => proj === v)
    : src === "notion" ? first(map, "notion", (v) => db === v)
    : undefined;
  const label =
    src === "jira" ? first(map, "jira-label", (v) => labels.includes(v))
    : src === "notion" ? first(map, "notion-tag", (v) => labels.includes(v))
    : undefined;
  return container ?? label ?? first(map, "any", () => true);
}

// The repository a working directory belongs to: the checkout under a
// treehouse slot (~/.treehouse/<pool>/<slot>/<repo>), a Herdr project or
// thread (~/.herdr-projects/<repo>[/threads/<t>]), a Herdr worktree
// (~/.herdr/worktrees/<repo>/<worktree>, also ~/.herdr-worktrees/), a
// Firstmate project clone (<home>/projects/<repo>), else the directory's own name.
export function repoOf(cwd: string): string {
  if (cwd.startsWith(TREEHOUSE + sep)) {
    const parts = cwd.slice(TREEHOUSE.length + 1).split(sep);
    if (parts[2]) return parts[2];
  }
  const parts = cwd.split(sep);
  const hp = parts.indexOf(".herdr-projects");
  if (hp >= 0 && parts[hp + 1]) return parts[hp + 1];
  const wt = parts.findIndex((p, i) => p === "worktrees" && parts[i - 1] === ".herdr");
  if (wt >= 0 && parts[wt + 1]) return parts[wt + 1];
  const wt2 = parts.indexOf(".herdr-worktrees");
  if (wt2 >= 0 && parts[wt2 + 1]) return parts[wt2 + 1];
  const i = parts.lastIndexOf("projects");
  if (i >= 0 && parts[i + 1]) return parts[i + 1];
  return basename(cwd);
}

// The project of a session no map rule claims: its repository's own name
// (case folded, `_` as `-`), so no work goes unattributed. A session whose
// directory is the user's home itself has no repository, so it is "~".
export const HOME_PROJECT = "~";
export function repoProject(cwd: string | undefined): string {
  if (!cwd || cwd.replace(/\/+$/, "") === homedir()) return HOME_PROJECT;
  return repoOf(cwd).toLowerCase().replaceAll("_", "-");
}

// Second mates (data/secondmates.md, the route format bin/fm-secondmate-registry-lib.sh
// parses): each runs Claude Code in its own home, and its projects are the
// repositories it was given.
export interface SecondMate {
  id: string;
  home: string;
  projects: string[]; // repository names
}

const MATE = /^- ([A-Za-z0-9._-]+) - .+ \((?:host:[^;)]*;\s*root:[^;)]*;\s*)?home:\s*([^;)]*);\s*scope:.*;\s*projects:\s*([^;)]*);\s*added\s+\d{4}-\d{2}-\d{2}\)\s*$/;
let mates: { mtime: number; list: SecondMate[] } = { mtime: -1, list: [] };

export function secondMates(): SecondMate[] {
  const f = join(DATA, "secondmates.md");
  let mtime = 0;
  try {
    mtime = statSync(f).mtimeMs;
  } catch {
    return [];
  }
  if (mtime === mates.mtime) return mates.list;
  const list: SecondMate[] = [];
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = MATE.exec(line);
    if (m) list.push({ id: m[1], home: m[2].trim().replace(/\/+$/, ""), projects: m[3].split(",").map((p) => p.trim()).filter(Boolean) });
  }
  mates = { mtime, list };
  return list;
}

export const inside = (path: string, dir: string) => path === dir || path.startsWith(dir + "/");

// A second mate's project: the first of its repositories the map places.
export function projectOfMate(m: SecondMate, map = projectMap()): Project | undefined {
  for (const repo of m.projects) {
    const p = projectOfWork(m.id, repo, map);
    if (p) return p;
  }
  return undefined;
}

// The selected project: All (undefined) or a project name. The flares and
// the briefing both read it, and either one's `p` key moves it.
export function readSelection(map = projectMap()): string | undefined {
  try {
    return projectNamed(readFileSync(SELECTION, "utf8").trim(), map)?.name;
  } catch {
    return undefined;
  }
}

export function selectionStamp(): number {
  try {
    return statSync(SELECTION).mtimeMs;
  } catch {
    return 0;
  }
}

// All, then each project in map order, then All again (`by` -1 goes back).
export function cycleSelection(by: 1 | -1, map = projectMap()): string | undefined {
  const names = [undefined, ...map.projects.map((p) => p.name)];
  const at = Math.max(0, names.indexOf(readSelection(map)));
  const next = names[(at + by + names.length) % names.length];
  try {
    mkdirSync(dirname(SELECTION), { recursive: true });
    writeFileSync(SELECTION + ".tmp", (next ?? "") + "\n");
    renameSync(SELECTION + ".tmp", SELECTION);
  } catch {}
  return next;
}

// "#tag #tag", for headers.
export const tagText = (p: Project) => p.tags.map((t) => `#${t}`).join(" ");
