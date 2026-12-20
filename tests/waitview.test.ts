import { expect, test } from "bun:test";
import { cleanPaste, inputLines, typeKey } from "../src/lib/waitview";
import { Screen } from "../src/lib/term";

test("typing: characters append, backspace and ^U and ^W edit, named keys do nothing", () => {
  let t = "";
  for (const k of "hi there") t = typeKey(t, k);
  expect(t).toBe("hi there");
  expect(typeKey(t, "\x7f")).toBe("hi ther");
  expect(typeKey(t, "\x17")).toBe("hi ");
  expect(typeKey(t, "\x15")).toBe("");
  for (const k of ["up", "enter", "tab", "escape", "left", "\x01", "\x1b"]) expect(typeKey(t, k)).toBe(t);
  // an emoji arrives as two UTF-16 halves; backspace takes the pair
  let e = "";
  for (const k of "a😀".split("")) e = typeKey(e, k);
  expect(e).toBe("a😀");
  expect(typeKey(e, "\x7f")).toBe("a");
});

test("paste: line ends unified, control characters dropped", () => {
  expect(cleanPaste("a\r\nb\rc\td\x00e\x1b[31mf")).toBe("a\nb\nc  de[31mf");
});

test("the answer box shows the tail of the wrapped text with the cursor", () => {
  expect(inputLines("", 10, 3)).toEqual(["▏"]);
  expect(inputLines("abcdefghijkl", 10, 3)).toEqual(["abcdefghij", "kl▏"]);
  expect(inputLines("one\ntwo\nthree\nfour", 10, 2)).toEqual(["three", "four▏"]);
});

test("bracketed paste: one read, split across reads, and mixed with typing", () => {
  const s = new Screen() as any;
  const got: string[] = [];
  s.onPaste = (t: string) => got.push(t);
  expect(s.takePaste("ab\x1b[200~one\ntwo\x1b[201~cd")).toBe("abcd");
  expect(got).toEqual(["one\ntwo"]);
  expect(s.takePaste("x\x1b[200~par")).toBe("x");
  expect(s.takePaste("t 1 \x1b[2")).toBe("");
  expect(s.takePaste("01~y")).toBe("y");
  expect(got).toEqual(["one\ntwo", "part 1 "]); // the end marker split across reads is still found
});
