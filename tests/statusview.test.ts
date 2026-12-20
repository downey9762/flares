import { afterEach, expect, test } from "bun:test";
import { cfg, useConfigText } from "../src/lib/config";
import { buildRows, type StatusRow } from "../src/lib/status";
import { MERGE_REFUSED } from "../src/lib/waitact";
import { answerBlock, cellAt, deferBlock, detailBlock, headerLine, keyHints, layout, linkLine, MARK, modeOnFocusLost, noteName, noteView, resultLines, rowLine, summaryParts, widest } from "../src/lib/statusview";
import { parseFocus, parseKeys, parseMouse, Screen, stripAnsi, width } from "../src/lib/term";
import type { Ask } from "../src/lib/status";
import type { Result } from "../src/lib/waitstate";
import type { Waiting } from "../src/lib/waiting";

const row = (over: Partial<StatusRow> = {}): StatusRow =>
  ({ id: "t1", title: "Flares pane for the flares", state: "waiting", project: "Flares", qs: [7], unnumbered: false, asks: [], needs: "decide: pick one", tone: "decision", more: 0, notes: [], ...over }) as StatusRow;
const ask = (over: Partial<Ask> = {}, w: Partial<Waiting> = {}): Ask =>
  ({ w: { kind: "decision", project: "p", task: "t1", key: "layout", text: "Which column should the answer box use?", ...w }, ref: "ask:t1#layout", q: 7, tier: "P2", ...over }) as Ask;
afterEach(() => useConfigText(undefined));
const WIDEST = { q: 3, tag: 4, date: 8 };
const RESULT_FAIL: Result = { at: new Date(2026, 10, 25, 14, 5).getTime(), id: 7, ok: false, what: "answer", detail: "fm-send: no such task t1 · the status log is closed · try again after Firstmate restarts the worker" };

test("layout: the work column gets at least 60% of a 63-column pane (60 inside the box), and the widths add up to the row", () => {
  for (const inner of [120, 80, 60, 48]) {
    const w = layout(inner, WIDEST);
    const used = w.order.reduce((n, k) => n + w.w[k] + 1, -1);
    expect(used).toBe(Math.max(inner, used));
    expect(w.w.work / inner).toBeGreaterThanOrEqual(0.6);
  }
  const pane = layout(60, WIDEST);
  expect(pane.order).toEqual(["q", "tier", "mark", "state", "work", "project"]); // the date gave way
  expect(pane.w.work).toBeGreaterThanOrEqual(36);
  expect(layout(120, WIDEST).order).toEqual(["q", "tier", "mark", "state", "work", "project", "date"]);
  expect(layout(120, { q: 0, tag: 0, date: 0 }).order).toEqual(["q", "tier", "mark", "state", "work"]);
  // too narrow even then: the tag goes, and the work column still gets what is left
  expect(layout(30, WIDEST).order).not.toContain("project");
});

test("there is no needs column: what a row needs from you is in the detail, so the work column takes the width", () => {
  expect(cfg().status.columns).not.toContain("needs");
  const w = layout(60, WIDEST);
  expect(w.order).not.toContain("needs" as never);
  const r = row({ title: "Decide how to handle the gateway", needs: "decide: pick one" });
  const line = stripAnsi(rowLine(r, w));
  expect(line).toContain("Decide how to handle the gateway"); // 32 cells, where the old table cut at about 14
  expect(line).not.toContain("pick one");
});

test("a row is exactly the width it was laid out to, whatever its text", () => {
  const w = layout(90, { q: 6, tag: 8, date: 8 });
  const total = w.order.reduce((n, k) => n + w.w[k] + 1, -1);
  for (const r of [row(), row({ title: "x".repeat(200), project: "VeryLongProjectName", report: "a.md" }), row({ qs: [], state: "done", date: "2026-11-25", dateKind: "finished" })]) {
    expect(width(rowLine(r, w))).toBe(total);
    expect(width(rowLine(r, w, true))).toBe(total);
  }
  expect(width(headerLine(w))).toBe(total);
  // a title that is still too long is cut with an ellipsis, and only then
  expect(stripAnsi(rowLine(row({ title: "x".repeat(200) }), w))).toContain("…");
  expect(stripAnsi(rowLine(row({ title: "short" }), w))).not.toContain("short…");
});

