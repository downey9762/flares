// Every tunable of the flares, in one place: its table (a pane, or `flares`
// for what the panes share), its name, its default, and a one-line meaning.
// This is the schema src/lib/config.ts loads flares.toml against, and what
// `bin/config example` prints as flares.example.toml (a test keeps that file
// in step). A value is read as `cfg().<table>.<key>`.
//
// THE RULE: a new behaviour that has a number, a name, a path, a colour or a
// key in it adds its parameter HERE (and so to flares.example.toml, which is
// generated from this), reads it through cfg(), and adds a test that a changed
// value takes effect. tests/config.test.ts fails on a parameter nothing reads.

export type Kind = "int" | "number" | "bool" | "string" | "path" | "enum" | "color" | "list";

export interface Spec<T> {
  kind: Kind;
  def: T;
  doc: string;
  env?: string; // an environment variable that overrides the file (kept from before the file existed)
  min?: number;
  max?: number;
  options?: readonly string[]; // enum: the allowed values; list: the allowed items (when it has a closed set)
  items?: "string" | "color"; // list: what each item is
}

type Opts = { env?: string; min?: number; max?: number };
const int = (def: number, doc: string, o: Opts = {}): Spec<number> => ({ kind: "int", def, doc, ...o });
const num = (def: number, doc: string, o: Opts = {}): Spec<number> => ({ kind: "number", def, doc, ...o });
const bool = (def: boolean, doc: string): Spec<boolean> => ({ kind: "bool", def, doc });
const str = (def: string, doc: string, o: { env?: string } = {}): Spec<string> => ({ kind: "string", def, doc, ...o });
// A file path; `{home}` is the Firstmate home, `~` the user's home.
const path = (def: string, doc: string, o: { env?: string } = {}): Spec<string> => ({ kind: "path", def, doc, ...o });
const oneOf = <T extends string>(def: T, options: readonly T[], doc: string, o: { env?: string } = {}): Spec<T> => ({ kind: "enum", def, doc, options, ...o });
const color = (def: string, doc: string): Spec<string> => ({ kind: "color", def, doc });
const list = (def: string[], doc: string, o: { options?: readonly string[]; items?: "string" | "color"; min?: number } = {}): Spec<string[]> => ({ kind: "list", def, doc, ...o });

// The palette's role names, for settings that pick a colour by role.
export const ROLES = ["accent", "text", "muted", "border", "grid", "active", "success", "warning", "error", "info"] as const;
export type Role = (typeof ROLES)[number];

// The parts of a Fleet row, and what the first mate's and a second mate's rows show by default.
const ROW_PARTS = ["state_icon", "branch", "agent_icon", "name", "model", "state_word"];
const MATE_ROW = ["state_icon", "branch", "agent_icon", "name", "model", "state_word", "state_icon"];

