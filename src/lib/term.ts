// Terminal plumbing: alternate screen, raw keys, truecolor styling, ANSI-aware
// width/truncation, rounded boxes, and a line-diffing frame writer so an idle
// dashboard writes nothing.

import { QUERY } from "./cellimage";
import { loadedConfig, warningFor } from "./config";
import { PALETTE, refreshPalette } from "./theme";

const ESC = "\x1b";
const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b_[^\x1b]*\x1b\\/g;

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.slice(0, 6);
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export const fg = (c: string) => {
  const [r, g, b] = hexToRgb(c);
  return `${ESC}[38;2;${r};${g};${b}m`;
};
export const bg = (c: string) => {
  const [r, g, b] = hexToRgb(c);
  return `${ESC}[48;2;${r};${g};${b}m`;
};
export const RESET = `${ESC}[0m`;
export const BOLD = `${ESC}[1m`;
export const NOBOLD = `${ESC}[22m`;
export const ULINE = `${ESC}[4m`;
export const NOULINE = `${ESC}[24m`;

export const paint = (color: string, text: string, bold = false) =>
  `${fg(color)}${bold ? BOLD : ""}${text}${bold ? NOBOLD : ""}${RESET}`;

// An underlined, coloured run: how a link reads in a terminal.
export const link = (color: string, text: string) => `${fg(color)}${ULINE}${text}${NOULINE}${RESET}`;

// `s` on a background color, kept through the resets inside it.
export const onBg = (color: string, s: string) => bg(color) + s.replaceAll(RESET, RESET + bg(color)) + RESET;

export function stripAnsi(s: string) {
  return s.replace(ANSI_RE, "");
}

export function width(s: string) {
  return Bun.stringWidth(stripAnsi(s));
}

// Cut a styled string to `max` visible cells, keeping escape sequences intact
// and adding an ellipsis when something was dropped.
export function truncate(s: string, max: number, ellipsis = "…"): string {
  if (max <= 0) return "";
  if (width(s) <= max) return s;
  const target = max - Bun.stringWidth(ellipsis);
  let out = "";
  let used = 0;
  let i = 0;
  while (i < s.length) {
    ANSI_RE.lastIndex = i;
    const m = ANSI_RE.exec(s);
    if (m && m.index === i) {
      out += m[0];
      i += m[0].length;
      continue;
    }
    const ch = String.fromCodePoint(s.codePointAt(i)!);
    const w = Bun.stringWidth(ch);
    if (used + w > target) break;
    out += ch;
    used += w;
    i += ch.length;
  }
  return out + RESET + ellipsis;
}

export function pad(s: string, w: number) {
  const t = truncate(s, w);
  return t + " ".repeat(Math.max(0, w - width(t)));
}

export function padLeft(s: string, w: number) {
  const t = truncate(s, w);
  return " ".repeat(Math.max(0, w - width(t))) + t;
}

// A strip `n` cells wide of `ch` (a half block keeps it thin), its color
// running evenly through `stops`; or through the stretch of them from
// `from` to `to` (0 to 1), so strips side by side read as one.
export function gradient(stops: string[], n: number, ch: string, from = 0, to = 1): string {
  const rgb = stops.map(hexToRgb);
  let out = "";
  for (let x = 0; x < n; x++) {
    const t = (from + (n > 1 ? x / (n - 1) : 0) * (to - from)) * (rgb.length - 1);
    const i = Math.min(rgb.length - 2, Math.floor(t)), f = t - i;
    const [r, g, b] = rgb[i].map((c, k) => Math.round(c + (rgb[i + 1][k] - c) * f));
    out += `${ESC}[38;2;${r};${g};${b}m${ch}`;
  }
  return out + RESET;
}

// A rounded box `w` cells wide and `h` lines tall around `body`, with
// `foot` (already styled) set into the right of its bottom border.
export function box(title: string, w: number, h: number, body: string[], border: string, titleColor: string, foot = ""): string[] {
  const inner = w - 2;
  const label = title ? truncate(` ${title} `, inner - 2) : "";
  const lines = [paint(border, "╭─") + paint(titleColor, label, true) + paint(border, "─".repeat(Math.max(0, inner - 1 - width(label))) + "╮")];
  for (let i = 0; i < h - 2; i++) lines.push(paint(border, "│") + pad(" " + (body[i] ?? ""), inner) + paint(border, "│"));
  const tail = foot && width(foot) + 4 <= inner ? ` ${foot} ` + paint(border, "─") : "";
  lines.push(paint(border, "╰" + "─".repeat(inner - width(tail)) + tail + "╯"));
  return lines;
}

// Heights for boxes that each need `needs[i]` lines: at least 3 each, then
// the rest handed out a line at a time to those still short. Whatever is
// left once all fit goes to the last box, so the boxes fill `total`.
export function share(needs: number[], total: number): number[] {
  const got = needs.map(() => 3);
  let left = total - 3 * needs.length;
  while (left > 0) {
    const short = got.map((g, i) => i).filter((i) => got[i] < needs[i]);
    if (short.length === 0) break;
    for (const i of short) if (left > 0) got[i]++, left--;
  }
  if (left > 0) got[got.length - 1] += left;
  return got;
}

