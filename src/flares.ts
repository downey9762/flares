// Flares: where every piece of work stands, and where the captain answers what
// Firstmate asks, in one pane in the Work session, below the task list.
//
//   Table   one flat box, a row a piece of work: the Q-number and priority tier
//           (P1-P3) when it needs the captain, a ▤ when it has a report, its
//           state (waiting on you, working, planned, done recently), what it
//           is, what it needs from the captain, the project tag, and a date
//           (when a deferred item is back, when a finished one finished).
//           Sorted by state; what waits on you by tier, kind of ask, then
//           Q-number; the rest by project. No boxes by project.
//   Detail  below the table: the selected row in full. When the row needs the
//           captain, enter or a click anywhere on the row but the ▤ turns it
//           into the answer box (d: the deferral date), as tall as it needs.
//   Note    d, or a click on a row's title, takes the whole pane to show the
//           selected row's whole note (the backlog item's body, from
//           data/backlog.md, never cut), scrolled; the report link stays on top.
//   Report  a row whose task has a report note in the Obsidian vault
//           (Firstmate's map, data/flares/report-links.json, read only) shows
//           the note's name, underlined, in the detail and in the answer box:
//           a click on that line, or on the ▤ of the row, or `o`, opens it with
//           macOS `open` on an obsidian:// URL, so the captain reads the report
//           and answers without leaving the pane. The footer says briefly
//           whether it opened.
//
// Rows are read from Firstmate's records (the backlog, bin/fm-crew-state.sh <id>
// for the live workers, what is waiting on the captain: lib/waiting.ts), looked
// at again every 15 seconds (FLARES_STATUS_REFRESH_MS) and on `r`. The Q-numbers,
// tiers, deferrals and results of answers are the pane's own, in WAITING_STATE
// (data/flares/waiting.json, lib/waitstate.ts) so the numbers stay what they
// were; nothing is written to Firstmate's records except by its own scripts
// (lib/waitact.ts: fm-send --resolve-key, fm-captain-hold answer, hold --until),
// run with FM_HOME set. A merge awaiting approval is refused here, in full:
// approve it with Firstmate in chat, by its Q number.
//
// Keys: j/k or arrows, pageup/pagedown, home/end move; enter answers (in the box:
// enter sends, esc leaves the draft, tab switches a hold between closing and
// releasing, shift+tab the next ask on the same work); o opens the report;
// d (or a click on the row's title) shows the whole note in the pane, scrolled
// with j/k and the page keys, d or esc to come back to the same row (so does
// leaving the pane, by the terminal's focus report, as it closes the answer box);
// 1 2 3 set the tier; s defers to a date; p project; r refresh; q quit.
// Moving the mouse selects a row; the wheel scrolls.

import { clickGate } from "./lib/click";
import { collect, snap } from "./lib/fleet";
import { Ledger, liveTasks, taskTitle } from "./lib/firstmate";
import { FLARES_HOME, REPORT_LINKS, WAITING_STATE } from "./lib/paths";
import { cfg, every, keyIs } from "./lib/config";
import { cycleSelection, projectOfWork, readSelection } from "./lib/projects";
import { clampOffset, hint, reveal } from "./lib/sections";
import { loadLinks, obsidianUrl, openUrl } from "./lib/reportlink";
import { buildRows, crewStates, readBacklog, type Ask, type Crew, type StatusRow } from "./lib/status";
import {
  answerBlock, cellAt, clock, deferBlock, detailBlock, headerLine, keyHints, layout, modeOnFocusLost, noteView, rowLine, STATE_COLOR, summaryParts, widest,
  type Block, type Widths,
} from "./lib/statusview";
import { box, onBg, paint, Screen, truncate } from "./lib/term";
import { PALETTE as palette } from "./lib/theme";
import { planAnswer, planDefer, run, type Mode, type Plan } from "./lib/waitact";
import { addResult, idText, lastResult, loadState, parseWhen, reconcile, setTier, setUntil, tiers, updateState, type Result, type Tier, type WaitState } from "./lib/waitstate";
import { cleanPaste, MAX_TEXT, typeKey } from "./lib/waitview";