test("a row reads Q, tier, report marker, state icon, title, project tag, date", () => {
  const w = layout(100, { q: 4, tag: 4, date: 8 });
  const plain = (r: StatusRow) => stripAnsi(rowLine(r, w)).replace(/\s+/g, " ").trim();
  expect(plain(row())).toBe("Q7 ● Flares pane for the flares Fla…");
  expect(plain(row({ report: "ATLAS/R.md" }))).toBe(`Q7 ${MARK} ● Flares pane for the flares Fla…`);
  expect(plain(row({ qs: [], state: "done", date: "2026-11-25", dateKind: "finished" }))).toBe("✓ Flares pane for the flares Fla… Nov 25");
  expect(plain(row({ qs: [], unnumbered: true }))).toStartWith("Q? ●");
  expect(plain(row({ qs: [8], more: 2 }))).toStartWith("Q8+2 ●");
  expect(plain(row({ state: "planned", dateKind: "deferred", date: "2026-12-01" }))).toEndWith("Fla… ⏸ Dec 1");
});

test("status.state_style word, status.columns and status.max_tag_width take effect", () => {
  useConfigText('[status]\nstate_style = "word"\ncolumns = ["state", "work", "q"]\n');
  const w = layout(100, WIDEST);
  expect(w.order).toEqual(["state", "work", "q"]);
  expect(stripAnsi(rowLine(row(), w)).replace(/\s+/g, " ").trim()).toBe("waiting Flares pane for the flares Q7");
  useConfigText('[status]\nmax_tag_width = 8\n');
  expect(stripAnsi(rowLine(row(), layout(100, { q: 2, tag: 7, date: 0 }))).replace(/\s+/g, " ")).toContain("Flares");
  useConfigText('[status]\nwork_min_share = 0.2\n');
  expect(layout(60, WIDEST).order).toContain("date");
});

test("widest Q-number, tag and date of the rows shown", () => {
  expect(widest([row(), row({ project: "Longer", date: "2026-12-01", dateKind: "deferred", qs: [12], more: 1 })])).toEqual({ q: 5, tag: 6, date: 7 });
  expect(widest([])).toEqual({ q: 0, tag: 0, date: 0 });
});

test("summary counts the states that have rows, in order", () => {
  const rows = [row(), row({ state: "progress" }), row({ state: "progress" }), row({ state: "done" })];
  expect(summaryParts(rows).map((p) => p.text)).toEqual(["1 waiting on you", "2 working", "1 done"]);
  expect(summaryParts([])).toEqual([]);
});

test("the tier sits between the Q-number and the marker, for a row that waits only", () => {
  const w = layout(100, { q: 2, tag: 4, date: 8 });
  const plain = (r: StatusRow) => stripAnsi(rowLine(r, w)).replace(/\s+/g, " ").trim();
  expect(plain(row({ tier: "P1" }))).toStartWith("Q7 P1 ●");
  expect(plain(row({ tier: "P3", report: "a.md" }))).toStartWith(`Q7 P3 ${MARK} ●`);
  expect(plain(row({ state: "planned", tier: undefined, qs: [] }))).toStartWith("○");
  expect(stripAnsi(headerLine(w))).toStartWith("Q  P");
});

test("status.tiers, default_tier and tier_colors take effect", () => {
  useConfigText('[status]\ntiers = ["urgent", "normal", "later"]\ndefault_tier = "normal"\ntier_colors = ["error", "info", "muted"]\n');
  expect(cfg().status.tiers).toEqual(["urgent", "normal", "later"]);
  const w = layout(100, { q: 2, tag: 4, date: 0 });
  expect(w.w.tier).toBe(6);
  expect(stripAnsi(rowLine(row({ tier: "urgent" }), w))).toContain("urgent");
});

