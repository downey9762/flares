// How the Flares pane lays a row out and draws it, in the task list's look:
// Q-number, state, what it is, what it needs, project tag, date. Pure; the pane
// (src/flares.ts) places the lines and the tests check them.

import { cfg } from "./config";
import { cfg } from "./config";
import { qText, shortDate, stateOrder, type Ask, type StatusRow, type StatusState, type Tone } from "./status";
import { wrap } from "./taskdetail";
import { clampOffset, hint } from "./sections";
import { link, pad, padLeft, paint, truncate, width } from "./term";
import { PALETTE as palette, roleColor } from "./theme";
import { idText, parseWhen, type Result, type Tier } from "./waitstate";
import { inputLines } from "./waitview";
import type { WaitKind } from "./waiting";

export const MARK = "▤";

export const STATE_LABEL: Record<StatusState, string> = { waiting: "waiting", progress: "working", planned: "planned", done: "done" };
// The one-cell icon each state has (status.state_style icon), and the colours (read when drawn,
// so a changed [theme] shows without a restart).
export const STATE_ICON: Record<StatusState, string> = { waiting: "●", progress: "◐", planned: "○", done: "✓" };
export const STATE_COLOR = {
  get waiting() { return palette.warning; }, get progress() { return palette.active; }, get planned() { return palette.info; }, get done() { return palette.success; },
} as Record<StatusState, string>;

// The colours each kind of ask has, plus the quieter ones for what is not the
// captain's to do.
export const TONE_COLOR = {
  get decision() { return palette.warning; }, get blocked() { return palette.error; }, get hold() { return palette.info; }, get approve() { return palette.success; },
  get alert() { return palette.error; }, get warn() { return palette.warning; }, get muted() { return palette.muted; }, get none() { return palette.muted; },
} as Record<Tone, string>;

// A tier's colour: the palette role status.tier_colors gives it.
export const tierColor = (t: Tier): string => roleColor(cfg().status.tier_colors[Math.max(0, cfg().status.tiers.indexOf(t))] ?? "muted");

// What each kind of ask is called, and how it is marked.
export const ASK = {
  decision: { icon: "?", label: "decide", get color() { return palette.warning; } },
  blocked: { icon: "▲", label: "blocked", get color() { return palette.error; } },
  hold: { icon: "◆", label: "held", get color() { return palette.info; } },
  approve: { icon: "✓", label: "merge", get color() { return palette.success; } },
} as Record<WaitKind, { icon: string; label: string; color: string }>;

// The columns of the table (status.columns lists the ones shown, in order).
// What a row needs from the captain is not a column: the detail shows it.
export type Col = "q" | "tier" | "mark" | "state" | "work" | "project" | "date";
export interface Widths {
  order: Col[]; // the columns shown, left to right
  w: Record<Col, number>;
}

// The longest value of each column on show, for layout().
export interface Widest {
  q: number;
  tag: number;
  date: number;
}

// Column widths for a row `inner` cells wide. Q, project and date take what
// their longest value needs (capped by status.max_*_width); the work column
// takes all the rest. While the work column has less than status.work_min_share
// of the row (and status.min_what_width cells), columns are dropped in
// status.drop_order: the date first, then the project tag.
export function layout(inner: number, widest: Widest): Widths {
  const c = cfg().status;
  const state = c.state_style === "icon" ? 1 : Math.max(...Object.values(STATE_LABEL).map((l) => l.length));
  const w: Record<Col, number> = {
    q: Math.max(2, Math.min(widest.q, c.max_q_width)),
    tier: Math.max(1, ...c.tiers.map((t) => width(t))),
    mark: 1,
    state,
    work: 0,
    project: Math.min(widest.tag, c.max_tag_width),
    date: Math.min(widest.date, c.max_date_width),
  };
  let order = (c.columns as Col[]).filter((k) => w[k] > 0 || k === "work");
  const work = () => inner - order.filter((k) => k !== "work").reduce((n, k) => n + w[k] + 1, 0);
  const want = Math.max(c.min_what_width, Math.ceil(c.work_min_share * inner));
  for (const k of c.drop_order as Col[]) {
    if (work() >= want) break;
    order = order.filter((x) => x !== k);
  }
  w.work = Math.max(4, work());
  return { order, w };
}

export const dateText = (r: StatusRow): string =>
  r.date ? (r.dateKind === "deferred" ? `⏸ ${shortDate(r.date)}` : shortDate(r.date)) : "";

export const tagText = (r: StatusRow): string => r.project;