const screen = new Screen();
screen.section = "status";
const ledger = new Ledger();

let wstate: WaitState = loadState(WAITING_STATE);
let all: StatusRow[] = [];
let crew = new Map<string, Crew>(); // the last good read of each worker
let selected: string | undefined;
let current: StatusRow | undefined;
let selIndex = 0;
let offset = 0;
let room = 1; // table rows on screen
let firstLine = 0; // the screen line of the table's first row
let linkAt: number | undefined; // the screen line of the report link, while one is on show
let widths: Widths | undefined;
let shown: StatusRow[] = [];
let at = new Date();
let note = "";
let refreshing = false;
let again = false; // a forced refresh asked for while one was running
let flash: { text: string; ok: boolean; until: number } | undefined; // what the last click did, briefly

// What the keyboard is doing: looking, typing an answer, or typing a date.
let mode: "view" | "answer" | "defer" | "note" = "view";
let noteOff = 0; // the full note's scroll, in lines
const drafts = new Map<string, string>(); // an unsent answer per ask
let when = ""; // the deferral date being typed
let close: Mode = "answer"; // for a hold: close the call, or release the held work
let busy: string | undefined; // what is being sent, while it is
let squeezed: number | undefined; // the detail text lines the pane was cut to (0: left out), when it is too short for status.detail_lines
let askIdx = 0; // which of the selected row's asks the box is for
let askRow: string | undefined;
const outcomes = new Map<string, Result>(); // what the last answer or deferral on each task did

// Change the shared answer state: on the file as it is now, so another Status
// pane's tier, deferral, result or Q-number is kept (see updateState).
function update(change: (s: WaitState) => WaitState) {
  try {
    wstate = updateState(WAITING_STATE, change);
  } catch (e) {
    note = `can't write ${WAITING_STATE}: ${(e as Error).message}`;
  }
}

// Number what is waiting now (new asks get the next Q, a number is never reused).
// The state is read afresh each time, so what another pane did shows here too.
function load() {
  wstate = loadState(WAITING_STATE);
  if (reconcile(wstate, snap.waiting).changed) update((s) => {
    const r = reconcile(s, snap.waiting);
    return r.changed ? r.state : s;
  });
}

// The rows now, from what is on disk plus the last known worker states.
function rebuild() {
  const live = liveTasks(ledger).map((t) => ({ id: t.id, repo: t.project, kind: t.kind }));
  all = buildRows({
    backlog: readBacklog(FLARES_HOME),
    waiting: snap.waiting,
    live,
    crew,
    wstate,
    reports: loadLinks(REPORT_LINKS),
    groupOf: (task, repo) => projectOfWork(task, repo),
    titleOf: (id) => taskTitle(id),
  });
}

let openOnly = cfg().status.start_filter === "open"; // key f: only what is open for the captain
const mineRows = () => {
  const sel = readSelection();
  const rows = sel ? all.filter((r) => r.group?.name === sel) : all;
  return openOnly ? rows.filter((r) => r.state === "waiting") : rows;
};

// The ask the box is for: the selected row's most important, or the one
// shift+tab moved to.
function curAsk(r: StatusRow | undefined = current): Ask | undefined {
  return r?.asks[Math.min(askIdx, Math.max(0, r.asks.length - 1))];
}

