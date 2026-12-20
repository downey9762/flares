// How the Flares pane takes typed text (the answer box and the deferral date).
// Pure; the pane (src/flares.ts) draws and the tests check.

// The keys that are not text: what Screen.onKey reports for them.
const NAMED = new Set(["up", "down", "left", "right", "tab", "shift+tab", "pageup", "pagedown", "home", "end", "enter", "escape", "ctrl+c"]);

// `text` after key `k`: a printable character is added; backspace (DEL or
// ^H) takes the last one off, ^U clears, ^W takes the last word. Anything
// else leaves it as it is. (Screen reports one UTF-16 unit a key, so the two
// halves of an emoji arrive as two keys and the text is whole again after
// the second; backspace drops the pair together.)
export function typeKey(text: string, k: string): string {
  if (NAMED.has(k) || k.length !== 1) return text;
  const c = k.charCodeAt(0);
  if (c === 0x7f || c === 0x08) return Array.from(text).slice(0, -1).join("");
  if (c === 0x15) return "";
  if (c === 0x17) return text.replace(/\S+\s*$|\s+$/, "");
  if (c < 0x20) return text;
  return text + k;
}

export const MAX_TEXT = 20000;

// Pasted text: line ends unified, other control characters dropped, tabs
// to spaces.
export function cleanPaste(s: string): string {
  return s.replace(/\r\n?/g, "\n").replace(/\t/g, "  ").replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "");
}

// The last `rows` lines of `text` wrapped to `w` cells, newlines kept, with
// the cursor after the last character: what the answer box shows.
export function inputLines(text: string, w: number, rows: number, cursor = "▏"): string[] {
  const out: string[] = [];
  for (const para of (text + cursor).split("\n")) {
    const chars = Array.from(para);
    if (chars.length === 0) out.push("");
    for (let i = 0; i < chars.length; i += Math.max(1, w)) out.push(chars.slice(i, i + Math.max(1, w)).join(""));
  }
  return out.slice(-Math.max(1, rows));
}
