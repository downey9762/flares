import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigStore, cfg, defaults, every, exampleToml, expandPath, keyIs, parseConfig, useConfigText, warningFor, GLOBAL } from "../src/lib/config";
import { SPEC } from "../src/lib/configspec";
import { Screen, stripAnsi } from "../src/lib/term";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "flares-config-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  useConfigText(undefined);
});
const file = () => join(dir, "flares.toml");
const store = () => new ConfigStore(file, () => ({}));

// ---- the loader: defaults, an override, an unknown key, a bad value, a reload ----

test("no file at all: every setting has its default and there is nothing to warn about", () => {
  const l = store().get();
  expect(l.exists).toBe(false);
  expect(l.values).toEqual(defaults());
  expect(l.warnings).toEqual({});
  expect(l.values.status.detail_lines).toBe(6);
  expect(l.values.status.done_days).toBe(2);
  expect(l.values.status.report_vault).toBe("Notes");
  expect(l.values.flares.click_gap_ms).toBe(400);
});

test("an empty file is the same as no file", () => {
  writeFileSync(file(), "");
  const l = store().get();
  expect(l.values).toEqual(defaults());
  expect(l.warnings).toEqual({});
});

test("a value in the file overrides its default, and the rest keep theirs", () => {
  writeFileSync(file(), '[status]\ndone_days = 5\ndetail_lines = 9\ntiers = ["A", "B"]\ndefault_tier = "B"\ntier_colors = ["error", "muted"]\n[stats]\nsince = "2026-01-01"\n');
  const l = store().get();
  expect(l.values.status.done_days).toBe(5);
  expect(l.values.status.detail_lines).toBe(9);
  expect(l.values.status.tiers).toEqual(["A", "B"]);
  expect(l.values.stats.since).toBe("2026-01-01");
  expect(l.values.status.max_done).toBe(8);
  expect(l.warnings).toEqual({});
});

test("an unknown key or table is ignored with a one-line warning in the affected pane, and the rest still loads", () => {
  writeFileSync(file(), "[status]\nbogus = 1\ndone_days = 4\n[nowhere]\nx = 1\n");
  const l = store().get();
  expect(l.values.status.done_days).toBe(4);
  expect(l.warnings.status).toEqual(["flares.toml: status.bogus is not a setting; ignored"]);
  expect(l.warnings[GLOBAL]).toEqual(["flares.toml: [nowhere] is not a table of settings; ignored"]);
  expect(warningFor("status", l)).toBe("⚠ flares.toml: [nowhere] is not a table of settings; ignored (+1 more: bin/config check)");
  expect(warningFor("stats", l)).toBe("⚠ flares.toml: [nowhere] is not a table of settings; ignored");
  expect(warningFor("stats", { ...l, warnings: {} })).toBeUndefined();
});

test("a bad value falls back to that key's default with a warning, never a crash", () => {
  writeFileSync(file(), '[status]\ndone_days = "many"\nmax_done = -3\ndetail_lines = 2.5\nstate_style = "emoji"\ncolumns = "work"\n[theme]\naccent = "purple"\n[stats]\ndefault_days = 7000\n');
  const l = store().get();
  expect(l.values.status.done_days).toBe(2);
  expect(l.values.status.max_done).toBe(8);
  expect(l.values.status.detail_lines).toBe(6);
  expect(l.values.status.state_style).toBe("icon");
  expect(l.values.status.columns).toEqual(SPEC.status.columns.def);
  expect(l.values.theme.accent).toBe("#a277ff");
  expect(l.values.stats.default_days).toBe(30);
  expect(l.warnings.status).toHaveLength(5);
  expect(l.warnings.status![0]).toBe('flares.toml: status.done_days: expected a number, got "many"; using 2');
  expect(l.warnings.status![1]).toContain("below the least, 0");
  expect(l.warnings.theme).toEqual(['flares.toml: theme.accent: expected a colour like #a277ff, got "purple"; using "#a277ff"']);
  expect(l.warnings.stats![0]).toContain("above the most, 366");
});