function render() {
  const { cols, rows } = screen;
  const sel = readSelection();
  const mine = mineRows();
  const inner = cols - 3;
  const w = layout(inner, widest(mine));
  widths = w;

  const at0 = mine.findIndex((r) => r.id === selected);
  selIndex = at0 >= 0 ? at0 : Math.max(0, Math.min(selIndex, mine.length - 1));
  selected = mine[selIndex]?.id;
  current = mine[selIndex];
  if (selected !== askRow) {
    askRow = selected;
    askIdx = 0;
  }
  if ((mode === "answer" || mode === "defer") && !curAsk()) mode = "view"; // what it asked is gone
  if (mode === "note" && !current) mode = "view";

  const parts = summaryParts(mine);
  const lines: string[] = [
    paint(palette.text, openOnly ? "Open for you: " : "Flares: ") +
      (parts.length
        ? parts.map((p, i) => (i ? paint(palette.muted, " · ") : "") + paint(STATE_COLOR[p.state], p.text, p.state === "waiting")).join("")
        : paint(palette.muted, openOnly ? "nothing open for you" : "nothing on the books")),
  ];
  const avail = rows - 2; // less the summary and the footer
  if (mode === "note" && current) {
    // The whole note takes the pane under the summary.
    const nv = noteView(current, inner, avail - 2, noteOff);
    noteOff = nv.offset;
    room = nv.room;
    firstLine = rows; // no table to click
    shown = [];
    linkAt = nv.link !== undefined ? lines.length + 1 + nv.link : undefined;
    lines.push(...box(nv.title, cols, avail, nv.lines, palette.accent, palette.accent));
    return finish(lines, mine, sel);
  }
  const ask = curAsk();
  const no = current && current.asks.length > 1 ? { n: Math.min(askIdx, current.asks.length - 1) + 1, of: current.asks.length } : undefined;
  const last = current ? outcomes.get(current.id) ?? (ask?.q ? lastResult(wstate, ask.q) : undefined) : undefined;
  const minTable = Math.min(mine.length + 3, 8); // borders, titles and a few rows
  let block: Block | undefined;
  let dh = 0;
  squeezed = undefined;
  if (current) {
    if (mode === "view") {
      // A steady height: head, report link and status.detail_lines lines of text
      // (grown for a long failure), squeezed when the table needs the room, the text
      // first and never under 2 lines; the footer says so.
      const head = 2; // the head line and the report link line, always reserved
      const fit = (lines: number) => {
        const b = detailBlock(current!, inner, lines, last, ask, no);
        return { b, h: Math.max(head + lines, b.lines.length) + 2 };
      };
      const wanted = cfg().status.detail_lines;
      const need = Math.min(mine.length + 3, cfg().status.min_table_rows);
      let t = fit(wanted);
      if (avail - t.h < need) {
        const lines = Math.max(2, Math.min(wanted, avail - need - 2 - head));
        t = fit(lines);
        if (lines < wanted) squeezed = lines;
      }
      block = t.b;
      dh = avail - t.h >= minTable ? t.h : 0;
      if (!dh && !squeezed) squeezed = 0;
    } else if (ask) {
      const fixed = answerBlock(current, ask, { inner, draft: "", inputMax: 1, close, busy, last, no }).lines.length;
      const inputMax = Math.max(1, Math.min(cfg().status.input_max_lines, avail - minTable - 2 - fixed + 1));
      block = mode === "answer"
        ? answerBlock(current, ask, { inner, draft: drafts.get(ask.ref) ?? "", inputMax, close, busy, last, no })
        : deferBlock(ask, when, inner, Date.now(), last);
      dh = Math.min(block.lines.length + 2, Math.max(0, avail - 4));
    }
  }
  const th = avail - dh;
  room = Math.max(1, th - 3); // less the borders and the column titles
  offset = reveal(mine.length, room, clampOffset(mine.length, room, offset), selIndex);
  shown = mine.slice(offset, offset + room);
  firstLine = lines.length + 2;
  const pos = hint(mine.length, room, offset);
  const body = mine.length
    ? [headerLine(w), ...shown.map((r) => (r.id === selected ? onBg(palette.border, rowLine(r, w, true)) : rowLine(r, w)))]
    : [paint(palette.success, "✓ ") + paint(palette.muted, `nothing${sel ? ` for ${sel}` : ""} on the books`)];
  lines.push(...box(`🔥 Flares · ${mine.length}${pos ? ` · ${pos}` : ""}`, cols, th, body, mode === "view" ? palette.accent : palette.border, palette.accent));
  linkAt = undefined;
  if (dh && block) {
    if (block.link !== undefined && block.link < dh - 2) linkAt = lines.length + 1 + block.link;
    lines.push(...box(block.title, cols, dh, block.lines, mode === "view" ? palette.border : palette.accent, palette.accent));
  }

  return finish(lines, mine, sel);
}