// The widest Q-number, tag and date among `rows`, for layout().
export function widest(rows: StatusRow[]): Widest {
  const max = (f: (r: StatusRow) => string) => rows.reduce((m, r) => Math.max(m, width(f(r))), 0);
  return { q: max(qText), tag: max(tagText), date: max(dateText) };
}

const TITLE: Record<Col, string> = { q: "Q", tier: "P", mark: "", state: "", work: "work", project: "project", date: "date" };

// The column titles, over the rows.
export function headerLine(w: Widths): string {
  return w.order.map((k) => {
    const t = paint(palette.muted, k === "state" && cfg().status.state_style === "word" ? "state" : TITLE[k]);
    return k === "date" ? padLeft(t, w.w[k]) : pad(t, w.w[k]);
  }).join(" ");
}

// One row. `on` is the selected row, drawn the way the task list does: its
// words in the accent colour, bold.
export function rowLine(r: StatusRow, w: Widths, on = false): string {
  const dim = r.state === "done";
  const cell: Record<Col, () => string> = {
    q: () => pad(paint(palette.series[0], qText(r), true), w.w.q),
    tier: () => pad(r.state === "waiting" && r.tier ? paint(tierColor(r.tier), r.tier, cfg().status.tiers.indexOf(r.tier) === 0) : "", w.w.tier),
    mark: () => pad(r.report ? paint(palette.info, MARK) : "", w.w.mark),
    state: () => (cfg().status.state_style === "icon" ? paint(STATE_COLOR[r.state], STATE_ICON[r.state]) : pad(paint(STATE_COLOR[r.state], STATE_LABEL[r.state]), w.w.state)),
    work: () => pad(paint(on ? palette.accent : dim ? palette.muted : palette.text, r.title, on), w.w.work),
    project: () => pad(paint(r.group?.color ?? palette.muted, truncate(r.project, w.w.project)), w.w.project),
    date: () => padLeft(paint(r.dateKind === "deferred" ? palette.info : palette.muted, dateText(r)), w.w.date),
  };
  return w.order.map((k) => cell[k]()).join(" ");
}

// "1 waiting on you · 2 working · 5 planned · 3 done", the counts that are not nought.
export function summaryParts(rows: StatusRow[]): { state: StatusState; n: number; text: string }[] {
  return stateOrder().flatMap((s) => {
    const n = rows.filter((r) => r.state === s).length;
    return n ? [{ state: s, n, text: `${n} ${s === "waiting" ? "waiting on you" : STATE_LABEL[s]}` }] : [];
  });
}

// Which cell of a row a click at screen column `x` (1-based) is on: the
// row's content starts at column 3, after the box's border and a space. The
// report marker is one cell wide, so the gaps either side of it count.
export type Cell = "q" | "tier" | "mark" | "title" | "row";
export function cellAt(w: Widths, x: number): Cell {
  const o = x - 3;
  let at = 0;
  for (const k of w.order) {
    const end = at + w.w[k];
    const hit = k === "mark" ? o >= at - 1 && o <= end : o >= at && o < end;
    if (hit) return k === "q" || k === "tier" || k === "mark" ? k : k === "work" ? "title" : "row";
    at = end + 1;
  }
  return "row";
}

export const clock = (ms: number) => new Date(ms).toLocaleTimeString(cfg().flares.time_locale, { hour12: false, hour: "2-digit", minute: "2-digit" });

