// Pictures in terminal cells, by the Kitty graphics protocol (the Fleet pane's
// agent icons). A picture is sent once and named by an id; each cell that shows
// part of it then carries the placeholder character U+10EEEE, a row and a column
// mark, and the id as its foreground colour ("Unicode placeholders"). That is
// ordinary text to the rest of the program: it is measured, cut, coloured on a
// background and redrawn like any other, and the terminal paints the picture
// over it.

import { readFileSync } from "node:fs";

const ESC = "\x1b";
const PLACEHOLDER = "\u{10EEEE}";
// The first marks of the protocol's row/column table: mark n means row or column n.
const MARKS = ["\u0305", "\u030D", "\u030E", "\u0310", "\u0312", "\u033D", "\u033E", "\u033F"];
export const MAX_CELLS = MARKS.length;

// Send a PNG and name it `id` (1 to 16777215). The picture is only stored; the
// cells that show it come from placeholder().
export function transmit(id: number, png: Uint8Array, cells: number): string {
  const b64 = Buffer.from(png).toString("base64");
  let out = "";
  for (let i = 0; i < b64.length; i += 4096) {
    const more = i + 4096 < b64.length ? 1 : 0;
    const ctl = i === 0 ? `a=t,f=100,i=${id},q=2,m=${more}` : `m=${more}`;
    out += `${ESC}_G${ctl};${b64.slice(i, i + 4096)}${ESC}\\`;
  }
  // The place the picture covers: `cells` columns, one row.
  return out + `${ESC}_Ga=p,i=${id},U=1,c=${cells},r=1,q=2${ESC}\\`;
}

// `cells` cells that show picture `id`, as one run of one row.
export function placeholder(id: number, cells: number): string {
  const n = Math.max(1, Math.min(cells, MAX_CELLS));
  let out = `${ESC}[38;2;${(id >> 16) & 255};${(id >> 8) & 255};${id & 255}m`;
  for (let c = 0; c < n; c++) out += PLACEHOLDER + MARKS[0] + MARKS[c];
  return out + `${ESC}[39m`;
}

// The query a terminal that draws pictures answers with OK, followed by the
// answer to the device-attributes query that every terminal gives.
export const QUERY = `${ESC}_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA${ESC}\\${ESC}[c`;

export function loadPng(path: string): Uint8Array | undefined {
  try {
    const b = readFileSync(path);
    // A PNG starts with its eight-byte signature.
    return b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 ? b : undefined;
  } catch {
    return undefined;
  }
}