// The title, the footer and the frame, for whichever view built `lines`.
function finish(lines: string[], mine: StatusRow[], sel: string | undefined) {
  const { cols, rows } = screen;
  const waiting = mine.filter((r) => r.state === "waiting").length;
  screen.title(`🔥 FLARES${waiting ? ` · ${waiting} waiting on you` : ""} · ${mine.length} · ${sel ? `project: ${sel}` : "all projects"}${snap.rexUp ? "" : " · Rex unreachable"}`);
  const body_ = rows - 1;
  lines.splice(body_);
  while (lines.length < body_) lines.push("");
  const f = flash && flash.until > Date.now() ? flash : undefined;
  lines[rows - 1] = f
    ? truncate(paint(f.ok ? palette.success : palette.error, f.text), cols)
    : note
      ? truncate(paint(palette.error, note), cols)
      : truncate(
          (squeezed !== undefined && mode === "view"
            ? paint(palette.warning, squeezed ? `detail cut to ${squeezed} lines: pane too short · ` : "detail hidden: pane too short · ")
            : "") + paint(palette.muted, `↳ ${keyHints(mode, current)}  · ${clock(at.getTime())}`),
          cols,
        );
  screen.draw(lines);
}

// Look again: the captain's queue and the records first (quick, drawn at once),
// then the live workers' states, which can take a few seconds each.
async function refresh(force = false) {
  if (refreshing) {
    again ||= force;
    return;
  }
  refreshing = true;
  try {
    await collect({ waiting: true }, force);
    at = new Date();
    note = "";
    load();
    rebuild();
    render();
    const ids = [...new Set(all.filter((r) => r.state === "progress" || r.state === "waiting").map((r) => r.id))].filter((id) => liveIds().has(id));
    const got = await crewStates(ids, FLARES_HOME);
    if (ids.length && got.size === 0) note = "can't read worker states (bin/fm-crew-state.sh)";
    for (const id of ids) {
      const c = got.get(id);
      if (c) crew.set(id, c);
    }
    for (const id of [...crew.keys()]) if (!liveIds().has(id)) crew.delete(id);
    rebuild();
    render();
  } catch (e) {
    note = `can't read Firstmate's records: ${(e as Error).message}`;
    render();
  } finally {
    refreshing = false;
    if (again) {
      again = false;
      void refresh(true);
    }
  }
}

// Open a row's report in Obsidian; a row with no report does nothing.
async function openReport(r: StatusRow | undefined) {
  if (!r?.report) return;
  const o = await openUrl(obsidianUrl(cfg().status.report_vault, r.report));
  flash = { text: o.ok ? `▤ opened ${r.id} in Obsidian` : `▤ could not open ${r.id}${o.detail ? `: ${o.detail}` : ""}`, ok: o.ok, until: Date.now() + cfg().status.flash_ms };
  render();
  setTimeout(render, cfg().status.flash_ms + 50);
}

const clicks = clickGate();
const liveIds = () => new Set(liveTasks(ledger).map((t) => t.id));

function move(by: number) {
  const mine = mineRows();
  if (!mine.length) return;
  selIndex = Math.max(0, Math.min(mine.length - 1, (selected ? Math.max(0, mine.findIndex((r) => r.id === selected)) : 0) + by));
  selected = mine[selIndex].id;
  render();
}

function tier(a: Ask, t: Tier) {
  if (a.tier === t) return;
  update((s) => setTier(s, a.ref, t));
  rebuild();
  render();
}

