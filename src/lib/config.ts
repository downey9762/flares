// The flares's one config file, TOML, at <home>/config/flares.toml
// (FLARES_CONFIG names another). Local and the captain's own: the home's
// config/ directory is gitignored. Every pane and script reads it through
// cfg(), so there is one loader:
//
//   - no file at all is fine: every parameter has the default in configspec.ts
//   - an unknown table or key, a value of the wrong kind or out of range, or a
//     file that is not TOML never crashes anything: the bad part falls back to
//     its default and a one-line warning is kept for the affected pane
//     (warningFor), which Screen shows in its last line
//   - the file is looked at again when its modification time changes, at most
//     every flares.reload_check_ms, so a running pane picks a change up
//     without a restart (a path or a pane's start-up choice needs a restart)
//   - an environment variable that existed before the file (FLARES_REFRESH_MS
//     and the like) still overrides it

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ROLES, SPEC, type Config, type Spec } from "./configspec";
import { FLARES_HOME } from "./home";

export { SPEC, ROLES } from "./configspec";
export type { Config } from "./configspec";

export const configPath = (): string => process.env.FLARES_CONFIG || join(FLARES_HOME, "config", "flares.toml");

// Warnings that belong to no table (the file does not parse, an unknown table).
export const GLOBAL = "*";

export interface Loaded {
  values: Config;
  warnings: Record<string, string[]>; // by table; GLOBAL for the whole file
  path: string;
  exists: boolean;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

type Parsed<T> = { ok: true; value: T } | { ok: false; why: string };

function check(spec: Spec<any>, v: unknown): Parsed<any> {
  const bad = (why: string): Parsed<any> => ({ ok: false, why });
  switch (spec.kind) {
    case "int":
    case "number": {
      if (typeof v !== "number" || !Number.isFinite(v)) return bad(`expected a number, got ${show(v)}`);
      if (spec.kind === "int" && !Number.isInteger(v)) return bad(`expected a whole number, got ${show(v)}`);
      if (spec.min !== undefined && v < spec.min) return bad(`${show(v)} is below the least, ${spec.min}`);
      if (spec.max !== undefined && v > spec.max) return bad(`${show(v)} is above the most, ${spec.max}`);
      return { ok: true, value: v };
    }
    case "bool":
      return typeof v === "boolean" ? { ok: true, value: v } : bad(`expected true or false, got ${show(v)}`);
    case "string":
    case "path":
      return typeof v === "string" ? { ok: true, value: v } : bad(`expected a string, got ${show(v)}`);
    case "enum":
      return typeof v === "string" && spec.options!.includes(v) ? { ok: true, value: v } : bad(`expected one of ${spec.options!.join(", ")}, got ${show(v)}`);
    case "color":
      return typeof v === "string" && HEX.test(v) ? { ok: true, value: v } : bad(`expected a colour like #a277ff, got ${show(v)}`);
    case "list": {
      if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) return bad(`expected a list of strings, got ${show(v)}`);
      if (spec.min !== undefined && v.length < spec.min) return bad(`needs at least ${spec.min} items, got ${v.length}`);
      if (spec.items === "color") {
        const x = v.find((c) => !HEX.test(c));
        if (x !== undefined) return bad(`expected colours like #a277ff, got ${show(x)}`);
      }
      if (spec.options) {
        const x = v.find((c) => !spec.options!.includes(c));
        if (x !== undefined) return bad(`${show(x)} is not one of ${spec.options.join(", ")}`);
      }
      return { ok: true, value: v };
    }
  }
}

const show = (v: unknown): string => (typeof v === "string" ? JSON.stringify(v) : Array.isArray(v) ? `[${v.length} items]` : typeof v === "object" && v ? "a table" : String(v));

// An environment value, read as the spec's kind.
function fromEnv(spec: Spec<any>, raw: string): unknown {
  if (spec.kind === "int" || spec.kind === "number") return raw.trim() === "" ? NaN : Number(raw);
  if (spec.kind === "bool") return raw === "true" ? true : raw === "false" ? false : raw;
  if (spec.kind === "list") return raw.split(",").map((s) => s.trim()).filter(Boolean);
  return raw;
}

// `{home}` and a leading `~`, expanded.
export function expandPath(p: string, home = FLARES_HOME): string {
  return p.replaceAll("{home}", home).replace(/^~(?=$|\/)/, homedir());
}

