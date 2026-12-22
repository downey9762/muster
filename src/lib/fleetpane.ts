// The Fleet pane's model and drawing: Rex's sessions, tabs and panes turned
// into the Herdr side panel's shape, each owner (the first mate, then each
// second mate) with its workers nested beneath and a state beside each.
//
// Nothing here is declared by an agent. It is all read from what exists:
//
//   Rex tree         sessions, tabs and panes with their labels. The session
//                    the first mate runs in (fleet.first_session) is the first
//                    mate's; any other session with an agent in it is a second
//                    mate's. A pane Firstmate's Rex backend opened for a worker
//                    is labelled fm-<home>-<hash>-<task> (<home> is firstmate,
//                    or 2ndmate-<id> for a second mate's); a second mate's own
//                    pane is the one whose task is its id. Any other pane an
//                    agent reports from is an owner (the first one in a session).
//   Program status   what each agent reports to its pane (OSC 7501, read through
//                    Rex): working, idle, or blocked on a prompt.
//   Fleet ledger     Firstmate's latest status line of a task: done, or asking
//                    for a decision. Rex cannot tell an idle agent from a
//                    finished one, so this is the only place `done` comes from.
//
// A session with no agent in it (the dashboards, a shell) is not listed.

import { cfg, SPEC } from "./config";
import { foldStatus } from "./waiting";
import type { Probe, TreeBlock, WorkState } from "./rex";
import { loadPng, placeholder, transmit } from "./cellimage";
import { COCKPIT } from "./home";
import { isAbsolute, join } from "node:path";
import { onBg, pad, paint, truncate, width } from "./term";
import { prettyModel } from "./tokens";
import { PALETTE as palette } from "./theme";
const PALETTE = palette;

export type FleetState = WorkState | "done";

export interface Member {
  name: string;
  alias?: string; // the name the captain gave it, shown in place of `name`
  tool?: string; // the agent program: claude, codex...
  model?: string; // as Firstmate recorded it (state/<id>.meta), when it did
  effort?: string;
  state: FleetState;
  msg?: string;
  task?: string; // the Firstmate task id, for a worker Firstmate opened
  home?: string; // whose records name it: a second mate's id for its workers, unset for the main home (the first mate's workers and every mate's own task)
  where?: { sessionId: string; windowId: string; blockId: string }; // absent: the pane is gone
}

export interface Owner extends Member {
  kind: "firstmate" | "secondmate";
  workers: Member[];
}

export type Seen = TreeBlock & Probe;