test("a click lands on the Q, the tier, the report marker (gaps either side count), the title or the row", () => {
  const w = layout(100, { q: 2, tag: 4, date: 8 });
  const at = (o: number) => cellAt(w, 3 + o); // screen columns are 1-based and the content starts at 3
  expect(at(0)).toBe("q");
  expect(at(w.w.q - 1)).toBe("q");
  expect(at(w.w.q)).toBe("row"); // the gap between Q and tier
  expect(at(w.w.q + 1)).toBe("tier");
  expect(at(w.w.q + w.w.tier)).toBe("tier");
  const mark = w.w.q + 1 + w.w.tier + 1;
  expect([at(mark - 1), at(mark), at(mark + 1)]).toEqual(["mark", "mark", "mark"]);
  expect(at(mark + 2)).toBe("row"); // the state icon
  const title = mark + 1 + 1 + w.w.state + 1 - 1;
  expect(at(title + 1)).toBe("title");
  expect(at(title + w.w.work)).toBe("title");
  expect(at(title + w.w.work + 1)).toBe("row"); // the project tag
  expect(cellAt(w, 1)).toBe("row"); // the border
  // what the click means is where the row draws it
  const line = stripAnsi(rowLine(row({ report: "a.md", tier: "P2" }), w));
  expect(line.indexOf(MARK)).toBe(mark);
  expect(line.indexOf("Flares pane")).toBe(title + 1);
  // with the columns in another order the cells follow them
  useConfigText('[status]\ncolumns = ["work", "q"]\n');
  const v = layout(60, WIDEST);
  expect(cellAt(v, 3)).toBe("title");
  expect(cellAt(v, 3 + v.w.work + 1)).toBe("q");
});

test("the report link is the note's name, underlined, after the marker, cut to the width", () => {
  expect(noteName("Programs/Atlas/Atlas Report 2026-11-18.md")).toBe("Atlas Report 2026-11-18");
  expect(noteName("plain.md")).toBe("plain");
  expect(noteName("Dir/No Extension")).toBe("No Extension");
  const l = linkLine("ATLAS/Design Review 2026-11-17.md", 80);
  expect(stripAnsi(l)).toBe(`${MARK} Design Review 2026-11-17`);
  expect(l).toContain("\x1b[4m"); // underlined
  expect(l).toContain("\x1b[24m");
  expect(width(linkLine("ATLAS/" + "x".repeat(100) + ".md", 30))).toBeLessThanOrEqual(30);
});

test("detail: the head, the link to the report, then 6 lines of wrapped text by default: title, needs, hint, first note", () => {
  const r = row({ needs: "decide: " + "word ".repeat(30), notes: ["First note", "second"], report: "ATLAS/Some Report.md", kind: "docs", since: "2026-11-03" });
  expect(cfg().status.detail_lines).toBe(6);
  const b = detailBlock(r, 40, 6, undefined, ask());
  const lines = b.lines.map(stripAnsi);
  expect(b.title).toBe("Detail");
  expect(lines.length).toBe(2 + 6);
  expect(lines[0]).toStartWith("Q7  waiting  t1  Flares");
  expect(stripAnsi(detailBlock(r, 80, 6).lines[0])).toBe("Q7  waiting  t1  Flares  docs  since Nov 3");
  expect(b.link).toBe(1);
  expect(lines[1]).toBe(`${MARK} Some Report`); // the link is the second line, whatever follows
  expect(lines[2]).toBe("Flares pane for the flares");
  expect(lines[3]).toStartWith("decide: word word");
  expect(lines.join("\n")).toContain("answer goes to t1 and closes key layout"); // later parts keep a line
  for (const l of lines) expect(width(l)).toBeLessThanOrEqual(40);
  expect(detailBlock(row({ qs: [] }), 60, 3).lines.map(stripAnsi)[0]).toStartWith("–  waiting");
  expect(detailBlock(row(), 60, 6).link).toBeUndefined(); // no report, no link
});

test("detail: a long title is wrapped in full across the lines, not cut to a couple of words", () => {
  const title = "Decide how to handle the telemetry gateway certificate renewal before the November audit window opens for every site";
  const b = detailBlock(row({ title, needs: "decide: pick one" }), 40, 6, undefined, undefined);
  const text = b.lines.slice(1).map(stripAnsi).join(" ").replace(/\s+/g, " ");
  expect(text).toContain(title);
  expect(text).toContain("decide: pick one");
  expect(text).not.toContain("…");
  // with the lines run out it is cut with an ellipsis, the needs keeping a line
  const tight = detailBlock(row({ title: "word ".repeat(80), needs: "decide: pick one" }), 40, 3).lines.slice(1).map(stripAnsi);
  expect(tight).toHaveLength(3);
  expect(tight.join(" ")).toContain("…");
  expect(tight.at(-1)).toBe("decide: pick one");
});

test("status.detail_lines takes effect: the text it is given is the text shown", () => {
  const r = row({ title: "word ".repeat(100), needs: "n", notes: ["x"] });
  expect(detailBlock(r, 30, 3).lines).toHaveLength(1 + 3);
  expect(detailBlock(r, 30, 9).lines).toHaveLength(1 + 9);
});

