// Where flares looks. Override from the environment (see README).

import { homedir } from "node:os";
import { join } from "node:path";
import { pathOf } from "./config";
import { FLARES, FLARES_HOME } from "./home";

// Most of these are settings in flares.toml ([paths]), read when the program
// starts (a changed path needs a restart); an environment variable still wins
// (see src/lib/config.ts).
export { FLARES, FLARES_HOME };
const HOME = homedir();
export const STATE = join(FLARES_HOME, "state");
export const DATA = join(FLARES_HOME, "data");
export const CONFIG = join(FLARES_HOME, "config");
const P = (k: Parameters<typeof pathOf>[1]) => pathOf("paths", k);
// Where treehouse keeps task worktrees: sessions there are workers.
export const TREEHOUSE = P("treehouse");
export const CLAUDE_PROJECTS = join(process.env.CLAUDE_CONFIG_DIR || join(HOME, ".claude"), "projects");

// The project map (see projects.ts and README), and the project the pane shows,
// which its `p` key moves.
export const PROJECT_MAP = P("project_map");
export const SELECTION = P("project_selection");

// The pane's answer state: each item's Q-number, the captain's priority and
// deferral, recent results. Flares-owned; never Firstmate's records.
export const WAITING_STATE = P("waiting_state");

// The pane's report links: Firstmate's map of task id to the report note's
// vault-relative path (read only). The Obsidian vault is status.report_vault.
export const REPORT_LINKS = P("report_links");