// Place column blocks side by side, each padded to its width.
export function columns(blocks: { lines: string[]; width: number }[], gap = 1): string[] {
  const h = Math.max(...blocks.map((b) => b.lines.length));
  const out: string[] = [];
  for (let i = 0; i < h; i++) out.push(blocks.map((b) => pad(b.lines[i] ?? "", b.width)).join(" ".repeat(gap)));
  return out;
}

export interface Mouse {
  kind: "move" | "press" | "release" | "wheel";
  x: number; // 1-based cell column
  y: number; // 1-based cell row
  button: number; // 0 left, 1 middle, 2 right; wheel: -1 up, 1 down
}

// SGR mouse reports (CSI < b ; x ; y M or m): the events in `data`, and the
// rest of it.
export function parseMouse(data: string): { events: Mouse[]; rest: string } {
  const events: Mouse[] = [];
  const rest = data.replace(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g, (_, b, x, y, end) => {
    const n = Number(b);
    const e = { x: Number(x), y: Number(y) };
    if (n & 64) events.push({ ...e, kind: "wheel", button: n & 1 ? 1 : -1 });
    else if (n & 32) events.push({ ...e, kind: "move", button: n & 3 });
    else events.push({ ...e, kind: end === "m" ? "release" : "press", button: n & 3 });
    return "";
  });
  return { events, rest };
}