test("detail: a failed answer is kept in full and the title and needs give way", () => {
  const r = row({ needs: "decide: " + "word ".repeat(30), notes: ["a note"] });
  const b = detailBlock(r, 40, 9, RESULT_FAIL, ask());
  const text = b.lines.map(stripAnsi).join(" ").replace(/\s+/g, " ");
  for (const part of ["✗ Q7 answer failed", "fm-send: no such task t1", "the status log is closed", "try again after Firstmate restarts the worker"]) expect(text).toContain(part);
  for (const l of b.lines) expect(width(l)).toBeLessThanOrEqual(40);
  // squeezed to the least, the result still has its lines and the head stays
  const tight = detailBlock(r, 40, 2, RESULT_FAIL, ask()).lines.map(stripAnsi);
  expect(tight[0]).toStartWith("Q7");
  expect(tight.join(" ")).toContain("✗ Q7 answer failed");
});

test("a result says what and when, then its own words wrapped; a refused merge approval is whole", () => {
  const lines = resultLines(RESULT_FAIL, 30, 8).map(stripAnsi);
  expect(lines[0]).toBe("✗ Q7 answer failed 14:05");
  expect(lines.slice(1).join(" ")).toBe(RESULT_FAIL.detail);
  expect(resultLines({ ...RESULT_FAIL, ok: true, what: "answered", detail: "" }, 30, 8).map(stripAnsi)).toEqual(["✓ Q7 answered 14:05"]);
  const merge = resultLines({ ...RESULT_FAIL, detail: MERGE_REFUSED }, 36, 8).map(stripAnsi).slice(1).join(" ");
  expect(merge).toBe(MERGE_REFUSED);
  expect(merge).toContain("by its Q number");
});

test("the answer box is only as tall as it needs: no blank lines, the keys last, the link under the head", () => {
  const r = row({ report: "ATLAS/Some Report.md" });
  const b = answerBlock(r, ask(), { inner: 30, draft: "", inputMax: 6, close: "answer" });
  const lines = b.lines.map(stripAnsi);
  expect(b.title).toBe("Answer Q7");
  expect(b.link).toBe(1);
  expect(lines[0]).toStartWith("Q7  P2  ? decide  t1");
  expect(lines[1]).toBe(`${MARK} Some Report`);
  expect(lines.slice(-2)).toEqual(["[⏎] send and close [esc] leave", "the draft"]); // the keys wrap, never cut
  expect(lines.filter((l) => l.trim() === "")).toEqual([]); // nothing padded
  expect(lines).toHaveLength(1 + 1 + 2 + 1 + 2); // head, link, the question, the cursor, the keys (two lines)
  for (const l of b.lines) expect(width(l)).toBeLessThanOrEqual(30);
  // it grows with what is typed, up to inputMax lines, and no further
  const typed = answerBlock(r, ask(), { inner: 30, draft: "word ".repeat(40), inputMax: 3, close: "answer" }).lines.map(stripAnsi);
  expect(typed).toHaveLength(lines.length + 2);
  expect(typed.filter((l) => l.trim() === "")).toEqual([]);
  // no report, no link line
  expect(answerBlock(row(), ask(), { inner: 40, draft: "", inputMax: 3, close: "answer" }).link).toBeUndefined();
});

test("the answer box shows the last failure in full, the hold keys, and the next-ask key when several wait", () => {
  const r = row({ report: "a/b.md" });
  const b = answerBlock(r, ask(), { inner: 36, draft: "x", inputMax: 3, close: "answer", last: RESULT_FAIL, no: { n: 1, of: 3 } });
  const text = b.lines.map(stripAnsi).join(" ").replace(/\s+/g, " ");
  expect(text).toContain("✗ Q7 answer failed");
  expect(text).toContain(RESULT_FAIL.detail);
  expect(text).toContain("[⇧tab] next ask");
  expect(b.lines.map(stripAnsi)[0]).toContain("1/3");
  // a success is not repeated in the box
  expect(answerBlock(r, ask(), { inner: 36, draft: "x", inputMax: 3, close: "answer", last: { ...RESULT_FAIL, ok: true } }).lines.map(stripAnsi).join(" ")).not.toContain("✗");
  const hold = (close: "answer" | "release") => answerBlock(r, ask({}, { kind: "hold" }), { inner: 120, draft: "", inputMax: 2, close }).lines.map(stripAnsi).at(-1);
  expect(answerBlock(r, ask({}, { kind: "hold" }), { inner: 30, draft: "", inputMax: 2, close: "answer" }).lines.map(stripAnsi).slice(-4).join(" ")).toContain("[tab] release the held work");
  expect(hold("answer")).toContain("closes the call [tab] release the held work");
  expect(hold("release")).toContain("closes and releases [tab] just close");
  expect(answerBlock(r, ask(), { inner: 40, draft: "", inputMax: 2, close: "answer", busy: "answer Q7…" }).lines.map(stripAnsi).at(-1)).toBe("⠿ answer Q7…");
  for (const l of b.lines) expect(width(l)).toBeLessThanOrEqual(36);
});

