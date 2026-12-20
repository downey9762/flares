// Guards a click-to-open: only a left press counts (the release that follows
// is ignored) and repeats within `ms` (flares.click_gap_ms) of the last accepted click are dropped.
import { cfg } from "./config";

export function clickGate(ms = cfg().flares.click_gap_ms) {
  let last = -Infinity;
  return (kind: string, button: number, now: number): boolean => {
    if (kind !== "press" || button !== 0) return false;
    if (now - last < ms) return false;
    last = now;
    return true;
  };
}