// Run the call a plan made, record what it did, and look again.
async function perform(r: StatusRow, a: Ask, plan: Plan, label: string, after: (ok: boolean) => void) {
  const id = a.q ?? 0;
  const record = (res: Omit<Result, "at" | "id">) => {
    const full = { at: Date.now(), id, ...res };
    outcomes.set(r.id, full);
    if (id) update((s) => addResult(s, full));
    flash = { text: full.ok ? `✓ ${idText(id)} ${full.what}` : `✗ ${idText(id)} ${label} failed: ${full.detail}`, ok: full.ok, until: Date.now() + cfg().status.flash_ms };
    setTimeout(render, cfg().status.flash_ms + 50);
  };
  if (!a.q) {
    record({ ok: false, what: label, detail: "this ask has no Q-number yet: refresh (r) and try again" });
    after(false);
    return render();
  }
  if ("refused" in plan) {
    record({ ok: false, what: label, detail: plan.refused });
    after(false);
    return render();
  }
  busy = `${label} ${idText(id)}…`;
  render();
  const o = await run(plan.call);
  busy = undefined;
  record({ ok: o.ok, what: o.ok ? o.what : label, detail: o.detail });
  after(o.ok);
  rebuild();
  render();
  void refresh(true);
}

function send(r: StatusRow, a: Ask) {
  void perform(r, a, planAnswer(a.w, drafts.get(a.ref) ?? "", FLARES_HOME, a.w.kind === "hold" ? close : "answer"), "answer", (ok) => {
    if (!ok) return;
    drafts.delete(a.ref);
    mode = "view";
  });
}

function defer(r: StatusRow, a: Ask) {
  const d = parseWhen(when);
  if (!d) return;
  void perform(r, a, planDefer(a.w, d, FLARES_HOME), "defer", (ok) => {
    if (!ok) return;
    update((s) => setUntil(s, a.ref, d));
    mode = "view";
    when = "";
  });
}

// Enter, or a click on the row: the answer box for a row that needs the
// captain; its report for one that does not. A merge awaiting approval is
// refused at once, in full, in the detail.
function open(r: StatusRow | undefined) {
  if (!r) return;
  const a = curAsk(r);
  if (!a) return void openReport(r);
  if (a.w.kind === "approve") return void perform(r, a, planAnswer(a.w, "", FLARES_HOME), "answer", () => {});
  mode = "answer";
  close = "answer";
  render();
}

// The whole note of the selected row, in a pane-sized view; d or esc comes back to the same row.
function openNote() {
  if (!current) return;
  mode = "note";
  noteOff = 0;
  render();
}

function startDefer(r: StatusRow) {
  const a = curAsk(r);
  if (!a) return;
  if (a.w.kind === "approve") return void perform(r, a, planDefer(a.w, "2099-01-01", FLARES_HOME), "defer", () => {});
  mode = "defer";
  when = "";
  render();
}

screen.onMouse = (m) => {
  const mine = mineRows();
  if (m.kind === "wheel") {
    if (mode === "note") noteOff = Math.max(0, noteOff + m.button * 3);
    else offset = clampOffset(mine.length, room, offset + m.button);
    render();
    return;
  }
  if (m.kind === "release" || busy) return;
  const press = clicks(m.kind, m.button, Date.now());
  // The report link in the detail or the answer box, answer open or not.
  if (linkAt !== undefined && m.y - 1 === linkAt) {
    if (press) void openReport(current);
    return;
  }
  if (mode === "note") return; // only the link and the keys, in the full note
  const i = m.y - 1 - firstLine;
  if (i < 0 || i >= shown.length) return;
  const row = shown[i];
  // Hovering selects while looking; once a box is open, only a click moves.
  if (mode !== "view" && !press) return;
  if (row.id !== selected) {
    selected = row.id;
    current = row;
    render();
  }
  if (!press) return;
  const cell = widths ? cellAt(widths, m.x) : "row";
  if (cell === "mark") return void openReport(row);
  if (cell === "title" && mode === "view") return openNote();
  if (cell === "tier" && row.tier) {
    const a = curAsk(row);
    if (a) tier(a, tiers()[(tiers().indexOf(a.tier) + 1) % tiers().length]);
    return;
  }
  if (mode === "defer") mode = "answer";
  if (curAsk(row)) open(row);
};

