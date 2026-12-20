// Where muster looks. Most of these are settings in muster.toml ([paths]), read
// when the program starts (a changed path needs a restart); an environment
// variable that predates the file still wins (see src/lib/config.ts).

import { homedir } from "node:os";
import { join } from "node:path";
import { pathOf } from "./config";
import { COCKPIT, COS_HOME } from "./home";

export { COCKPIT, COS_HOME };
const HOME = homedir();
export const STATE = join(COS_HOME, "state");
export const DATA = join(COS_HOME, "data");
export const CONFIG = join(COS_HOME, "config");
const P = (k: Parameters<typeof pathOf>[1]) => pathOf("paths", k);
// Where treehouse keeps task worktrees: sessions there are workers.
export const TREEHOUSE = P("treehouse");
export const CLAUDE_PROJECTS = join(process.env.CLAUDE_CONFIG_DIR || join(HOME, ".claude"), "projects");

// The project map (see projects.ts), and the project selection.
export const PROJECT_MAP = P("project_map");
export const SELECTION = P("project_selection");

// The Fleet pane's own state: the order and names the captain gives, and the
// agent last gone to. Owned by muster; never Firstmate's records.
export const FLEET_ORDER = P("fleet_order");
export const FLEET_FOCUS = P("fleet_focus");