export function defaults(): Config {
  const out: any = {};
  for (const [t, keys] of Object.entries(SPEC)) {
    out[t] = {};
    for (const [k, s] of Object.entries(keys as Record<string, Spec<any>>)) out[t][k] = Array.isArray(s.def) ? [...s.def] : s.def;
  }
  return out;
}

// Read `text` (the file's contents, or undefined for no file) against the schema.
export function parseConfig(text: string | undefined, env: Record<string, string | undefined> = process.env): { values: Config; warnings: Record<string, string[]> } {
  const values = defaults();
  const warnings: Record<string, string[]> = {};
  const warn = (table: string, msg: string) => (warnings[table] ??= []).push(msg);
  let doc: Record<string, unknown> = {};
  if (text !== undefined && text.trim() !== "") {
    try {
      const parsed = Bun.TOML.parse(text);
      doc = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch (e) {
      warn(GLOBAL, `flares.toml is not valid TOML (${String((e as Error).message).split("\n")[0].slice(0, 80)}); using the defaults`);
    }
  }
  for (const [t, body] of Object.entries(doc)) {
    const keys = (SPEC as Record<string, Record<string, Spec<any>>>)[t];
    if (!keys) {
      warn(GLOBAL, `flares.toml: [${t}] is not a table of settings; ignored`);
      continue;
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      warn(t, `flares.toml: ${t} must be a table; ignored`);
      continue;
    }
    for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
      const spec = keys[k];
      if (!spec) {
        warn(t, `flares.toml: ${t}.${k} is not a setting; ignored`);
        continue;
      }
      const r = check(spec, v);
      if (r.ok) (values as any)[t][k] = r.value;
      else warn(t, `flares.toml: ${t}.${k}: ${r.why}; using ${show(spec.def)}`);
    }
  }
  // An environment variable that predates the file wins over it.
  for (const [t, keys] of Object.entries(SPEC)) {
    for (const [k, spec] of Object.entries(keys as Record<string, Spec<any>>)) {
      const raw = spec.env ? env[spec.env] : undefined;
      if (raw === undefined || raw === "") continue;
      const r = check(spec, fromEnv(spec, raw));
      if (r.ok) (values as any)[t][k] = r.value;
      else warn(t, `${spec.env}=${raw}: ${r.why}; ignored`);
    }
  }
  // Cross-checks: a value that names another setting.
  const s = values.status;
  if (!s.tiers.includes(s.default_tier)) {
    warn("status", `flares.toml: status.default_tier ${show(s.default_tier)} is not in status.tiers; using ${show(s.tiers[0])}`);
    s.default_tier = s.tiers[0];
  }
  if (s.tier_colors.length !== s.tiers.length) {
    warn("status", `flares.toml: status.tier_colors has ${s.tier_colors.length} items for ${s.tiers.length} tiers; the last is repeated or cut`);
    s.tier_colors = s.tiers.map((_, i) => s.tier_colors[Math.min(i, s.tier_colors.length - 1)] ?? "muted");
  }
  if (new Set(s.tiers).size !== s.tiers.length || s.tiers.length === 0) {
    warn("status", "flares.toml: status.tiers must be a list of different names; using P1, P2, P3");
    s.tiers = [...SPEC.status.tiers.def];
    s.default_tier = SPEC.status.default_tier.def;
    s.tier_colors = [...SPEC.status.tier_colors.def];
  }
  const colSets: [string, string, string[], string[]][] = [
    ["status", "columns", s.columns, ["work"]],
  ];
  for (const [t, k, cols, need] of colSets) {
    if (!need.every((n) => cols.includes(n)) || new Set(cols).size !== cols.length) {
      warn(t, `flares.toml: ${t}.${k} must list ${need[0]} once and no column twice; using the default`);
      (values as any)[t][k] = [...(SPEC as any)[t][k].def];
    }
  }
  return { values, warnings };
}

// ---- the store: the file, looked at again when it changes ----

export class ConfigStore {
  private loaded: Loaded | undefined;
  private forced: Loaded | undefined;
  private stamp = "";
  private checked = -Infinity;

  constructor(private pathOf: () => string = configPath, private envOf: () => Record<string, string | undefined> = () => process.env) {}

