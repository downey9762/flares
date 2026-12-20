import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLinks, obsidianUrl, openUrl } from "../src/lib/reportlink";

const file = (text: string) => {
  const f = join(mkdtempSync(join(tmpdir(), "flares-links-")), "report-links.json");
  writeFileSync(f, text);
  return f;
};

test("links: task id to path; anything else in the file is ignored; no file is no links", () => {
  const f = file(JSON.stringify({ a: "ATLAS/A note.md", b: "", c: 5, d: null, e: "  Programs/E.md " }));
  expect([...loadLinks(f)]).toEqual([["a", "ATLAS/A note.md"], ["e", "Programs/E.md"]]);
  expect(loadLinks(file("not json")).size).toBe(0);
  expect(loadLinks(file("[1,2]")).size).toBe(0);
  expect(loadLinks(join(tmpdir(), "flares-no-such-file.json")).size).toBe(0);
});

test("obsidian URL: vault and path percent-encoded, no .md", () => {
  expect(obsidianUrl("Notes", "Programs/Atlas/Needs/Plan 2026-11-11.md")).toBe(
    "obsidian://open?vault=Notes&file=Programs%2FAtlas%2FNeeds%2FPlan%202026-11-11",
  );
  expect(obsidianUrl("My Vault", "+ Inbox/2026-11-25 - Plan & Notes #1.md")).toBe(
    "obsidian://open?vault=My%20Vault&file=%2B%20Inbox%2F2026-11-25%20-%20Plan%20%26%20Notes%20%231",
  );
  expect(obsidianUrl("V", "a.MD")).toBe("obsidian://open?vault=V&file=a");
});

test("open: runs macOS open with the URL, reports success, a failing exit, and a spawn error", async () => {
  const calls: string[][] = [];
  expect(await openUrl("obsidian://x", async (a) => (calls.push(a), { code: 0, err: "" }))).toEqual({ ok: true, detail: "" });
  expect(calls).toEqual([["open", "obsidian://x"]]);
  expect(await openUrl("u", async () => ({ code: 1, err: "first\nThe application cannot be opened\n" }))).toEqual({ ok: false, detail: "The application cannot be opened" });
  expect(await openUrl("u", async () => ({ code: 3, err: "" }))).toEqual({ ok: false, detail: "open exited 3" });
  expect(await openUrl("u", async () => { throw new Error("no such file"); })).toEqual({ ok: false, detail: "no such file" });
});
