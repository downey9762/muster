// Every tunable of the cockpit, in one place: its table (a pane, or `cockpit`
// for what the panes share), its name, its default, and a one-line meaning.
// This is the schema src/lib/config.ts loads muster.toml against, and what
// `bin/config example` prints as muster.example.toml (a test keeps that file
// in step). A value is read as `cfg().<table>.<key>`.
//
// THE RULE: a new behaviour that has a number, a name, a path, a colour or a
// key in it adds its parameter HERE (and so to muster.example.toml, which is
// generated from this), reads it through cfg(), and adds a test that a changed
// value takes effect. tests/config.test.ts fails on a parameter nothing reads.

export type Kind = "int" | "number" | "bool" | "string" | "path" | "enum" | "color" | "list";

export interface Spec<T> {
  kind: Kind;
  def: T;
  doc: string;
  env?: string; // an environment variable that overrides the file (kept from before the file existed)
  min?: number;
  max?: number;
  options?: readonly string[]; // enum: the allowed values; list: the allowed items (when it has a closed set)
  items?: "string" | "color"; // list: what each item is
}

type Opts = { env?: string; min?: number; max?: number };
const int = (def: number, doc: string, o: Opts = {}): Spec<number> => ({ kind: "int", def, doc, ...o });
const num = (def: number, doc: string, o: Opts = {}): Spec<number> => ({ kind: "number", def, doc, ...o });
const bool = (def: boolean, doc: string): Spec<boolean> => ({ kind: "bool", def, doc });
const str = (def: string, doc: string, o: { env?: string } = {}): Spec<string> => ({ kind: "string", def, doc, ...o });
// A file path; `{home}` is the Firstmate home, `~` the user's home.
const path = (def: string, doc: string, o: { env?: string } = {}): Spec<string> => ({ kind: "path", def, doc, ...o });
const oneOf = <T extends string>(def: T, options: readonly T[], doc: string, o: { env?: string } = {}): Spec<T> => ({ kind: "enum", def, doc, options, ...o });
const color = (def: string, doc: string): Spec<string> => ({ kind: "color", def, doc });
const list = (def: string[], doc: string, o: { options?: readonly string[]; items?: "string" | "color"; min?: number } = {}): Spec<string[]> => ({ kind: "list", def, doc, ...o });

// The palette's role names, for settings that pick a colour by role.
export const ROLES = ["accent", "text", "muted", "border", "grid", "active", "success", "warning", "error", "info"] as const;
export type Role = (typeof ROLES)[number];

// The parts of a Fleet row, and what the first mate's and a second mate's rows show by default.
const ROW_PARTS = ["state_icon", "branch", "agent_icon", "name", "model", "state_word"];
const MATE_ROW = ["state_icon", "branch", "agent_icon", "name", "model", "state_word", "state_icon"];