test("a file that is not TOML warns everywhere and the defaults are used", () => {
  writeFileSync(file(), "[status\ndone_days = ");
  const l = store().get();
  expect(l.values).toEqual(defaults());
  expect(l.warnings[GLOBAL]![0]).toStartWith("flares.toml is not valid TOML");
  expect(warningFor("stats", l)).toContain("using the defaults");
});

test("values that refer to each other are checked: the default tier, the tier colours, the column list", () => {
  writeFileSync(file(), '[status]\ntiers = ["A", "B"]\ndefault_tier = "Z"\ntier_colors = ["error"]\ncolumns = ["q", "state"]\n');
  const l = store().get();
  expect(l.values.status.default_tier).toBe("A");
  expect(l.values.status.tier_colors).toEqual(["error", "error"]);
  expect(l.values.status.columns).toEqual(SPEC.status.columns.def);
  expect(l.warnings.status).toHaveLength(3);
});

test("the file is read again when it changes, and only then", () => {
  const s = new ConfigStore(file, () => ({}));
  useConfigText(undefined);
  writeFileSync(file(), "[status]\ndone_days = 3\n");
  const first = s.get(true);
  expect(first.values.status.done_days).toBe(3);
  expect(s.get(true)).toBe(first); // unchanged: the same object, not parsed again
  writeFileSync(file(), "[status]\ndone_days = 9\n");
  const t = new Date(Date.now() + 5000);
  utimesSync(file(), t, t);
  const second = s.get(true);
  expect(second.values.status.done_days).toBe(9);
  expect(second).not.toBe(first);
  rmSync(file());
  expect(s.get(true).values.status.done_days).toBe(2); // the file went away: the defaults
  expect(s.get(true).exists).toBe(false);
});

test("the check for a change is throttled by flares.reload_check_ms, and 0 checks every time", () => {
  writeFileSync(file(), "[flares]\nreload_check_ms = 60000\n[status]\ndone_days = 3\n");
  const s = new ConfigStore(file, () => ({}));
  expect(s.get().values.status.done_days).toBe(3);
  writeFileSync(file(), "[flares]\nreload_check_ms = 60000\n[status]\ndone_days = 4\n");
  const t = new Date(Date.now() + 5000);
  utimesSync(file(), t, t);
  expect(s.get().values.status.done_days).toBe(3); // not looked at yet
  expect(s.get(true).values.status.done_days).toBe(4);
  writeFileSync(file(), "[flares]\nreload_check_ms = 0\n[status]\ndone_days = 5\n");
  utimesSync(file(), new Date(Date.now() + 9000), new Date(Date.now() + 9000));
  expect(s.get(true).values.status.done_days).toBe(5);
  writeFileSync(file(), "[flares]\nreload_check_ms = 0\n[status]\ndone_days = 6\n");
  utimesSync(file(), new Date(Date.now() + 12000), new Date(Date.now() + 12000));
  expect(s.get().values.status.done_days).toBe(6);
});

test("an environment variable that predates the file still wins, and a bad one is ignored with a warning", () => {
  expect(parseConfig("[status]\ndone_days = 5\n", { FLARES_STATUS_DONE_DAYS: "9" }).values.status.done_days).toBe(9);
  const bad = parseConfig("[status]\ndone_days = 5\n", { FLARES_STATUS_DONE_DAYS: "lots" });
  expect(bad.values.status.done_days).toBe(5);
  expect(bad.warnings.status![0]).toContain("FLARES_STATUS_DONE_DAYS=lots");
  expect(parseConfig(undefined, { FLARES_REFRESH_MS: "2000" }).values.flares.refresh_ms).toBe(2000);
  expect(parseConfig(undefined, { FLARES_REPORT_VAULT: "OTHER" }).values.status.report_vault).toBe("OTHER");
});

test("paths expand {home} and ~", () => {
  expect(expandPath("{home}/data/x.json", "/h")).toBe("/h/data/x.json");
  expect(expandPath("~/a", "/h")).toBe(`${process.env.HOME}/a`);
  expect(expandPath("/abs/path", "/h")).toBe("/abs/path");
});

