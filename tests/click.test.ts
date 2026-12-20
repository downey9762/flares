import { expect, test } from "bun:test";
import { clickGate } from "../src/lib/click";

test("a left press opens; its release does not", () => {
  const g = clickGate(400);
  expect(g("press", 0, 1000)).toBe(true);
  expect(g("release", 0, 1050)).toBe(false);
});

test("rapid repeat presses are dropped, later ones accepted", () => {
  const g = clickGate(400);
  expect(g("press", 0, 1000)).toBe(true);
  expect(g("press", 0, 1200)).toBe(false);
  expect(g("press", 0, 1500)).toBe(true);
});

test("other buttons, moves and wheel never open", () => {
  const g = clickGate(400);
  expect(g("press", 2, 0)).toBe(false);
  expect(g("press", 1, 0)).toBe(false);
  expect(g("move", 0, 0)).toBe(false);
  expect(g("wheel", 1, 0)).toBe(false);
});