export const SPEC = {
  // ---- what the panes share ----
  flares: {
    refresh_ms: int(5000, "How often Stats, Second mates and Agents look again at Firstmate, Rex and the usage logs (ms).", { env: "FLARES_REFRESH_MS", min: 500 }),
    tokens_refresh_ms: int(30000, "How often the Claude usage logs are re-read for the token figures (ms).", { env: "FLARES_TOKENS_REFRESH_MS", min: 1000 }),
    click_gap_ms: int(400, "Clicks closer together than this count as one (ms).", { min: 0 }),
    reload_check_ms: int(1000, "How often a running pane checks whether flares.toml changed (ms); 0 checks on every draw.", { min: 0 }),
    locale: str("en-US", "The locale dates are written in (a BCP 47 tag, e.g. en-US, en-GB)."),
    time_locale: str("en-GB", "The locale clock times are written in (en-GB is 24-hour)."),
  },

  // ---- keys that are constants (a list gives several keys for one action) ----
  keys: {
    quit: list(["q"], "Quit a pane (ctrl+c always quits as well)."),
    refresh: list(["r"], "Refresh a pane now."),
    project_next: list(["p"], "Next project (All, then each), in every pane."),
    project_prev: list(["P"], "Previous project."),
    move_down: list(["j", "down"], "Move the selection down."),
    move_up: list(["k", "up"], "Move the selection up."),
    status_open_report: list(["o"], "Flares pane: open the selected row's report note in Obsidian."),
    full_note: list(["d", "space"], "Flares pane: open the full note of the selected row (in the note, the first key closes it; space pages down there). A key is a character, or one of: space, enter, escape, tab, up, down, left, right, pageup, pagedown, home, end."),
    status_filter: list(["f"], "Flares pane: show only what is open for you (waiting on you), or everything again."),
    status_defer: list(["s"], "Flares pane: defer the selected ask to a date."),
    status_tiers: list(["1", "2", "3"], "Flares pane: keys that set the priority tier, in the order of status.tiers."),
  },

  // ---- colours ----
  theme: {
    accent: color("#a277ff", "Panel titles and the selected row (Aura purple)."),
    text: color("#edecee", "Ordinary text."),
    muted: color("#6d6d6d", "Quiet text."),
    border: color("#616161", "Panel borders and the selected row's background."),
    grid: color("#2d2d2d", "Chart grid lines."),
    active: color("#9dff65", "Working sessions (green)."),
    success: color("#61ffca", "Good news (cyan)."),
    warning: color("#ffca85", "Warnings (orange)."),
    error: color("#ff6767", "Errors (red)."),
    info: color("#82e2ff", "Counts, model names and links (blue)."),
    series: list(["#a277ff", "#f694ff", "#61ffca", "#ffca85", "#9dff65", "#82e2ff", "#ff6767", "#edecee"], "Chart and project colours, in order.", { items: "color", min: 2 }),
    gradient: list(["#a277ff", "#82e2ff", "#f694ff", "#61ffca"], "The strips above and below the panels.", { items: "color", min: 2 }),
  },

  // ---- where things are (a change needs a pane restart) ----
  paths: {
    project_map: path("{home}/config/project-map", "The project map.", { env: "FLARES_PROJECT_MAP" }),
    project_selection: path("{home}/data/flares/project", "Where the selected project is kept.", { env: "FLARES_PROJECT_SELECTION" }),
    waiting_state: path("{home}/data/flares/waiting.json", "The Flares pane's Q-numbers, tiers and deferrals.", { env: "FLARES_WAITING_STATE" }),
    report_links: path("{home}/data/flares/report-links.json", "Firstmate's map of task id to report note (read only).", { env: "FLARES_REPORT_LINKS" }),
    treehouse: path("~/.treehouse", "Where task worktrees live: sessions there are workers."),
  },

  // ---- Stats (the Usage widget) ----
  stats: {
    since: str("", "First day of the chart, YYYY-MM-DD; empty is the last 30 days.", { env: "FLARES_STATS_SINCE" }),
    default_days: int(30, "Days the chart covers when `since` is empty.", { min: 2, max: 366 }),
  },





  // ---- Status ----
  status: {
    refresh_ms: int(15000, "How often the pane looks again at Firstmate's records and the workers (ms).", { env: "FLARES_STATUS_REFRESH_MS", min: 1000 }),
    done_days: int(2, "Days a finished item stays in the list, today counted.", { env: "FLARES_STATUS_DONE_DAYS", min: 1, max: 60 }),
    max_done: int(8, "Most finished items listed.", { min: 0, max: 200 }),
    detail_lines: int(6, "Lines of detail text under the table for the selected row (wrapped, not cut); the pane shrinks it, never below 2, when too short.", { min: 2, max: 20 }),
    min_table_rows: int(12, "Table rows kept before the detail shrinks to make room.", { min: 3 }),
    start_filter: oneOf("all", ["all", "open"], "What the pane shows first (key f switches): everything, or only what is open for you."),
    tiers: list(["P1", "P2", "P3"], "Priority tier names, most important first."),
    default_tier: str("P2", "The tier an ask has until it is set; one of status.tiers."),
    tier_colors: list(["error", "warning", "muted"], "Palette role of each tier, in the order of status.tiers.", { options: ROLES }),
    state_order: list(["waiting", "progress", "planned", "done"], "How the table sorts by state, first to last.", { options: ["waiting", "progress", "planned", "done"] }),
    report_vault: str("Notes", "The Obsidian vault report links open in.", { env: "FLARES_REPORT_VAULT" }),
    flash_ms: int(4000, "How long the footer says what a click did (ms).", { min: 500 }),
    crew_state_timeout_ms: int(20000, "Longest a bin/fm-crew-state.sh read may take (ms).", { min: 1000 }),
    crew_state_parallel: int(4, "Worker states read at once.", { min: 1, max: 16 }),
    answer_timeout_ms: int(90000, "Longest an answer or deferral script may take (ms).", { min: 1000 }),
    max_answer_bytes: int(8192, "Longest answer sent, in bytes.", { min: 100 }),
    input_max_lines: int(8, "Tallest the answer box's text area grows (rows).", { min: 1, max: 30 }),
    columns: list(["q", "tier", "mark", "state", "work", "project", "date"], "The table's columns, left to right, from: q (Q-number), tier (priority), mark (report marker), state, work (the title), project (tag), date. What a row needs from you is shown in the detail under the table, not in a column.", { options: ["q", "tier", "mark", "state", "work", "project", "date"] }),
    drop_order: list(["date", "project"], "Columns dropped, in this order, while the work column has less than work_min_share of the row.", { options: ["q", "tier", "mark", "state", "project", "date"] }),
    work_min_share: num(0.6, "The share of the row the work column is to get (0.6 is 60%); low-value columns are dropped until it does.", { min: 0.2, max: 0.95 }),
    state_style: oneOf("icon", ["icon", "word"], "The state column: a one-cell icon, or the word (waiting, working, planned, done)."),
    max_q_width: int(6, "Widest Q-number column (cells); it is as wide as the longest shown.", { min: 2 }),
    max_tag_width: int(4, "Widest project tag (cells); longer tags are cut with an ellipsis.", { min: 2 }),
    max_date_width: int(8, "Widest date column (cells).", { min: 3 }),
    min_what_width: int(14, "Narrowest work column before columns are dropped regardless of the share (cells).", { min: 6 }),
    gone_after: int(3, "Refreshes an ask must be missing before its Q-number is retired.", { min: 1 }),
    keep_results: int(30, "Answer results kept in the pane's state file.", { min: 1 }),
    keep_gone: int(200, "Retired Q-numbers kept in the pane's state file.", { min: 1 }),
  },








} as const;

export type SpecTable = typeof SPEC;
type ValueOf<S> = S extends Spec<infer T> ? T : never;
export type Config = { [S in keyof SpecTable]: { [K in keyof SpecTable[S]]: ValueOf<SpecTable[S][K]> } };