test("the deferral box reads the date typed", () => {
  const now = new Date(2026, 10, 25, 12).getTime();
  expect(deferBlock(ask(), "2026-12-01", 60, now).lines.map(stripAnsi).join("\n")).toContain("→ Tuesday, December 1, 2026");
  expect(deferBlock(ask(), "nope", 60, now).lines.map(stripAnsi).join("\n")).toContain("not a date yet");
  expect(deferBlock(ask(), "", 60, now).title).toBe("Defer Q7");
  for (const l of deferBlock(ask(), "2026-12-01", 30, now).lines) expect(width(l)).toBeLessThanOrEqual(30);
  const failed = deferBlock(ask(), "2026-12-01", 30, now, { ...RESULT_FAIL, what: "defer" }).lines.map(stripAnsi).join(" ");
  expect(failed).toContain("✗ Q7 defer failed");
  expect(failed).toContain(RESULT_FAIL.detail);
});

test("footer hints: answer and report are two different things, and a row that does not wait has no answer", () => {
  const waits = row({ asks: [ask()], report: "a.md" });
  const hint = keyHints("view", waits);
  expect(hint).toStartWith("[⏎/click] answer");
  expect(hint).toContain(`[o/click ${MARK}] report`);
  expect(hint).toContain("[1-3] tier");
  expect(keyHints("view", row({ state: "progress", report: "a.md" }))).toContain(`[⏎/o/click ${MARK}] report`);
  expect(keyHints("view", row({ state: "progress" }))).not.toContain("answer");
  expect(keyHints("view", row({ state: "progress" }))).not.toContain("report");
  expect(keyHints("answer")).toContain("[⏎] send");
  expect(keyHints("defer")).toContain("[⏎] defer");
});

test("end to end: rows from a backlog fit the table", () => {
  const rows = buildRows({ backlog: [{ id: "a", title: "A thing", section: "queued", blockedBy: [], notes: [] }], waiting: [], live: [], crew: new Map(), wstate: { next: 1, items: {}, results: [] } });
  const w = layout(80, widest(rows));
  expect(stripAnsi(rowLine(rows[0], w))).toContain("○ A thing");
});

// ---- the full note ----

const NOTES = ["Captain hold set: 2026-11-03T14:33:24Z", "Read the notes and decide. " + "More words here. ".repeat(12), "Last note line"];

test("the full note keeps the head and the link on top and wraps every word of the title, needs and notes, uncut", () => {
  const r = row({ title: "A long title " + "word ".repeat(15), needs: "decide: " + "need ".repeat(20), notes: NOTES, report: "ATLAS/Some Report.md" });
  const v = noteView(r, 30, 400, 0);
  const lines = v.lines.map(stripAnsi);
  expect(lines[0]).toStartWith("Q7  waiting  t1");
  expect(lines[1]).toBe(`${MARK} Some Report`);
  expect(v.link).toBe(1);
  for (const l of v.lines) expect(width(l)).toBeLessThanOrEqual(30);
  const flat = lines.slice(2).join(" ").replace(/\s+/g, " ");
  expect(flat).not.toContain("…");
  for (const text of [r.title, r.needs, ...r.notes]) expect(flat).toContain(text.replace(/\s+/g, " ").trim());
  expect(v.total).toBe(v.lines.length - 2);
  expect(v.title).toBe("Note · t1");
});

