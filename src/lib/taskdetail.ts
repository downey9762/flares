// The detail box above the task list: everything the task file knows about
// the hovered or selected item, as styled lines that fit a pane `w` cells
// wide and at most `max` lines tall, in a fixed layout. Pure; src/briefing.ts draws it.

import { cfg } from "./config";
import { projectOfItem } from "./projects";
import { DAY, dayOf, type Item } from "./tasks";
import { midnight } from "./timeline";
import { pad, paint, truncate, width } from "./term";
import { PALETTE as palette } from "./theme";

// Plain `text` cut into lines of at most `w` cells at spaces (a longer word
// is cut), at most `max` lines; a cut text ends in an ellipsis.
export function wrap(text: string, w: number, max = Infinity): string[] {
  const out: string[] = [];
  let line = "";
  const words = text.split(/\s+/).filter(Boolean);
  for (let word of words) {
    while (width(word) > w) {
      const head = truncate(word, w, "").replace(/\x1b\[[0-9;]*m/g, "");
      if (line) out.push(line), (line = "");
      out.push(head);
      word = word.slice(head.length);
    }
    if (!line) line = word;
    else if (width(line) + 1 + width(word) <= w) line += " " + word;
    else out.push(line), (line = word);
  }
  if (line) out.push(line);
  if (out.length <= max) return out;
  return [...out.slice(0, max - 1), truncate(out[max - 1] + " …", w)];
}

const shortDay = (s?: string) => {
  const d = dayOf(s);
  return Number.isNaN(d) ? undefined : new Date(d).toLocaleDateString(cfg().flares.locale, { month: "short", day: "numeric", year: "numeric" });
};

// "Oct 1, 2026 (40d ago)", "today", "in 3d".
function dayAge(s: string | undefined, now: number): string | undefined {
  const t = shortDay(s);
  if (!t) return s || undefined;
  const n = Math.round((midnight(now) - dayOf(s)) / DAY);
  return `${t} (${n === 0 ? "today" : n > 0 ? `${n}d ago` : `in ${-n}d`})`;
}

// The box has this many slots, whatever the item.
// (How many lines the box on screen gets is tasks.full_detail_lines, 13 by default: one per slot.)
export const DETAIL_LINES = 13;

// `label value` for one field; a blank one is "-".
export const field = (label: string, v: string | undefined, color: string = palette.text) =>
  paint(palette.muted, label + " ") + (v ? paint(color, v) : paint(palette.muted, "-"));

// Fields side by side on one line, each cut or padded to its own fixed slot
// so a short or long value never moves the next label.
function row(w: number, ...cells: [string, string | undefined, string?][]): string {
  const sep = "  ";
  const each = Math.floor((w - sep.length * (cells.length - 1)) / cells.length);
  return cells.map(([l, v, c]) => pad(field(l, v, c), each)).join(sep);
}

// The lines for `x`, always the same slots in the same order so the box
// never changes shape as the selection moves: head (key, status, type,
// priority), summary (2 lines), project and people, dates, resolution,
// labels and components, parent and sprint, comments, description (2 lines),
// the link. Missing values show as "-". With fewer than DETAIL_LINES lines
// (a short pane) the description goes first, then the lines at the end.
export function detailLines(x: Item, w: number, max: number, now = Date.now()): string[] {
  const p = projectOfItem(x);
  const sum = wrap(x.title, w - 8, 2).map((l, i) => (i ? "        " : paint(palette.muted, "summary ")) + paint(palette.text, l, true));
  while (sum.length < 2) sum.push("");
  const desc = x.description ? wrap(x.description, w - 12, 2) : ["-"];
  while (desc.length < 2) desc.push("");
  const comments = x.commentCount === undefined ? undefined
    : x.commentCount === 0 ? "0"
    : `${x.commentCount}` + (x.lastCommentBy || x.lastCommentAt ? ` · last ${[x.lastCommentBy, shortDay(x.lastCommentAt)].filter(Boolean).join(", ")}` : "");
  const head = paint(palette.accent, pad(x.id, 12), true) + row(w - 13, ["status", x.state, palette.info], ["type", x.type], ["priority", x.priority, palette.warning]);
  const body = {
    head: [truncate(head, w)],
    summary: sum,
    who: [row(w, ["project", p?.name ?? x.project, p?.color], ["assignee", x.assignee])],
    people: [row(w, ["reporter", x.reporter], ["creator", x.creator])],
    created: [row(w, ["created", dayAge(x.created, now)], ["updated", dayAge(x.updated, now)])],
    due: [row(w, ["due", dayAge(x.due, now)], ["resolution", x.resolution])],
    labels: [row(w, ["labels", x.labels?.join(", ")], ["components", x.components?.join(", ")])],
    parent: [row(w, ["parent", x.parent], ["sprint", x.sprint])],
    comments: [row(w, ["comments", comments])],
    desc: desc.map((l, i) => (i ? "            " : paint(palette.muted, "description ")) + paint(palette.muted, l)),
    url: [truncate(field("url", x.url, palette.info), w)],
  };
  const all = Object.values(body).flat();
  if (max >= all.length) return all;
  const lessDesc = Object.entries(body).filter(([k]) => k !== "desc").flatMap(([, v]) => v);
  return lessDesc.slice(0, max);
}