// Focus reports (mode 1004): CSI I when the terminal gains focus, CSI O when it
// loses it. The reports in `data` in order (true: gained), and the rest of it.
export function parseFocus(data: string): { events: boolean[]; rest: string } {
  const events: boolean[] = [];
  const rest = data.replace(/\x1b\[([IO])/g, (_, c) => {
    events.push(c === "I");
    return "";
  });
  return { events, rest };
}

export function parseKeys(data: string): string[] {
  const keys: string[] = [];
  let i = 0;
  while (i < data.length) {
    const rest = data.slice(i);
    const seqs: [string, string][] = [
      ["\x1b[A", "up"], ["\x1b[B", "down"], ["\x1b[C", "right"], ["\x1b[D", "left"], ["\x1b[Z", "shift+tab"],
      ["\x1b[5~", "pageup"], ["\x1b[6~", "pagedown"], ["\x1b[H", "home"], ["\x1b[F", "end"], ["\x1b[1~", "home"], ["\x1b[4~", "end"],
      ["\x1bOH", "home"], ["\x1bOF", "end"],
    ];
    const hit = seqs.find(([s]) => rest.startsWith(s));
    if (hit) {
      keys.push(hit[1]);
      i += hit[0].length;
      continue;
    }
    // Swallow any other escape sequence (terminal replies).
    const m = /^\x1b(\[[0-9;?<>]*[ -\/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)|_[^\x1b]*\x1b\\)/.exec(rest);
    if (m) {
      i += m[0].length;
      continue;
    }
    const c = data[i];
    keys.push(c === "\r" || c === "\n" ? "enter" : c === "\x1b" ? "escape" : c === "\x03" ? "ctrl+c" : c === "\t" ? "tab" : c);
    i++;
  }
  return keys;
}

export class Screen {
  private prev: string[] = [];
  rows = process.stdout.rows || 24;
  cols = process.stdout.columns || 80;
  onResize: () => void = () => {};
  // Focus reports, once start({ focus: true }) asked for them: false when the
  // pane lost focus, true when it gained it.
  onFocus: (focused: boolean) => void = () => {};
  private focus = false;
  onKey: (k: string) => void = () => {};
  // Mouse reports, once start({ mouse: true }) asked for them.
  onMouse: (m: Mouse) => void = () => {};
  // Pasted text, once start({ paste: true }) asked for bracketed paste: the
  // text arrives whole, newlines and all, instead of as keys.
  onPaste: (text: string) => void = () => {};
  private mouse = false;
  private paste = false;
  private pasting?: string; // a paste begun in an earlier read, not yet ended
  // Cell size in pixels, from the terminal's answer to CSI 16 t.
  cellPx?: { w: number; h: number };
  onCellPx: () => void = () => {};

  // Whether the terminal draws pictures (Kitty graphics), once probeImages() has asked.
  private graphicsReply: ((ok: boolean) => void) | undefined;
  private graphicsOk = false;

  // Ask the terminal whether it draws pictures. Its answer arrives as input, so
  // it is taken out of the keys here; a terminal that never answers counts as no.
  probeImages(timeoutMs = 600): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        this.graphicsReply = undefined;
        resolve(ok);
      };
      this.graphicsOk = false;
      this.graphicsReply = done;
      setTimeout(() => this.graphicsReply === done && done(this.graphicsOk), timeoutMs);
      process.stdout.write(QUERY);
    });
  }

  private shownTitle = "";
  // The config table this pane answers to: a warning about it (a bad value in
  // flares.toml) replaces the last line, so it is seen in the pane it affects.
  section?: string;
  private seenConfig: object | undefined = loadedConfig();

  // Name the pane (OSC 2); Rex shows it in the pane header. Sent only when
  // it changes.
  title(t: string) {
    if (t === this.shownTitle) return;
    this.shownTitle = t;
    process.stdout.write(`${ESC}]2;${t}\x07`);
  }

  // title names the pane; without one, Rex labels it with the process name (bun).
  // With `mouse`, the terminal reports motion, clicks and the wheel (SGR),
  // and they are put back on exit.
  start(title?: string, opts: { mouse?: boolean; paste?: boolean; focus?: boolean } = {}) {
    this.focus = !!opts.focus;
    this.mouse = !!opts.mouse;
    this.paste = !!opts.paste;
    const stdin = process.stdin;
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    stdin.on("data", (d: string) => {
      // Answers to the picture probe: the graphics reply, then the device attributes.
      d = d.replace(/\x1b_G[^\x1b]*\x1b\\/g, (r) => {
        if (/;OK$/.test(r.slice(0, -2))) this.graphicsOk = true;
        return "";
      });
      d = d.replace(/\x1b\[\?[0-9;]*c/g, () => {
        this.graphicsReply?.(this.graphicsOk);
        return "";
      });
      if (!d) return;
      if (this.paste) d = this.takePaste(d);
      const keys = d.replace(/\x1b\[6;(\d+);(\d+)t/g, (_, h, w) => {
        this.cellPx = { w: Number(w), h: Number(h) };
        this.onCellPx();
        return "";
      });
      const f = this.focus ? parseFocus(keys) : { events: [], rest: keys };
      f.events.forEach((e) => this.onFocus(e));
      const m = parseMouse(f.rest);
      m.events.forEach((e) => this.onMouse(e));
      parseKeys(m.rest).forEach((k) => this.onKey(k));
    });
    process.stdout.on("resize", () => {
      this.rows = process.stdout.rows;
      this.cols = process.stdout.columns;
      this.prev = [];
      process.stdout.write(`${ESC}[2J${ESC}[16t`);
      this.onResize();
    });
    if (title) this.title(title);
    process.stdout.write(`${ESC}[?1049h${ESC}[?25l${this.mouse ? `${ESC}[?1003h${ESC}[?1006h` : ""}${this.paste ? `${ESC}[?2004h` : ""}${this.focus ? `${ESC}[?1004h` : ""}${ESC}[2J${ESC}[16t`);
    process.on("exit", () => {
      process.stdout.write(`${this.focus ? `${ESC}[?1004l` : ""}${this.paste ? `${ESC}[?2004l` : ""}${this.mouse ? `${ESC}[?1006l${ESC}[?1003l` : ""}${RESET}${ESC}[?25h${ESC}[?1049l`);
      if (this.shownTitle) this.title("");
    });
    // A changed flares.toml: repaint everything (the colours may have changed)
    // and let the pane draw again with the new values.
    const watch = setInterval(() => {
      const now = loadedConfig();
      if (now === this.seenConfig) return;
      this.seenConfig = now;
      refreshPalette();
      this.prev = [];
      process.stdout.write(`${ESC}[2J`);
      this.onResize();
    }, 1000);
    watch.unref();
    process.on("SIGTERM", () => process.exit(0));
    process.on("SIGHUP", () => process.exit(0));
  }

  // Pull bracketed pastes (ESC[200~ text ESC[201~) out of `d`, handing each to
  // onPaste, and return the rest. A paste can span reads: the text so far is
  // kept until its end arrives.
  private takePaste(d: string): string {
    const START = `${ESC}[200~`, END = `${ESC}[201~`;
    let rest = "";
    while (d) {
      if (this.pasting !== undefined) {
        const joined = this.pasting + d; // the end marker may itself be split across reads
        const e = joined.indexOf(END);
        if (e < 0) {
          this.pasting = joined;
          return rest;
        }
        this.pasting = undefined;
        d = joined.slice(e + END.length);
        this.onPaste(joined.slice(0, e));
      } else {
        const b = d.indexOf(START);
        if (b < 0) return rest + d;
        rest += d.slice(0, b);
        d = d.slice(b + START.length);
        this.pasting = "";
      }
    }
    return rest;
  }

  // Write only the lines that changed since the last frame.
  draw(lines: string[]) {
    if (refreshPalette()) this.prev = [];
    const warn = this.section ? warningFor(this.section) : undefined;
    if (warn && this.rows >= 2) {
      lines = [...lines];
      lines[this.rows - 1] = truncate(paint(PALETTE.warning, warn), this.cols);
    }
    const out: string[] = [];
    for (let y = 0; y < this.rows; y++) {
      const line = pad(lines[y] ?? "", this.cols) + RESET;
      if (this.prev[y] !== line) out.push(`${ESC}[${y + 1};1H${line}`);
      this.prev[y] = line;
    }
    if (out.length) process.stdout.write(out.join(""));
  }
}