// A report note's name in the vault: its file name without the folder and `.md`.
export const noteName = (path: string): string => path.replace(/^.*\//, "").replace(/\.md$/i, "");

// The line that opens a row's report: the note's name, underlined in the link
// colour, after the marker. The pane makes the whole line clickable.
export const linkLine = (path: string, inner: number): string => truncate(paint(palette.info, MARK + " ") + link(palette.info, noteName(path)), inner);

// What an answer, release or deferral did, in full: a line saying what and
// when, then its own words wrapped (a failure's are never cut to a line).
export function resultLines(r: Result, inner: number, max: number): string[] {
  const head = truncate(
    paint(r.ok ? palette.success : palette.error, r.ok ? "✓ " : "✗ ") + paint(palette.series[0], idText(r.id), true) + " " +
      paint(r.ok ? palette.text : palette.error, r.ok ? r.what : `${r.what} failed`) + paint(palette.muted, ` ${clock(r.at)}`),
    inner,
  );
  return [head, ...(r.detail ? wrap(r.detail, inner, Math.max(1, max - 1)).map((l) => paint(r.ok ? palette.muted : palette.error, l)) : [])].slice(0, Math.max(1, max));
}

// A box's content: its title, its lines, and which line (if any) is the link
// to the row's report, so the pane can make that line clickable.
export interface Block {
  title: string;
  lines: string[];
  link?: number;
}

const askHead = (a: Ask, no?: { n: number; of: number }) =>
  paint(palette.series[0], a.q ? idText(a.q) : "Q?", true) + (no && no.of > 1 ? paint(palette.muted, ` ${no.n}/${no.of}`) : "") + "  " +
  paint(tierColor(a.tier), a.tier, true) + "  " + paint(ASK[a.w.kind].color, `${ASK[a.w.kind].icon} ${ASK[a.w.kind].label}`);

// Said under an ask in the detail: where its answer goes.
export function askHint(a: Ask): string {
  const w = a.w;
  return w.kind === "approve" ? "approve this merge with Firstmate in chat, by its Q number"
    : w.kind === "hold" ? "answer closes the call · tab in the box releases the held work"
    : `answer goes to ${w.task} and closes key ${w.key ?? "default"}`;
}

// A row's head line: Q, state, task, project, kind, since.
const rowHead = (r: StatusRow, inner: number): string =>
  truncate(
    paint(palette.series[0], qText(r) || "–", true) + "  " + paint(STATE_COLOR[r.state], STATE_LABEL[r.state], true) + "  " +
      paint(palette.text, r.id, true) + "  " + paint(r.group?.color ?? palette.muted, r.project) +
      (r.kind ? paint(palette.muted, `  ${r.kind}`) : "") + (r.since ? paint(palette.muted, `  since ${shortDate(r.since)}`) : ""),
    inner,
  );

// The selected row in full, as styled lines for a box `inner` cells wide: the
// head, the link to its report, then `lines` lines of text (status.detail_lines):
// the title, what it needs from the captain, where its answer goes and the
// first note, each wrapped in full and cut with an ellipsis only when the
// lines run out (each later part keeps at least a line); the last result goes
// first, in full, and makes the box taller rather than pushing the text out.
export function detailBlock(r: StatusRow, inner: number, lines: number, last?: Result, ask?: Ask, no?: { n: number; of: number }): Block {
  const top = [rowHead(r, inner)];
  if (r.report) top.push(linkLine(r.report, inner));
  const res = last ? resultLines(last, inner, Math.max(1, lines - 1)) : [];
  const parts: { text: string; color: () => string }[] = [
    { text: r.title, color: () => palette.text },
    ...(r.needs ? [{ text: r.needs, color: () => TONE_COLOR[r.tone] }] : []),
    ...(ask ? [{ text: askHint(ask), color: () => palette.muted }] : []),
    ...(r.notes.length ? [{ text: r.notes[0], color: () => palette.muted }] : []),
  ];
  let room = Math.max(2, lines - res.length);
  const body: string[] = [];
  parts.forEach((p, i) => {
    const later = parts.length - 1 - i;
    const n = Math.max(1, Math.min(wrap(p.text, inner).length, room - later));
    const got = wrap(p.text, inner, n);
    body.push(...got.map((l) => paint(p.color(), l)));
    room -= got.length;
  });
  return { title: "Detail", lines: [...top, ...body, ...res], link: r.report ? 1 : undefined };
}

// The whole note of a row, for a pane-sized view: the head and the link to the
// report stay at the top, and under them the title, what it needs from the
// captain and the backlog item's note, wrapped to the width and never cut,
// scrolled from `offset` lines (clamped). `height` is the lines the box has.
export interface NoteView extends Block {
  offset: number; // as clamped
  room: number; // lines of text on view
  total: number; // lines of text in all
}
export function noteView(r: StatusRow, inner: number, height: number, offset: number): NoteView {
  const top = [rowHead(r, inner)];
  if (r.report) top.push(linkLine(r.report, inner));
  const text: string[] = [
    ...wrap(r.title, inner).map((l) => paint(palette.text, l)),
    ...(r.needs ? ["", ...wrap(r.needs, inner).map((l) => paint(TONE_COLOR[r.tone], l))] : []),
    ...r.notes.flatMap((n) => ["", ...wrap(n, inner).map((l) => paint(palette.muted, l))]),
  ];
  const room = Math.max(1, height - top.length);
  const off = clampOffset(text.length, room, offset);
  const pos = hint(text.length, room, off);
  return {
    title: `Note · ${r.id}${pos ? ` · ${pos}` : ""}`, lines: [...top, ...text.slice(off, off + room)],
    link: r.report ? 1 : undefined, offset: off, room, total: text.length,
  };
}

// The answer box: only as tall as it needs. The head, the link to the report
// (kept in reach while answering), what is asked, the last failure in full,
// the typed text (up to `inputMax` lines, the end of it), and the keys.
export function answerBlock(
  r: StatusRow, a: Ask,
  o: { inner: number; draft: string; inputMax: number; close: "answer" | "release"; busy?: string; last?: Result; no?: { n: number; of: number } },
): Block {
  const { inner } = o;
  const head = truncate(askHead(a, o.no) + "  " + paint(palette.text, r.id, true) + (a.deferred ? "  " + paint(palette.info, `⏸ until ${shortDate(a.deferred)}`) : ""), inner);
  const lines = [head];
  if (r.report) lines.push(linkLine(r.report, inner));
  lines.push(...wrap(a.w.text, inner, 2).map((l) => paint(palette.muted, l)));
  if (o.last && !o.last.ok) lines.push(...resultLines(o.last, inner, 6));
  lines.push(...inputLines(o.draft, inner, o.inputMax).map((l) => paint(palette.text, l)));
  const hold = a.w.kind === "hold";
  const several = o.no && o.no.of > 1 ? "  [⇧tab] next ask" : "";
  // The keys wrap rather than being cut in a narrow pane.
  if (o.busy) lines.push(truncate(paint(palette.warning, `⠿ ${o.busy}`), inner));
  else
    lines.push(
      ...wrap(
        hold
          ? `[⏎] send, ${o.close === "release" ? "closes and releases" : "closes the call"}  [tab] ${o.close === "release" ? "just close" : "release the held work"}  [esc] later${several}`
          : `[⏎] send and close  [esc] leave the draft${several}`,
        inner,
      ).map((l) => paint(palette.muted, l)),
    );
  return { title: `Answer ${a.q ? idText(a.q) : "Q?"}`, lines, link: r.report ? 1 : undefined };
}

// The deferral box: a date, then the keys; the last failure in full, as in the answer box.
export function deferBlock(a: Ask, when: string, inner: number, now = Date.now(), last?: Result): Block {
  const d = parseWhen(when, now);
  return {
    title: `Defer ${a.q ? idText(a.q) : "Q?"}`,
    lines: [
      truncate(askHead(a), inner),
      ...(last && !last.ok ? resultLines(last, inner, 6) : []),
      ...wrap("back on (YYYY-MM-DD, MM-DD, +3, tomorrow, mon…):", inner).map((l) => paint(palette.muted, l)),
      ...inputLines(when, inner, 1),
      truncate(d ? paint(palette.info, `→ ${new Date(d + "T12:00").toLocaleDateString(cfg().flares.locale, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}`) : paint(palette.muted, "not a date yet"), inner),
      ...wrap("[⏎] defer through hold --until  [esc] cancel", inner).map((l) => paint(palette.muted, l)),
    ],
  };
}

// The footer's key hints for what is selected, the most useful first so a
// narrow pane cuts the least useful.
export function keyHints(mode: "view" | "answer" | "defer" | "note", row?: StatusRow): string {
  const K = cfg().keys;
  const k = (keys: string[]) => keys[0];
  const t = cfg().status.tiers.length;
  if (mode === "note") return `[j/k] scroll  [pgup/pgdn] page  [${k(K.full_note)}/esc] back${row?.report ? `  [${k(K.status_open_report)}/click ${MARK}] report` : ""}`;
  if (mode === "answer") return "typing an answer: [⏎] send  [esc] leave  [^U] clear";
  if (mode === "defer") return "typing a date: [⏎] defer  [esc] cancel";
  const waits = !!row?.asks.length;
  return [
    waits ? "[⏎/click] answer" : "",
    `[${K.full_note.join("/")}/click title] full note`,
    row?.report ? (waits ? `[${k(K.status_open_report)}/click ${MARK}] report` : `[⏎/${k(K.status_open_report)}/click ${MARK}] report`) : "",
    waits ? `[${k(K.status_tiers)}-${K.status_tiers[t - 1] ?? k(K.status_tiers)}] tier  [${k(K.status_defer)}] defer` : "",
    `[${k(K.move_down)}/${k(K.move_up)}] move  [${k(K.status_filter)}] open only  [${k(K.project_next)}] project  [${k(K.refresh)}] refresh  [${k(K.quit)}] quit`,
  ].filter(Boolean).join("  ");
}

// What the pane's view becomes when the terminal reports it lost focus: the
// full note, the answer box and the deferral box close, as Escape closes them
// (an unsent answer stays as a draft; nothing is sent). A send in progress is
// left to finish.
export type PaneMode = "view" | "answer" | "defer" | "note";
export function modeOnFocusLost(mode: PaneMode, busy: boolean): PaneMode {
  return busy ? mode : "view";
}