screen.onPaste = (text) => {
  const a = curAsk();
  if (busy || !a) return;
  const clean = cleanPaste(text);
  if (mode === "answer") drafts.set(a.ref, ((drafts.get(a.ref) ?? "") + clean).slice(0, MAX_TEXT));
  else if (mode === "defer") when = (when + clean.replace(/\n/g, "")).slice(0, 40);
  else return;
  render();
};

screen.onKey = (k) => {
  const K = cfg().keys;
  if (k === "ctrl+c") process.exit(0);
  if (busy) return;
  note = "";
  const r = current;
  const a = curAsk(r);
  if (mode === "answer" && r && a) {
    if (k === "escape") mode = "view";
    else if (k === "enter") return send(r, a);
    else if (k === "tab" && a.w.kind === "hold") close = close === "release" ? "answer" : "release";
    else if (k === "shift+tab" && r.asks.length > 1) askIdx = (askIdx + 1) % r.asks.length;
    else drafts.set(a.ref, typeKey(drafts.get(a.ref) ?? "", k).slice(0, MAX_TEXT));
    return render();
  }
  if (mode === "note") {
    if (k === "escape" || keyIs(k, [K.full_note[0]])) mode = "view"; // the first key closes it, so space keeps paging down
    else if (keyIs(k, K.move_down)) noteOff += 1;
    else if (keyIs(k, K.move_up)) noteOff = Math.max(0, noteOff - 1);
    else if (k === "pagedown" || k === " ") noteOff += room;
    else if (k === "pageup") noteOff = Math.max(0, noteOff - room);
    else if (k === "home") noteOff = 0;
    else if (k === "end") noteOff = Infinity;
    else if (keyIs(k, K.status_open_report)) void openReport(r);
    else if (keyIs(k, K.quit)) process.exit(0);
    return render();
  }
  if (mode === "defer" && r && a) {
    if (k === "escape") mode = "view";
    else if (k === "enter") return defer(r, a);
    else when = typeKey(when, k).slice(0, 40);
    return render();
  }
  if (keyIs(k, K.quit)) process.exit(0);
  if (keyIs(k, K.refresh)) return void refresh(true);
  if (keyIs(k, K.move_down)) move(1);
  else if (keyIs(k, K.move_up)) move(-1);
  else if (k === "enter") open(r);
  else if (keyIs(k, K.status_open_report)) void openReport(r);
  else if (a && K.status_tiers.includes(k) && tiers()[K.status_tiers.indexOf(k)]) tier(a, tiers()[K.status_tiers.indexOf(k)]);
  else if (r && keyIs(k, K.full_note)) openNote();
  else if (r && keyIs(k, K.status_defer)) startDefer(r);
  else if (k === "pagedown") move(room);
  else if (k === "pageup") move(-room);
  else if (k === "home") move(-Infinity);
  else if (k === "end") move(Infinity);
  else if (keyIs(k, K.status_filter)) {
    openOnly = !openOnly;
    selIndex = 0;
    offset = 0;
    render();
  } else if (keyIs(k, K.project_next) || keyIs(k, K.project_prev)) {
    cycleSelection(keyIs(k, K.project_next) ? 1 : -1);
    render();
  }
};

// Leaving the pane closes the full note and any box, as Escape does.
screen.onFocus = (focused) => {
  if (focused) return;
  const to = modeOnFocusLost(mode, !!busy);
  if (to === mode) return;
  mode = to;
  render();
};

screen.onResize = render;
screen.start(undefined, { mouse: true, paste: true, focus: true });
void refresh(); // the first frame waits for the queue, so held rows don't flash as planned
every(() => cfg().status.refresh_ms, () => void refresh());
