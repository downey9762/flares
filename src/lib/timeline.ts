// The Stats chart's time axis: it runs from the first usage record (no
// earlier than the 30-day window) to now, so a machine with six hours of
// history gets a six-hour chart, not a flat 30-day line. The bucket size
// follows the span: past a week it is a day (finer would chart the
// day/night swing, not the trend), otherwise the finest step that keeps the
// chart within MAX_POINTS: 5 min for a few hours, hourly for a few days.
// Buckets and axis marks sit on local clock boundaries (09:00, midnight).

import { SLOT } from "./tokens";

const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const MAX_POINTS = 72;
const MIN_SPAN = HOUR;
const BUCKETS = [5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 3 * HOUR];
const TIME_MARKS = [15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR];
// Day marks: a fixed set of intervals, on a fixed calendar grid (counted from
// a Monday, so 7 is every Monday and 14 every other one) rather than back from
// today, so a label stays on its date from one day to the next.
const DAY_MARKS = [1, 2, 3, 7, 14];
const MONDAY = 4; // epoch day 4 (1970-01-05) was a Monday
const epochDay = (t: number) => {
  const d = new Date(t);
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY);
};

export interface Timeline {
  starts: number[]; // start (ms) of each bucket, oldest first; the last holds now
  bucket: number; // nominal bucket length (ms)
  floor: (t: number) => number; // a time's bucket start
  span: string; // what the chart covers, e.g. "6h", "3d"
}

export function midnight(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// Bucket start for buckets of `b` ms counted from local midnight (whole days
// for b = DAY, so a 23h or 25h DST day is still one bucket).
function floorer(b: number): (t: number) => number {
  if (b >= DAY) return midnight;
  return (t) => {
    const m = midnight(t);
    return m + Math.floor((t - m) / b) * b;
  };
}

// `first`: the earliest record; `from`: the start of the window (the cap).
export function timeline(first: number | undefined, from: number, now = Date.now()): Timeline {
  const start = Math.max(from, Math.min(first ?? now, now - MIN_SPAN));
  const ms = now - start;
  const bucket = ms > 7 * DAY ? DAY : (BUCKETS.find((b) => ms / b <= MAX_POINTS) ?? DAY);
  const floor = floorer(Math.max(bucket, SLOT));
  const starts: number[] = [];
  for (let s = floor(start); s <= now; s = floor(s + bucket + (bucket >= DAY ? 2 * HOUR : 0))) starts.push(s);
  const span = ms < 48 * HOUR ? `${Math.ceil(ms / HOUR - 0.05)}h` : `${Math.ceil(ms / DAY - 0.05)}d`;
  return { starts, bucket, floor, span };
}

const two = (n: number) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// A date as MMM DD, e.g. "Oct 12".
export function fmtDate(t: number): string {
  const d = new Date(t);
  return `${MONTHS[d.getMonth()]} ${two(d.getDate())}`;
}

// Indices of the buckets to mark and label, and their labels, spaced at
// least `minCells` apart in a chart `cells` wide. Spans up to a day are
// marked on the clock (HH:MM); longer ones at midnights every 1, 2, 3, 7 or 14
// days on a fixed calendar grid (Mondays for 7), labelled MMM DD.
export function axisMarks(tl: Timeline, cells: number, minCells = 8): { marks: number[]; labels: string[] } {
  const { starts, bucket } = tl;
  const n = starts.length;
  const ms = Math.max(bucket, starts[n - 1] - starts[0]);
  const perMs = cells / ms;
  const marks: number[] = [];
  let label: (t: number) => string;
  if (ms <= DAY && bucket < DAY) {
    const every = TIME_MARKS.find((m) => m >= bucket && m % bucket === 0 && m * perMs >= minCells) ?? 12 * HOUR;
    const on = floorer(every);
    starts.forEach((s, i) => on(s) === s && marks.push(i));
    label = (t) => {
      const d = new Date(t);
      return `${two(d.getHours())}:${two(d.getMinutes())}`;
    };
  } else {
    const k = DAY_MARKS.find((d) => d * DAY * perMs >= minCells) ?? 14;
    starts.forEach((s, i) => midnight(s) === s && (epochDay(s) - MONDAY) % k === 0 && marks.push(i));
    label = (t) => {
      return fmtDate(t);
    };
  }
  return { marks, labels: marks.map((i) => label(starts[i])) };
}
