import { expect, test } from "bun:test";
import { axisMarks, fmtDate, timeline } from "../src/lib/timeline";
import { statsDays } from "../src/lib/tokens";

test("dates read MMM DD", () => {
  expect(fmtDate(new Date(2026, 9, 5).getTime())).toBe("Oct 05");
  expect(fmtDate(new Date(2026, 10, 12).getTime())).toBe("Nov 12");
});

test("day axis labels are MMM DD", () => {
  const now = new Date(2026, 10, 10, 12).getTime();
  const tl = timeline(new Date(2026, 9, 12).getTime(), new Date(2026, 9, 12).getTime(), now);
  const { labels } = axisMarks(tl, 60);
  expect(labels.length).toBeGreaterThan(0);
  for (const l of labels) expect(l).toMatch(/^[A-Z][a-z]{2} \d{2}$/);
});

test("the chart covers the last 30 days unless a start date is set", () => {
  expect(statsDays(new Date(2026, 10, 10), "")).toBe(30);
  expect(statsDays(new Date(2026, 10, 10), "2026-10-01")).toBe(41);
});

const dayIdx = (tl: ReturnType<typeof timeline>, m: number, d: number) => tl.starts.indexOf(new Date(2026, m, d).getTime());

test("day marks sit on a fixed grid: weekly ones on Mondays, evenly spaced", () => {
  const now = new Date(2026, 10, 10, 12).getTime();
  const tl = timeline(new Date(2026, 9, 12).getTime(), new Date(2026, 9, 12).getTime(), now);
  const { marks, labels } = axisMarks(tl, 40);
  expect(labels).toEqual(["Oct 12", "Oct 19", "Oct 26", "Nov 02", "Nov 09"]);
  expect(marks.map((i) => new Date(tl.starts[i]).getDay())).toEqual([1, 1, 1, 1, 1]);
  expect(marks.map((i, k) => (k ? i - marks[k - 1] : 7))).toEqual([7, 7, 7, 7, 7]);
});

test("a mark keeps its date as the days go by", () => {
  const at = (day: number) => {
    const now = new Date(2026, 10, day, 12).getTime();
    const tl = timeline(new Date(2026, 9, day - 29).getTime(), new Date(2026, 9, day - 29).getTime(), now);
    return axisMarks(tl, 60).labels;
  };
  expect(at(10)).toContain("Nov 09");
  expect(at(11)).toContain("Nov 09");
  expect(at(12)).toContain("Nov 09");
});

test("interval comes from 1, 2, 3, 7, 14 days to fit the width", () => {
  const now = new Date(2026, 10, 10, 12).getTime();
  const tl = timeline(new Date(2026, 9, 12).getTime(), new Date(2026, 9, 12).getTime(), now);
  const gap = (cells: number) => {
    const { marks } = axisMarks(tl, cells);
    return marks.length > 1 ? marks[1] - marks[0] : Infinity;
  };
  expect(gap(300)).toBe(1);
  expect(gap(100)).toBe(3);
  expect(gap(40)).toBe(7);
  expect(gap(10)).toBe(14);
  expect(dayIdx(tl, 9, 12)).toBe(0);
});