export const SPEC = {
  // ---- what the panes share ----
  cockpit: {
    refresh_ms: int(5000, "How often Stats, Second mates and Agents look again at Firstmate, Rex and the usage logs (ms).", { env: "COCKPIT_REFRESH_MS", min: 500 }),
    tokens_refresh_ms: int(30000, "How often the Claude usage logs are re-read for the token figures (ms).", { env: "COCKPIT_TOKENS_REFRESH_MS", min: 1000 }),
    selection_poll_ms: int(500, "How soon a pane follows a project picked in another pane (ms).", { min: 100 }),
    click_gap_ms: int(400, "Clicks closer together than this count as one (ms).", { min: 0 }),
    reload_check_ms: int(1000, "How often a running pane checks whether muster.toml changed (ms); 0 checks on every draw.", { min: 0 }),
  },

  // ---- keys that are constants (a list gives several keys for one action) ----
  keys: {
    quit: list(["q"], "Quit a pane (ctrl+c always quits as well)."),
    refresh: list(["r"], "Refresh a pane now."),
    move_down: list(["j", "down"], "Move the selection down."),
    move_up: list(["k", "up"], "Move the selection up."),
    fleet_focus: list(["enter"], "Fleet pane: go to the selected agent's tab in Rex (a click on its row does too)."),
    fleet_rename: list(["n"], "Fleet pane: give the selected agent a name of your own (enter saves, esc cancels; a blank name puts the original back)."),
  },

  // ---- colours ----
  theme: {
    accent: color("#a277ff", "Panel titles and the selected row (Aura purple)."),
    text: color("#edecee", "Ordinary text."),
    muted: color("#6d6d6d", "Quiet text."),
    border: color("#616161", "Panel borders and the selected row's background."),
    grid: color("#2d2d2d", "Chart grid lines."),
    active: color("#9dff65", "Working sessions (green)."),
    success: color("#61ffca", "Good news (cyan)."),
    warning: color("#ffca85", "Warnings (orange)."),
    error: color("#ff6767", "Errors (red)."),
    info: color("#82e2ff", "Counts, model names and links (blue)."),
    series: list(["#a277ff", "#f694ff", "#61ffca", "#ffca85", "#9dff65", "#82e2ff", "#ff6767", "#edecee"], "Chart and project colours, in order.", { items: "color", min: 2 }),
    gradient: list(["#a277ff", "#82e2ff", "#f694ff", "#61ffca"], "The strips above and below the panels.", { items: "color", min: 2 }),
  },

  // ---- where things are (a change needs a pane restart) ----
  paths: {
    project_map: path("{home}/config/project-map", "The project map.", { env: "COS_PROJECT_MAP" }),
    project_selection: path("{home}/data/cockpit/project", "Where the selected project is kept.", { env: "COS_PROJECT_SELECTION" }),
    fleet_order: path("{home}/data/cockpit/fleet-order.json", "The order the Fleet pane's owners and workers were dragged into, and the names given them.", { env: "COS_FLEET_ORDER" }),
    fleet_focus: path("{home}/data/cockpit/fleet-focus", "The agent the captain last went to from any Fleet pane, so every Fleet pane highlights it.", { env: "COS_FLEET_FOCUS" }),
    treehouse: path("~/.treehouse", "Where task worktrees live: sessions there are workers."),
  },

  // ---- Stats (the Usage widget) ----
  stats: {
    since: str("", "First day of the chart, YYYY-MM-DD; empty is the last 30 days.", { env: "COS_STATS_SINCE" }),
    default_days: int(30, "Days the chart covers when `since` is empty.", { min: 2, max: 366 }),
  },

  // ---- Fleet (the side pane in the chief-of-staff session) ----
  fleet: {
    refresh_ms: int(3000, "How often the pane looks again at Rex (ms).", { env: "COCKPIT_FLEET_REFRESH_MS", min: 500 }),
    first_session: str("chief-of-staff", "The Rex session the first mate runs in; every other session with an agent in it is a second mate's."),
    worker_prefix: str("fm-", "Block labels starting with this are Firstmate's workers (its Rex backend labels each worker's tab fm-<home>-<hash>-<task>)."),
    done_from_ledger: bool(true, "Show a worker as done when Firstmate's latest status for its task is done and the agent is not busy (Rex alone cannot tell idle from done)."),
    show_hints: bool(true, "Show the keys in the pane's bottom border."),
    timeout_ms: int(4000, "Longest one Rex call may take (ms).", { min: 500 }),
    parallel: int(8, "Rex calls made at once.", { min: 1, max: 32 }),
    // what a row shows, and where: tokens left to right; the name takes the spare width (a model next to it
    // goes when there is no room), what follows is at the right edge
    first_mate_row: list(MATE_ROW, "What the first mate's row shows, left to right, from: state_icon, branch (its star), agent_icon, name, model (with the effort), state_word. A part can be listed twice (the state icon on both sides). The name takes the spare width, a model right after it is dropped first when the pane is narrow; what comes after them sits at the right edge, dropped from the end when it does not fit.", { options: ROW_PARTS }),
    mate_row: list(MATE_ROW, "What a second mate's row shows (same parts as first_mate_row; branch is its diamond).", { options: ROW_PARTS }),
    worker_row: list(["branch", "agent_icon", "name", "model", "state_icon"], "What a worker's row shows, left to right (same parts; branch is its tree branch). Add state_word to write the state out.", { options: ROW_PARTS }),
    state_icons: list(["⠿", "◌", "▲", "✓", "✗", "■", "?"], "The state icons, in the order: working, idle, waiting, done, error, exited, unknown."),
    state_words: list(["working", "idle", "waiting", "done", "error", "exited", "unknown"], "The state words, in the same order as state_icons."),
    state_colors: list(["active", "muted", "warning", "success", "error", "muted", "muted"], "The theme colour of each state, in the same order as state_icons.", { options: ROLES }),
    tool_icons: list(["claude=✻", "codex=◈"], "The icon of each agent program, as program=icon; a program not listed has none."),
    tool_colors: list(["claude=warning", "codex=#ffffff"], "The colour of each agent program's icon, as program=colour: a theme colour name or a #rrggbb value."),
    icon_mode: oneOf("text", ["text", "kitty", "auto"], "How an agent icon is drawn: text is the character from tool_icons; kitty draws the picture from tool_images in the terminal (Kitty graphics, Unicode placeholders); auto draws pictures where the terminal says it can. A program with no picture keeps its character."),
    tool_images: list(["claude=assets/icons/claude.png", "codex=assets/icons/codex.png"], "The picture of each agent program, as program=PNG file (a relative path is from the muster folder); used when icon_mode draws pictures."),
    icon_cells: int(1, "How many cells wide an agent picture is, and so its size: 1 is the size of a character, 2 twice that (a cell is about twice as tall as wide, so the picture is fitted into the width and keeps its shape).", { min: 1, max: 8 }),
    first_mate_mark: str("★", "The first mate's marker."),
    mate_mark: str("◆", "A second mate's marker."),
    first_mate_color: color("#a277ff", "The first mate's marker and name (Aura purple)."),
    mate_color: color("#82e2ff", "A second mate's marker and name (blue)."),
    branch_mid: str("├", "The tree branch of a worker that has another below it."),
    branch_last: str("└", "The tree branch of an owner's last worker."),
    branch_pipe: str("│", "The tree line that runs past a worker's model line to its branch (fleet.model_position = above)."),
    worker_indent: str(" ", "What goes before a worker's tree branch (its nesting)."),
    branch_color: color("#6d6d6d", "The tree branches."),
    name_color: color("#ffffff", "A worker's name (pure white, bold)."),
    model_color: color("#484848", "An agent's model and effort text: dark, so the name stands out against it."),
    dim_workers: bool(false, "Grey the workers (name and state icon, except when they need the captain) so the mates stand out more."),
    model_style: oneOf("short", ["short", "pretty", "raw"], "How a model is written: short is sonnet-5.5, pretty Sonnet 5.5, raw claude-sonnet-5-5."),
    show_effort: bool(true, "Write the effort after the model, where Firstmate recorded one."),
    model_position: oneOf("inline", ["inline", "above"], "Where a row's agent icon and model (with the effort) are written: inline on the agent's line, the icon before the name and the model after it as the row lists them; or above, on a line of their own over the name (fleet.align_models then has nothing to line up)."),
    mate_label_width: int(24, "Widest mate name before it is cut with an ellipsis (cells).", { min: 6 }),
    worker_label_width: int(40, "Widest worker name before it is cut with an ellipsis (cells).", { min: 6 }),
    selection_color: color("#616161", "The selected row's background."),
    drop_color: color("#a277ff", "The line that shows where a dragged row will land."),
    title: str("◈ Fleet", "The pane's box title."),
    show_summary: bool(true, "The count line above the tree."),
    show_detail: bool(true, "The line under the tree: what the selected agent last said it was doing, and what a click did."),
    hover_select: bool(false, "Moving the pointer over a row selects it (j/k and a click select either way). Off, the pointer only selects what it presses or drags."),
    align_agent_icons: bool(true, "Line the agent icons up in one column down the pane, across mates and workers: the parts before the icon are padded to the widest."),
    align_models: bool(true, "Line the model text up in one column down the pane (a model that would not fit there follows its name instead)."),
    debug_mouse: bool(false, "Log every mouse report the Fleet pane gets to fleet-mouse.log beside paths.fleet_order, to find out what the app sends."),
  },

  // ---- reacting to events instead of waiting for a timer ----
  live: {
    rex_events: bool(true, "Follow Rex's live event stream (tabs and panes opened and closed, labels, the tab in front) and look at Rex again the moment one arrives. The timers (fleet.refresh_ms) stay as the fallback while the stream is down, and still carry what the stream does not: what an agent is doing (working, idle) is not an event."),
    watch_files: bool(true, "Watch the shared selection file (paths.fleet_focus) and Firstmate's task records (state/*.status, *.meta, the fleet ledger) and react when one changes. cockpit.selection_poll_ms stays as the fallback, slowed to live.safety_poll_ms while the watch works."),
    debounce_ms: int(150, "After an event, how long to wait for more before looking again, so a burst of them is one look (ms).", { min: 0 }),
    reconnect_ms: int(2000, "How soon to try the event stream again after it drops or cannot start (ms).", { min: 500 }),
    safety_poll_ms: int(15000, "How often the selection file is still checked on a timer while its watch works, in case the watch missed a change (ms).", { min: 1000 }),
  },

  // ---- where `cos-up` and `status-up` put panes (read by rex/cos.lua when an action runs; a live layout is never resized by this) ----
  layout: {
    fleet_session: str("chief-of-staff", "muster-up: the Rex session the Fleet pane is added to."),
    fleet_share: num(0.28, "muster-up: the new Fleet pane's share of the width of the pane it is split from.", { min: 0.05, max: 0.95 }),
  },
} as const;

export type SpecTable = typeof SPEC;
type ValueOf<S> = S extends Spec<infer T> ? T : never;
export type Config = { [S in keyof SpecTable]: { [K in keyof SpecTable[S]]: ValueOf<SpecTable[S][K]> } };