  // The current settings. The file is statted at most every flares.reload_check_ms
  // (`force` always), and read again only when its modification time or size changed.
  get(force = false): Loaded {
    if (this.forced) return this.forced;
    const now = Date.now();
    if (this.loaded && !force && now - this.checked < this.loaded.values.flares.reload_check_ms) return this.loaded;
    this.checked = now;
    const path = this.pathOf();
    let stamp = "missing";
    try {
      const st = statSync(path);
      stamp = `${st.mtimeMs}:${st.size}`;
    } catch {}
    if (this.loaded && stamp === this.stamp && path === this.loaded.path) return this.loaded;
    let text: string | undefined;
    if (stamp !== "missing") {
      try {
        text = readFileSync(path, "utf8");
      } catch {
        text = undefined;
      }
    }
    this.stamp = stamp;
    this.loaded = { ...parseConfig(text, this.envOf()), path, exists: text !== undefined };
    return this.loaded;
  }

  // For tests: use `text` as the file's contents (no file, no environment) until
  // setText(undefined) puts the real file back.
  setText(text: string | undefined): void {
    this.forced = text === undefined ? undefined : { ...parseConfig(text, {}), path: "(test)", exists: true };
  }
}

const store = new ConfigStore();
export const useConfigText = (text: string | undefined): void => store.setText(text);

// The settings, current: `cfg().status.done_days`.
export const cfg = (): Config => store.get().values;
export const loadedConfig = (force = false): Loaded => store.get(force);

// The one-line warning a pane shows for its table (and the whole-file ones),
// or undefined when the config is fine for it.
export function warningFor(table: string, l: Loaded = store.get()): string | undefined {
  const all = [...(l.warnings[GLOBAL] ?? []), ...(l.warnings[table] ?? [])];
  if (!all.length) return undefined;
  return `⚠ ${all[0]}${all.length > 1 ? ` (+${all.length - 1} more: bin/config check)` : ""}`;
}

// A path setting, with `{home}` and `~` expanded.
export const pathOf = (table: "paths", key: keyof Config["paths"]): string => expandPath(cfg()[table][key]);

// Does key `k` (as the terminal reports it) match one of a key setting's keys?
// A space is reported as " " and written `space` in the file.
export const keyIs = (k: string, keys: string[]): boolean => keys.includes(k === " " ? "space" : k);

// Run `fn` every cfg-given interval, re-reading the interval each time so a
// changed value applies from the next run on. Returns a stop function.
export function every(ms: () => number, fn: () => void): () => void {
  let t: ReturnType<typeof setTimeout>;
  let stopped = false;
  const next = () => {
    if (stopped) return;
    t = setTimeout(() => {
      try {
        fn();
      } finally {
        next();
      }
    }, ms());
  };
  next();
  return () => {
    stopped = true;
    clearTimeout(t);
  };
}

// ---- flares.example.toml, generated from the schema ----

const tomlValue = (v: unknown): string => (typeof v === "string" ? JSON.stringify(v) : Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(", ")}]` : String(v));

export function exampleToml(): string {
  const out = [
    "# flares.toml: flares's settings. Copy this file to <firstmate home>/config/flares.toml",
    "# (or point FLARES_CONFIG at it) and change what you like. Every line below is the default,",
    "# so a file with nothing in it, or no file, behaves the same. Panes pick a change up when the",
    "# file is saved (a path needs a restart). A line the",
    "# flares does not understand is ignored with a one-line warning in the affected pane.",
    "#",
    "# This file is generated from src/lib/configspec.ts: `bin/config example > flares.example.toml`.",
    "# A new setting is added there, never here (see the README).",
    "",
  ];
  for (const [t, keys] of Object.entries(SPEC)) {
    out.push(`[${t}]`);
    for (const [k, s] of Object.entries(keys as Record<string, Spec<any>>)) {
      const extra = [s.env ? `env ${s.env}` : "", s.options && s.kind === "enum" ? `one of ${s.options.join(", ")}` : "", s.min !== undefined && s.max !== undefined ? `${s.min} to ${s.max}` : s.min !== undefined ? `at least ${s.min}` : s.max !== undefined ? `at most ${s.max}` : ""].filter(Boolean);
      out.push(`# ${s.doc}${extra.length ? ` (${extra.join("; ")})` : ""}`);
      out.push(`${k} = ${tomlValue(s.def)}`);
    }
    out.push("");
  }
  return out.join("\n").replace(/\n+$/, "\n");
}