test("the full note scrolls: an offset moves the window, the head stays, and it clamps at both ends", () => {
  const r = row({ notes: NOTES, report: "a/b.md" });
  const all = noteView(r, 20, 400, 0);
  const small = noteView(r, 20, 8, 0);
  expect(small.room).toBe(6); // 8 lines less the head and the link
  expect(small.lines).toHaveLength(8);
  expect(small.title).toMatch(/^Note · t1 · 1-6 of \d+$/);
  const down = noteView(r, 20, 8, 3);
  expect(down.lines.slice(0, 2)).toEqual(small.lines.slice(0, 2)); // head and link stay
  expect(down.lines.slice(2).map(stripAnsi)).toEqual(all.lines.slice(2 + 3, 2 + 3 + 6).map(stripAnsi));
  expect(down.title).toContain("4-9 of");
  const end = noteView(r, 20, 8, Infinity);
  expect(end.offset).toBe(all.total - 6);
  expect(end.lines.slice(2).map(stripAnsi)).toEqual(all.lines.slice(-6).map(stripAnsi));
  expect(noteView(r, 20, 8, -5).offset).toBe(0);
  expect(noteView(r, 20, 400, 99).offset).toBe(0); // all of it fits: nothing to scroll
});

test("the full note without a report or notes is the title and what it needs; no link line", () => {
  const v = noteView(row({ report: undefined, notes: [] }), 40, 10, 0);
  expect(v.link).toBeUndefined();
  expect(v.lines.map(stripAnsi).slice(1)).toEqual(["Flares pane for the flares", "", "decide: pick one"]);
});

test("the full note is in the footer hints, and defer is on s", () => {
  const hint = keyHints("view", row({ asks: [ask()] }));
  expect(hint).toContain("[d/space/click title] full note");
  expect(hint).toContain("[s] defer");
  expect(hint).not.toContain("[d] defer");
  expect(keyHints("view", row({ state: "progress" }))).toContain("[d/space/click title] full note");
  expect(hint).toContain("[d/space/click title]");
  expect(keyHints("note", row({ report: "a.md" }))).toBe(`[j/k] scroll  [pgup/pgdn] page  [d/esc] back  [o/click ${MARK}] report`);
  // the keys are settings, and the hints follow them
  useConfigText('[keys]\nfull_note = ["n", "space"]\nstatus_defer = ["z"]\n');
  const changed = keyHints("view", row({ asks: [ask()] }));
  expect(changed).toContain("[n/space/click title] full note");
  expect(changed).toContain("[z] defer");
});

// ---- focus ----

test("focus reports: CSI O is focus lost, CSI I gained, in order, and taken out of the input", () => {
  expect(parseFocus("\x1b[O")).toEqual({ events: [false], rest: "" });
  expect(parseFocus("\x1b[I")).toEqual({ events: [true], rest: "" });
  expect(parseFocus("a\x1b[Ob\x1b[Ic")).toEqual({ events: [false, true], rest: "abc" });
  expect(parseFocus("\x1b[A\x1b[<0;5;5M")).toEqual({ events: [], rest: "\x1b[A\x1b[<0;5;5M" }); // arrows and mouse are not focus
  expect(parseFocus("plain")).toEqual({ events: [], rest: "plain" });
});

test("the Screen passes focus reports to onFocus only when asked for, and keys on", () => {
  const send = (focus: boolean, data: string) => {
    const s = new Screen() as any;
    const focused: boolean[] = [], keys: string[] = [];
    s.onFocus = (f: boolean) => focused.push(f);
    s.onKey = (k: string) => keys.push(k);
    s.focus = focus;
    // what start()'s data handler does with a read, without a terminal
    const f = s.focus ? parseFocus(data) : { events: [], rest: data };
    f.events.forEach((e) => s.onFocus(e));
    parseKeys(parseMouse(f.rest).rest).forEach((k) => s.onKey(k));
    return { focused, keys };
  };
  expect(send(true, "\x1b[Ox")).toEqual({ focused: [false], keys: ["x"] });
  expect(send(true, "\x1b[I")).toEqual({ focused: [true], keys: [] });
  expect(send(false, "\x1b[O")).toEqual({ focused: [], keys: [] }); // swallowed as any other report
});

test("losing focus closes the full note and the answer and deferral boxes, as Escape does; a send under way is left alone", () => {
  for (const m of ["note", "answer", "defer"] as const) expect(modeOnFocusLost(m, false)).toBe("view");
  expect(modeOnFocusLost("view", false)).toBe("view");
  expect(modeOnFocusLost("answer", true)).toBe("answer");
});