export interface Parsed {
  home: "firstmate" | "secondmate";
  mate?: string; // the second mate's id
  task: string;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// fm-firstmate-<hash>-<task>, fm-2ndmate-<id>-<hash>-<task>; undefined for any other label.
export function parseLabel(label: string, prefix = cfg().fleet.worker_prefix): Parsed | undefined {
  const m = new RegExp(`^${escape(prefix)}(?:(firstmate)|2ndmate-(.+?))-[0-9a-f]{8}-(.+)$`).exec(label);
  if (!m) return undefined;
  return m[1] ? { home: "firstmate", task: m[3] } : { home: "secondmate", mate: m[2], task: m[3] };
}

// A session's label with Firstmate's decoration cut off: 2ndmate-<id>-<hash8>.
function plainSession(label: string): string {
  return label.replace(/^2ndmate-/, "").replace(/-[0-9a-f]{8}$/, "") || label;
}

// "claude-code" is claude, "codex-cli" codex; anything else as it reports.
export function toolOf(app: string | undefined): string | undefined {
  if (!app) return undefined;
  const a = app.toLowerCase();
  return /claude/.test(a) ? "claude" : /codex/.test(a) ? "codex" : a.replace(/[-_]?(cli|code)$/, "") || a;
}

// What Firstmate's records of a task are filed under: the task, and the home that
// keeps them, since two homes can each have a task of the same name.
export const recordKey = (m: Pick<Member, "task" | "home">): string | undefined => (m.task ? (m.home ? `${m.home}/${m.task}` : m.task) : undefined);

const member = (b: Seen, name: string, task?: string, home?: string): Member => ({
  tool: toolOf(b.app),
  name,
  state: b.state,
  msg: b.msg,
  task,
  home: home || undefined,
  where: { sessionId: b.sessionId, windowId: b.windowId, blockId: b.blockId },
});

// The fleet in Rex: owners first mate first, then second mates by name, each
// with its workers in tab order.
export function buildFleet(blocks: Seen[], firstSession = cfg().fleet.first_session, prefix = cfg().fleet.worker_prefix): Owner[] {
  const sessions = new Map<string, Seen[]>();
  for (const b of blocks) {
    const list = sessions.get(b.sessionId);
    if (list) list.push(b);
    else sessions.set(b.sessionId, [b]);
  }
  const owners: Owner[] = [];
  for (const list of sessions.values()) {
    const first = list[0].sessionLabel === firstSession;
    // A pane is an agent's when one reports to it; a worker's pane is listed
    // even when its agent has quit (it shows as exited), by its label.
    const agents = list.filter((b) => b.agent || parseLabel(b.blockLabel, prefix));
    if (agents.length === 0 && !first) continue;
    const parsed = (b: Seen) => parseLabel(b.blockLabel, prefix);
    const isOwner = (b: Seen) => {
      const p = parsed(b);
      if (!p) return b.agent;
      return p.home === "secondmate" && p.task === p.mate && !first;
    };
    const own = agents.find(isOwner);
    const rest = agents.filter((b) => b !== own);
    const workers = rest.map((b) => {
      const p = parsed(b);
      return member(b, p?.task ?? (b.windowLabel || b.blockLabel), p?.task, p?.mate);
    });
    const label = plainSession(list[0].sessionLabel);
    const p = own && parsed(own);
    const name = first ? "first mate" : p?.mate ?? (own?.windowLabel || label);
    const base: Omit<Owner, "workers"> = own
      ? { ...member(own, name, p?.task), kind: first ? "firstmate" : "secondmate" }
      : { name, state: "exited", kind: first ? "firstmate" : "secondmate" };
    owners.push({ ...base, workers });
  }
  return owners.sort((a, b) => (a.kind === "firstmate" ? -1 : 0) - (b.kind === "firstmate" ? -1 : 0) || a.name.localeCompare(b.name));
}

// Firstmate's latest status of each task: done, or one that asks for the
// captain. A worker Rex shows as idle (or exited) is done when Firstmate says so;
// a worker whose latest status asks for a decision is blocked on it even while idle.
const ASKING = new Set(["needs-decision", "blocked", "captain-held"]);

// A Firstmate status file (state/<task>.status): one line per report,
// `<state> [key=…] [at=…]: <text>`. The task's state is the last line's first word.
export function lastState(text: string): string | undefined {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  return /^([a-z][a-z-]*)\b/.exec(lines[lines.length - 1] ?? "")?.[1];
}

export function overlay(state: FleetState, ledger: string | null | undefined): FleetState {
  if (state === "blocked" || state === "error") return state;
  if (ledger && ASKING.has(ledger)) return "blocked"; // its last word is a question, whatever the pane looks like
  if (state === "working") return state;
  if (ledger === "done") return "done";
  return state;
}

// A task's state from its status log: it is still asking while any of its keyed
// asks is open, whatever it said last (a worker that went back to work with a
// decision unanswered is still waiting on it); otherwise the last word.
export function taskState(log: string, kind = "ship"): string | undefined {
  return foldStatus(log, kind).open.size > 0 ? "needs-decision" : lastState(log);
}

// `ledger` is by recordKey: the task, in the home that keeps its records.
export function applyLedger(owners: Owner[], ledger: Map<string, string | null>): Owner[] {
  return owners.map((o) => ({
    ...o,
    workers: o.workers.map((w) => (w.task ? { ...w, state: overlay(w.state, ledger.get(recordKey(w)!)) } : w)),
  }));
}

// ---- the order the captain dragged things into ----

// Group -> member keys in the order wanted. The owners are the group "", a
// worker's group is its owner's name. A member in no list keeps its place
// after those that are in one, so something new appears at the end.
export type Order = Record<string, string[]>;

export const keyOf = (m: Member): string => m.task ?? m.name;
export const shown = (m: Member): string => m.alias || m.name;

// What is saved: the order dragged into, and the names typed over.
export interface Saved {
  order: Order;
  names: Record<string, string>; // "" group's key for an owner, "<owner>/<key>" for a worker
}

export const nameKey = (owners: Owner[], m: Member): string => {
  const o = owners.find((x) => x.workers.includes(m));
  return o ? `${o.name}/${keyOf(m)}` : keyOf(m);
};

export function applyNames(owners: Owner[], names: Record<string, string>): Owner[] {
  return owners.map((o) => ({
    ...o,
    alias: names[keyOf(o)] || undefined,
    workers: o.workers.map((w) => ({ ...w, alias: names[`${o.name}/${keyOf(w)}`] || undefined })),
  }));
}

// The names after `m` is given `text` (blank: its own name again).
export function rename(names: Record<string, string>, owners: Owner[], m: Member, text: string): Record<string, string> {
  const out = { ...names };
  const k = nameKey(owners, m);
  const t = text.trim();
  if (t && t !== m.name) out[k] = t;
  else delete out[k];
  return out;
}

function sortBy<T extends Member>(items: T[], wanted: string[] | undefined): T[] {
  if (!wanted?.length) return items;
  const at = (m: T) => {
    const i = wanted.indexOf(keyOf(m));
    return i < 0 ? Infinity : i;
  };
  return items.map((m, i) => [m, i] as const).sort((a, b) => at(a[0]) - at(b[0]) || a[1] - b[1]).map(([m]) => m);
}

export function applyOrder(owners: Owner[], order: Order): Owner[] {
  return sortBy(owners, order[""]).map((o) => ({ ...o, workers: sortBy(o.workers, order[o.name]) }));
}

// The group `from` is in, or undefined when `to` is not in the same one
// (a worker only moves among its owner's workers).
function groupOf(owners: Owner[], from: Member, to: Member): { group: string; items: Member[] } | undefined {
  if (owners.includes(from as Owner) && owners.includes(to as Owner)) return { group: "", items: owners };
  const o = owners.find((x) => x.workers.includes(from));
  return o && o.workers.includes(to) ? { group: o.name, items: o.workers } : undefined;
}

// The order after `from` is dropped on `to`: it takes the place `to` had.
export function reorder(order: Order, owners: Owner[], from: Member, to: Member): Order | undefined {
  const g = groupOf(owners, from, to);
  if (!g || from === to) return undefined;
  const keys = g.items.map(keyOf);
  const [moved] = keys.splice(keys.indexOf(keyOf(from)), 1);
  keys.splice(keys.indexOf(keyOf(to)) + (g.items.indexOf(from) < g.items.indexOf(to) ? 1 : 0), 0, moved);
  return { ...order, [g.group]: keys };
}

// Where a drag released with the pointer on flat row `idx` (above the list: -1,
// below it: the number of rows) lands: the row it takes the place of. An owner
// goes among the owners (a pointer on a worker means that worker's owner); a worker among
// its owner's workers, above or below them meaning the first or last.
export function dropTarget(owners: Owner[], from: Member, idx: number): Member | undefined {
  const flat = flatten(owners);
  const n = flat.length;
  if (owners.includes(from as Owner)) {
    if (idx < 0) return owners[0];
    if (idx >= n) return owners[owners.length - 1];
    return owners.find((o) => o === flat[idx] || o.workers.includes(flat[idx]));
  }
  const own = owners.find((o) => o.workers.includes(from));
  if (!own) return undefined;
  const start = flat.indexOf(own);
  if (idx <= start) return own.workers[0];
  if (idx > start + own.workers.length) return own.workers[own.workers.length - 1];
  return flat[idx];
}

// The line that shows it: it sits above flat row L (L = n: under the last row).
// Dropping on a row further down puts `from` after it (and after an owner's
// workers), further up before it.
export function dropLine(owners: Owner[], from: Member, to: Member): number | undefined {
  const flat = flatten(owners);
  const f = flat.indexOf(from), t = flat.indexOf(to);
  if (f < 0 || t < 0 || f === t) return undefined;
  if (owners.includes(from as Owner) !== owners.includes(to as Owner)) return undefined;
  return f < t ? t + 1 + ((to as Owner).workers?.length ?? 0) : t;
}

export function parseSaved(text: string): Saved {
  const out: Saved = { order: {}, names: {} };
  try {
    const v = JSON.parse(text);
    for (const [k, l] of Object.entries(v?.order ?? {})) if (Array.isArray(l)) out.order[k] = l.filter((x) => typeof x === "string");
    for (const [k, n] of Object.entries(v?.names ?? {})) if (typeof n === "string" && n.trim()) out.names[k] = n;
  } catch {
    // no file, or not ours: nothing saved
  }
  return out;
}

// ---- drawing ----

// What Firstmate recorded of each task it started (state/<id>.meta): which
// agent program, which model, what effort. "default" says nothing.
export interface Meta {
  harness?: string;
  model?: string;
  effort?: string;
  worktree?: string; // where its agent runs: its Claude Code session logs are filed by this
}

const real = (v: string | undefined) => (v && v !== "default" ? v : undefined);

export function applyMeta(owners: Owner[], meta: Map<string, Meta>): Owner[] {
  const one = <T extends Member>(m: T): T => {
    const x = m.task ? meta.get(recordKey(m)!) : undefined;
    return x ? { ...m, tool: toolOf(x.harness) ?? m.tool, model: real(x.model), effort: real(x.effort) } : m;
  };
  return owners.map((o) => ({ ...one(o), workers: o.workers.map(one) }));
}

// The model an agent is actually running, from its newest Claude Code session
// (by working directory), for those whose record says nothing ("default") or
// that have none, the first mate among them. A recorded model stands. Keyed by
// task id, "first mate" for the first mate.
export const FIRST = "first mate";

export const mateKey = (id: string) => `mate:${id}`;

export function applyModels(owners: Owner[], running: Map<string, string>): Owner[] {
  const one = <T extends Member>(m: T, key: string | undefined): T => {
    const r = key ? running.get(key) : undefined;
    return r && !m.model && (!m.tool || m.tool === "claude") ? { ...m, model: r } : m;
  };
  return owners.map((o) => ({ ...one(o, o.kind === "firstmate" ? FIRST : o.task && mateKey(o.task)), workers: o.workers.map((w) => one(w, recordKey(w))) }));
}

// A second mate's open questions for the captain: the items it holds for him
// in its own work list (its home's data/backlog.md), by mate id. The mate is
// waiting on him however idle its pane looks.
export function applyHolds(owners: Owner[], holds: Map<string, string[]>): Owner[] {
  return owners.map((o) => {
    const h = o.kind === "secondmate" && o.task ? holds.get(o.task) : undefined;
    if (!h?.length) return o;
    const state = o.state === "blocked" || o.state === "error" ? o.state : "blocked";
    return { ...o, state, msg: `${h.length} open for you: ${h.join("; ")}` };
  });
}

// ---- how a state, an agent program and a row look: all settings ([fleet] in muster.toml) ----

const STATES: FleetState[] = ["working", "idle", "blocked", "done", "error", "exited", "unknown"];
const nth = (list: string[], s: FleetState, key: "state_icons" | "state_words" | "state_colors"): string =>
  list[STATES.indexOf(s)] ?? SPEC.fleet[key].def[STATES.indexOf(s)];
const role = (name: string): string => /^#[0-9a-f]{6}$/i.test(name) ? name : (PALETTE as unknown as Record<string, string>)[name] ?? palette.muted;
export const icon = (s: FleetState): string => nth(cfg().fleet.state_icons, s, "state_icons");
export const word = (s: FleetState): string => nth(cfg().fleet.state_words, s, "state_words");

export function stateColor(s: FleetState): string {
  return role(nth(cfg().fleet.state_colors, s, "state_colors"));
}

// program=value pairs of a list setting: the value for `key`.
const pair = (list: string[], key: string | undefined): string | undefined =>
  key === undefined ? undefined : list.find((x) => x.startsWith(key + "="))?.slice(key.length + 1);
export const toolIcon = (t: string | undefined): string | undefined => pair(cfg().fleet.tool_icons, t);
// Agent pictures (Kitty graphics). The pane calls sendImages() with the terminal
// and then every row that shows an agent icon shows the picture, where the
// program has one; imagesOn is false until then, so a frame for a plain pipe or
// a test is text.
const images = new Map<string, { id: number; png: Uint8Array }>();
let sent = "";
let imagesOn = false;
export function wantImages(): "text" | "kitty" | "auto" {
  return cfg().fleet.icon_mode as "text" | "kitty" | "auto";
}
// The pictures the settings name, loaded (a program whose file is missing is left out).
function loadImages() {
  images.clear();
  let id = 0x4c0000;
  for (const e of cfg().fleet.tool_images) {
    const i = e.indexOf("=");
    if (i < 1) continue;
    const prog = e.slice(0, i).trim();
    const file = e.slice(i + 1).trim();
    const png = loadPng(isAbsolute(file) ? file : join(COCKPIT, file));
    if (png) images.set(prog, { id: id++, png });
  }
}
// The text that stores the pictures in the terminal (empty when nothing changed
// since the last call, unless `force`), and switches pictures on or off in rows.
export function sendImages(on: boolean, force = false): string {
  imagesOn = on;
  if (!on) {
    sent = "";
    return "";
  }
  const key = cfg().fleet.tool_images.join("|") + "/" + cfg().fleet.icon_cells;
  if (!force && key === sent) return "";
  sent = key;
  loadImages();
  return [...images.values()].map((m) => transmit(m.id, m.png, cfg().fleet.icon_cells)).join("");
}
export const toolImage = (t: string | undefined): string | undefined => {
  if (!imagesOn || !t) return undefined;
  const m = images.get(t);
  return m ? placeholder(m.id, cfg().fleet.icon_cells) : undefined;
};
export const toolColor = (t: string | undefined): string => role(pair(cfg().fleet.tool_colors, t) ?? "muted");

export function flatten(owners: Owner[]): Member[] {
  return owners.flatMap((o) => [o, ...o.workers]);
}

// "3 working · 1 waiting · 2 idle": the states present, working first.
export function counts(members: Member[]): string {
  const order: FleetState[] = ["working", "blocked", "idle", "done", "error", "exited", "unknown"];
  return order
    .map((s) => [s, members.filter((m) => m.state === s).length] as const)
    .filter(([, n]) => n)
    .map(([s, n]) => `${n} ${word(s)}`)
    .join(" · ");
}

// "sonnet-5.5 · medium": the model as Firstmate (or the session log) recorded it, in
// fleet.model_style, and the effort (fleet.show_effort).
export function modelText(m: Member): string {
  const style = cfg().fleet.model_style;
  const model = !m.model ? "" : style === "raw" ? m.model : style === "pretty" ? prettyModel(m.model) : prettyModel(m.model).toLowerCase().replaceAll(" ", "-");
  return [model, cfg().fleet.show_effort ? m.effort : undefined].filter(Boolean).join(" · ");
}

const invert = (s: string) => onBg(cfg().fleet.selection_color, s); // the selected row: one background all along, its text colours kept

type Token = "state_icon" | "branch" | "agent_icon" | "name" | "model" | "state_word";

interface Look {
  owner: boolean;
  last?: boolean; // a worker: its owner's last
  quiet: boolean; // greyed (fleet.dim_workers)
}

// One token of a row, styled; "" when this row has nothing for it.
function part(t: Token, m: Member, look: Look, selected: boolean): string {
  const F = cfg().fleet;
  const asks = m.state === "blocked" || m.state === "error";
  const grey = look.quiet && !asks;
  const stateTint = grey ? palette.muted : stateColor(m.state);
  switch (t) {
    case "state_icon":
      return paint(stateTint, icon(m.state));
    case "branch":
      return look.owner
        ? paint((m as Owner).kind === "firstmate" ? F.first_mate_color : F.mate_color, (m as Owner).kind === "firstmate" ? F.first_mate_mark : F.mate_mark)
        : paint(F.branch_color, F.worker_indent + (look.last ? F.branch_last : F.branch_mid));
    case "agent_icon": {
      const pic = toolImage(m.tool);
      if (pic) return pic;
      const i = toolIcon(m.tool);
      return i ? paint(toolColor(m.tool), i) : "";
    }
    case "name": {
      const name = truncate(shown(m), look.owner ? F.mate_label_width : F.worker_label_width);
      if (look.owner) return paint((m as Owner).kind === "firstmate" ? F.first_mate_color : F.mate_color, name, true);
      return grey || m.state === "exited" ? paint(palette.muted, name) : paint(F.name_color, name, look.quiet === false);
    }
    case "model": {
      const text = modelText(m);
      return text ? paint(selected ? palette.text : F.model_color, text) : "";
    }
    case "state_word":
      return paint(stateTint, word(m.state));
  }
}

// A row split at the places that can line up: what comes before the agent icon, the rest of
// the left side (the icon, the name), the model that may follow the name, and the right edge.
interface Cut {
  pre: string;
  icon: boolean; // the row shows an agent icon before its name, so pre can be padded (a row with none, an agent of no known program, is left as it is)
  post: string;
  inline: boolean;
  right: string[];
}

const rowTokens = (m: Member, look: Look): Token[] => {
  const F = cfg().fleet;
  return (look.owner ? ((m as Owner).kind === "firstmate" ? F.first_mate_row : F.mate_row) : F.worker_row) as Token[];
};

// fleet.model_position = "above" writes these on a line of their own, not on the agent's.
const isAbove = (t: Token) => t === "agent_icon" || t === "model";
const above = () => cfg().fleet.model_position === "above";

function cut(m: Member, look: Look, selected: boolean): Cut {
  const tokens = rowTokens(m, look);
  const at = tokens.indexOf("name");
  const before = at < 0 ? tokens : tokens.slice(0, at);
  let rest = at < 0 ? [] : tokens.slice(at + 1);
  const inline = !above() && rest[0] === "model";
  if (inline) rest = rest.slice(1);
  const make = (ts: Token[]) => ts.filter((t) => !(above() && isAbove(t))).map((t) => part(t, m, look, selected)).filter(Boolean);
  const icon = before.indexOf("agent_icon");
  const pre = icon < 0 ? "" : make(before.slice(0, icon)).join(" ");
  const post = [...make(icon < 0 ? before : before.slice(icon)), ...(at >= 0 ? make(["name"]) : [])].join(" ");
  // With the icon on the line above, every row that lists one is padded where it stood, so the
  // names, and what is written over them, line up.
  return { pre, icon: icon >= 0 && (above() || part("agent_icon", m, look, selected) !== ""), post, inline, right: make(rest) };
}

// The column the agent icons start in, and the one the models start in (cells from the row's
// left edge), taken over every row so each can be padded to it. 0 is no alignment.
export interface Columns {
  icon: number;
  model: number;
}

const leftOf = (c: Cut, cols?: Columns): string => {
  const pre = c.icon && cols?.icon ? pad(c.pre, cols.icon) : c.pre;
  return (pre ? pre + (c.post ? " " : "") : "") + c.post;
};

// A row laid out in `w` cells: its left side, the right-edge parts that fit, and the room between.
function lay(c: Cut, w: number, cols?: Columns): { left: string; right: string[]; room: number } {
  let left = leftOf(c, cols);
  let right = c.right;
  const fits = () => width(left) + (right.length ? 1 + width(right.join(" ")) : 0) <= w;
  while (right.length && !fits()) right = right.slice(0, -1);
  const room = Math.max(1, w - (right.length ? width(right.join(" ")) + 1 : 0));
  if (width(left) > room) left = truncate(left, room);
  return { left, right, room };
}

// The columns the rows share in a pane `w` cells wide, from fleet.align_agent_icons and
// fleet.align_models. The model column is where the longest left side ends among the rows that
// have room for a model; a row with no room for it there shows it right after its name, and one
// with no room at all drops it, as without alignment.
export function columns(owners: Owner[], w: number, selected?: Member): Columns {
  const F = cfg().fleet;
  const rows = owners.flatMap((o) => [
    { m: o as Member, look: { owner: true, quiet: false } as Look },
    ...o.workers.map((x, i) => ({ m: x as Member, look: { owner: false, last: i === o.workers.length - 1, quiet: F.dim_workers } as Look })),
  ]);
  const cuts = rows.map((r) => ({ c: cut(r.m, r.look, r.m === selected), r }));
  const icon = F.align_agent_icons ? Math.max(0, ...cuts.filter((x) => x.c.icon).map((x) => width(x.c.pre))) : 0;
  if (!F.align_models) return { icon, model: 0 };
  // the rows that have a model and the room for it beside their name
  const showing = cuts
    .filter((x) => x.c.inline)
    .map((x) => ({ model: part("model", x.r.m, x.r.look, x.r.m === selected), ...lay(x.c, w, { icon, model: 0 }) }))
    .map((x) => ({ ...x, at: width(x.left) }))
    .filter((x) => x.model && x.at + 2 + width(x.model) <= x.room);
  return { icon, model: Math.max(0, ...showing.map((x) => x.at)) };
}

// One row (`w` cells): the tokens before the name on the left, the name and, right after it, the
// model (dropped when there is no room), then the rest at the right edge (dropped from the end
// when they do not fit). A name too long is cut with an ellipsis. `cols` pads the agent icon and
// the model out to the columns the rows share.
export function renderRow(m: Member, look: Look, w: number, selected: boolean, cols?: Columns): string {
  const c = cut(m, look, selected);
  let { left, right, room } = lay(c, w, cols);
  const model = c.inline ? part("model", m, look, selected) : "";
  if (model) {
    const aligned = cols?.model && width(left) <= cols.model && cols.model + 2 + width(model) <= room;
    const col = aligned ? cols.model : width(left);
    if (col + 2 + width(model) <= room) left = pad(left, col) + "  " + model;
  }
  const text = pad(left, room) + (right.length ? " " + right.join(" ") : "");
  return selected ? invert(text) : text;
}

// The line over a member's own when fleet.model_position = "above": its agent icon and model,
// in the order its row lists them, starting where the name below starts (a worker's carries the
// tree line down to its branch). Undefined when there is nothing to write, or the setting is inline.
function modelLine(m: Member, look: Look, w: number, selected: boolean, cols?: Columns): string | undefined {
  if (!above()) return undefined;
  const F = cfg().fleet;
  const tokens = rowTokens(m, look);
  const text = tokens.filter(isAbove).map((t) => part(t, m, look, selected)).filter(Boolean).join(" ");
  if (!text) return undefined;
  const named = tokens.includes("name");
  const at = named ? width(leftOf(cut(m, look, selected), cols)) - width(part("name", m, look, selected)) : 0;
  // the tree line, in the column the branch below is drawn in
  const branch = tokens.indexOf("branch");
  let pipe = "";
  if (!look.owner && branch >= 0) {
    const lead = tokens.slice(0, branch).filter((t) => !isAbove(t)).map((t) => part(t, m, look, selected)).filter(Boolean).join(" ");
    pipe = " ".repeat((lead ? width(lead) + 1 : 0) + width(F.worker_indent)) + paint(F.branch_color, F.branch_pipe);
  }
  const line = pad((width(pipe) < at ? pad(pipe, at) : pipe) + text, w);
  return selected ? invert(line) : line;
}

// The tree as screen lines: each owner, then its workers hanging off it, a member taking one
// line, or two with fleet.model_position = "above". `of` is the member (its place in
// flatten(owners)) each line belongs to. What a row shows, and its colours and glyphs, are
// fleet.* settings.
export function treeRows(owners: Owner[], w: number, selected?: Member): { lines: string[]; of: number[] } {
  const lines: string[] = [];
  const of: number[] = [];
  const quiet = cfg().fleet.dim_workers;
  const cols = columns(owners, w, selected);
  let n = 0;
  const add = (m: Member, look: Look) => {
    const over = modelLine(m, look, w, selected === m, cols);
    if (over !== undefined) lines.push(over), of.push(n);
    lines.push(renderRow(m, look, w, selected === m, cols));
    of.push(n++);
  };
  for (const o of owners) {
    add(o, { owner: true, quiet: false });
    o.workers.forEach((x, i) => add(x, { owner: false, last: i === o.workers.length - 1, quiet }));
  }
  return { lines, of };
}

export const treeLines = (owners: Owner[], w: number, selected?: Member): string[] => treeRows(owners, w, selected).lines;

// What the selected member last reported, for the line under the tree.
export function detail(m: Member | undefined, w: number): string {
  if (!m) return "";
  const what = m.msg?.trim() ? m.msg.trim() : word(m.state);
  return paint(stateColor(m.state), truncate(`${shown(m)}: ${what}`, w));
}
