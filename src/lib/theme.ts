// Aura, the colour theme (its values are those of
// the Aura theme). Dark only. Dashboards draw
// on the terminal's own background; Aura's panel background is #15141b and
// its page background #0f0f0f, for anything that paints its own.
//
// Roles follow Aura's theme mapping: purple primary, pink secondary, cyan
// success, orange warning, red error; blue is used for counts and model names
// as in the screenshot, green for live work.
//
// Panel borders are brighter than Aura's darkBorder (#2d2d2d), which is only
// 1.4:1 against #0f0f0f and against Rex's Merino Dark background (#0d1117)
// and all but vanishes. #616161 is 3.1:1 on both (WCAG's 3:1 for UI
// components), still below muted text (#6d6d6d, 3.7:1). darkBorder stays for
// chart grid lines, which should sit back.

import { cfg } from "./config";

export interface Palette {
  name: string;
  accent: string; // panel titles, header
  text: string;
  muted: string;
  border: string; // panel borders
  grid: string; // chart grid lines
  active: string; // working sessions
  success: string;
  warning: string;
  error: string;
  info: string;
  series: string[];
  gradient: string[]; // stops of the strips above and below the panels
}

// The colours are settings ([theme] in flares.toml; these are the defaults,
// kept in src/lib/configspec.ts). PALETTE is one object whose fields are
// refreshed in place when the file changes, so a pane that reads
// `palette.accent` when it draws follows an edit without a restart.
export const PALETTE: Palette = {
  name: "aura",
  accent: "", text: "", muted: "", border: "", grid: "", active: "", success: "", warning: "", error: "", info: "",
  series: [], gradient: [],
};

let seen: object | undefined;
export function refreshPalette(): boolean {
  const t = cfg().theme;
  if (t === seen) return false;
  seen = t;
  Object.assign(PALETTE, { ...t, series: [...t.series], gradient: [...t.gradient] });
  return true;
}
refreshPalette();

// A palette role's colour, by name (the roles in configspec ROLES).
export const roleColor = (role: string): string => (PALETTE as unknown as Record<string, string>)[role] ?? PALETTE.muted;
