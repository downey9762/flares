import { expect, test } from "bun:test";
import { clampOffset, hint, maxOffset, reveal, stepFocus, validFocus } from "../src/lib/sections";
import { parseKeys, share } from "../src/lib/term";

test("offset never leaves the list: the last row ends at the window's bottom", () => {
  expect(maxOffset(36, 12)).toBe(24);
  expect(clampOffset(36, 12, 99)).toBe(24);
  expect(clampOffset(36, 12, -3)).toBe(0);
  expect(clampOffset(5, 12, 3)).toBe(0);
});

test("reveal moves the window only as far as the selection needs", () => {
  expect(reveal(36, 12, 0, 5)).toBe(0);
  expect(reveal(36, 12, 0, 12)).toBe(1);
  expect(reveal(36, 12, 10, 4)).toBe(4);
  expect(reveal(36, 12, 10, 21)).toBe(10);
  expect(reveal(36, 12, 0, 35)).toBe(24);
});

test("hint: the visible range of a longer list, nothing when all fit", () => {
  expect(hint(36, 13, 11)).toBe("12-24 of 36");
  expect(hint(36, 13, 99)).toBe("24-36 of 36");
  expect(hint(10, 13, 0)).toBe("");
  expect(hint(13, 13, 0)).toBe("");
});

test("tab steps through sections with items, wrapping both ways", () => {
  expect(stepFocus([3, 0, 5, 2], 0, 1)).toBe(2);
  expect(stepFocus([3, 0, 5, 2], 3, 1)).toBe(0);
  expect(stepFocus([3, 0, 5, 2], 0, -1)).toBe(3);
  expect(stepFocus([3, 0, 5, 2], 2, -1)).toBe(0);
  expect(stepFocus([0, 4], 1, 1)).toBe(1);
  expect(validFocus([0, 4], 0)).toBe(1);
  expect(validFocus([0, 0], 1)).toBe(0);
});

test("section heights depend on the counts, not on the scroll", () => {
  expect(share([2 + 40, 2 + 30], 24)).toEqual(share([2 + 40, 2 + 30], 24));
  expect(share([42, 32], 24)).toEqual([12, 12]);
});

test("tab and shift+tab arrive as keys", () => {
  expect(parseKeys("\t\x1b[Z")).toEqual(["tab", "shift+tab"]);
});
