import { expect, test } from "bun:test";
import { holdsIn } from "../src/lib/waiting";

const enc = (s: string) => "fm-hold-v1:" + Buffer.from(s).toString("base64");

test("captain holds: title without the trailing (key: value) and (since …) groups, decoded reason, hold-until", () => {
  const text = [
    `- [ ] atlas-codr - Decide the design review questions (repo: atlas) (kind: docs) (since 2026-11-03) (hold: ${enc("Two (A or B) drafted\nPick one")}) (hold-kind: captain)`,
    "- [ ] atlas-tier - Pick the tier (repo: atlas) (since 2026-11-04) (hold: undecided) (hold-kind: captain) (hold-until: 2026-12-20)",
    "- [ ] other - Not held for the captain (hold: x) (hold-kind: external)",
    "- [x] done-one - Finished (hold-kind: captain)",
    "- [ ] bare - A held row with nothing else (hold-kind: captain)",
  ].join("\n");
  const [a, b, c] = holdsIn(text);
  expect(holdsIn(text).length).toBe(3);
  expect(a).toMatchObject({ kind: "hold", task: "atlas-codr", repo: "atlas", title: "Decide the design review questions", reason: "Two (A or B) drafted Pick one", until: undefined });
  expect(a.text).toBe("Decide the design review questions: Two (A or B) drafted Pick one");
  expect(b).toMatchObject({ task: "atlas-tier", title: "Pick the tier", reason: "undecided", until: "2026-12-20" });
  expect(c).toMatchObject({ task: "bare", project: "bare", title: "A held row with nothing else", text: "A held row with nothing else" });
});