test("keyIs matches any of a setting's keys", () => {
  expect(keyIs("j", cfg().keys.move_down)).toBe(true);
  expect(keyIs("down", cfg().keys.move_down)).toBe(true);
  expect(keyIs("x", cfg().keys.move_down)).toBe(false);
  useConfigText('[keys]\nmove_down = ["n"]\n');
  expect(keyIs("n", cfg().keys.move_down)).toBe(true);
  expect(keyIs("j", cfg().keys.move_down)).toBe(false);
});

test("space opens the full note as d does: full_note is [d, space], a space key is written `space`", () => {
  expect(cfg().keys.full_note).toEqual(["d", "space"]);
  expect(keyIs(" ", cfg().keys.full_note)).toBe(true); // the terminal reports a space as " "
  expect(keyIs("d", cfg().keys.full_note)).toBe(true);
  expect(keyIs("x", cfg().keys.full_note)).toBe(false);
  useConfigText('[keys]\nfull_note = ["f"]\n');
  expect(keyIs(" ", cfg().keys.full_note)).toBe(false);
  expect(keyIs("f", cfg().keys.full_note)).toBe(true);
});

test("every() reads its interval again each time, so a changed value applies from the next run", async () => {
  let ms = 5;
  let n = 0;
  const stop = every(() => ms, () => n++);
  await Bun.sleep(40);
  const fast = n;
  expect(fast).toBeGreaterThan(2);
  ms = 1000;
  await Bun.sleep(30);
  const after = n;
  await Bun.sleep(60);
  expect(n).toBeLessThanOrEqual(after + 1);
  stop();
});

// ---- a pane shows the warning for its table ----

test("a pane's Screen replaces its last line with the warning for its table, and the colours follow [theme]", () => {
  useConfigText("[status]\nbogus = 1\n[theme]\naccent = \"#112233\"\n");
  const out: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  (process.stdout as any).write = (s: string) => (out.push(String(s)), true);
  try {
    const screen = new Screen();
    screen.rows = 3;
    screen.cols = 80;
    screen.section = "status";
    screen.draw(["a", "b", "c"]);
    const other = new Screen();
    other.rows = 3;
    other.cols = 80;
    other.section = "agents";
    other.draw(["a", "b", "c"]);
  } finally {
    process.stdout.write = write;
  }
  expect(stripAnsi(out[0])).toContain("⚠ flares.toml: status.bogus is not a setting; ignored");
  expect(stripAnsi(out[1])).not.toContain("⚠"); // another pane is not affected
});

// ---- the schema, the example file and the rule ----

test("flares.example.toml is generated from the schema and lists every parameter with its default and meaning", () => {
  const onDisk = readFileSync(join(import.meta.dir, "..", "flares.example.toml"), "utf8");
  expect(onDisk).toBe(exampleToml()); // regenerate with: bin/config example > flares.example.toml
  for (const [t, keys] of Object.entries(SPEC)) {
    expect(onDisk).toContain(`[${t}]`);
    for (const [k, s] of Object.entries(keys as Record<string, { doc: string }>)) {
      expect(onDisk).toContain(`\n${k} = `);
      expect(onDisk).toContain(s.doc);
    }
  }
  // it is valid: loading it changes nothing, and warns of nothing
  const l = parseConfig(onDisk, {});
  expect(l.values).toEqual(defaults());
  expect(l.warnings).toEqual({});
  // every column the panes can show is named in it
  for (const c of ["q", "tier", "mark", "state", "work", "project", "date"]) expect(onDisk).toContain(c);
});

test("every parameter is read by something: no dead setting (the rule: a new behaviour adds its parameter)", () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|lua)$/.test(p) && !p.endsWith("configspec.ts") && !p.endsWith("lib/config.ts")) files.push(p);
    }
  };
  const root = join(import.meta.dir, "..");
  walk(join(root, "src"));
  const text = files.map((f) => readFileSync(f, "utf8")).join("\n");
  const dead: string[] = [];
  for (const [t, keys] of Object.entries(SPEC)) {
    for (const k of Object.keys(keys)) {
      if (t === "flares" && k === "reload_check_ms") continue; // read by the loader itself (tested above)
      const re = new RegExp(`(\\.|"|\\b)${k}\\b`);
      if (!re.test(text) && !(t === "paths" && new RegExp(`"${k}"`).test(text))) dead.push(`${t}.${k}`);
    }
  }
  expect(dead).toEqual([]);
});
