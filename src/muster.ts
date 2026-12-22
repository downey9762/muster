// Fleet: the Herdr side panel, rebuilt over Rex: each owner (the first mate, then
// each second mate) with its workers nested beneath and a state beside each.
// Nothing sets anything: it reads Rex's sessions, tabs and panes, what each agent
// reports to its pane, and Firstmate's records (lib/fleetpane.ts says how each is
// used). It writes only the order and names the captain gives (paths.fleet_order)
// and the agent last gone to (paths.fleet_focus). Keys, mouse and settings are in
// the README (Fleet).
//
//   bin/fleet-pane          the pane (bin/fleet-up adds it to the session)
//   bin/fleet-pane --once   print one frame and exit (--cols=N --rows=N)

import { clickGate } from "./lib/click";
import { cfg, every, keyIs } from "./lib/config";
import { Ledger } from "./lib/firstmate";
import { applyLedger, applyHolds, mateKey, taskState, applyMeta, applyModels, FIRST, applyNames, applyOrder, buildFleet, counts, detail, dropLine, dropTarget, flatten, parseSaved, rename, reorder, sendImages, shown, treeRows, wantImages, type Member, type Meta, type Owner, type Saved, type Seen } from "./lib/fleetpane";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { updateText } from "./lib/lockedfile";
import { COS_HOME, FLEET_FOCUS, FLEET_ORDER } from "./lib/paths";
import { secondMates } from "./lib/projects";
import { Tokens } from "./lib/tokens";
import { holdsIn } from "./lib/waiting";
import { RexEvents, Watches, debounced, isFile, isRecord } from "./lib/live";
import { focusBlock, pool, probeBlock, rexTree } from "./lib/rex";
import { clampOffset, reveal } from "./lib/sections";
import { typeKey } from "./lib/waitview";
import { box, fg, paint, Screen, stripAnsi, truncate } from "./lib/term";
import { PALETTE as palette } from "./lib/theme";

// Firstmate's latest status of every task, in the main home and in each second
// mate's home (a worker's record is in the home that runs it). Two records
// say it: the fleet ledger, which only the main home keeps, and each task's own
// state/<task>.status file, which every home has; the status file is the
// newer, so it wins where there is one.
const ledgers = new Map<string, Ledger>();
// Every home that keeps task records: the main home ("") and each second mate's.
// Records are keyed by recordKey: the task, filed under the home that has it.
const homes = (): { id: string; home: string }[] => {
  const seen = new Set<string>([COS_HOME]);
  const out = [{ id: "", home: COS_HOME }];
  for (const m of secondMates()) if (!seen.has(m.home)) out.push({ id: m.id, home: (seen.add(m.home), m.home) });
  return out;
};
const filed = (id: string, task: string) => (id ? `${id}/${task}` : task);

function ledgerStates(): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const { id, home } of homes()) {
    let l = ledgers.get(home);
    if (!l) ledgers.set(home, (l = new Ledger(home)));
    try {
      l.refresh();
      for (const r of l.records) if (r.event === "task.status") out.set(filed(id, r.task), r.state ?? null);
    } catch {
      // no ledger in this home
    }
    const dir = join(home, "state");
    let files: string[] = [];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith(".status") && !f.startsWith("."));
    } catch {
      continue;
    }
    for (const f of files) {
      try {
        const task = f.slice(0, -7);
        const state = taskState(readFileSync(join(dir, f), "utf8"), metaOf(dir, task).kind);
        if (state) out.set(filed(id, task), state);
      } catch {
        // unreadable: the ledger's word stands
      }
    }
  }
  return out;
}

// state/<task>.meta, as its key=value lines.
function metaOf(dir: string, task: string): Record<string, string> {
  const m: Record<string, string> = {};
  try {
    for (const line of readFileSync(join(dir, `${task}.meta`), "utf8").split("\n")) {
      const i = line.indexOf("=");
      if (i > 0) m[line.slice(0, i)] = line.slice(i + 1);
    }
  } catch {
    // no record
  }
  return m;
}

// state/<task>.meta of every home: which agent program, model and effort Firstmate
// started each task with (a second mate's own is in the main home).
function metas(): Map<string, Meta> {
  const out = new Map<string, Meta>();
  for (const { id, home } of homes()) {
    const dir = join(home, "state");
    let files: string[] = [];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith(".meta") && !f.startsWith("."));
    } catch {
      continue;
    }
    for (const f of files) {
      const task = f.slice(0, -5);
      const m = metaOf(dir, task);
      out.set(filed(id, task), { harness: m.harness, model: m.model, effort: m.effort, worktree: m.worktree });
    }
  }
  return out;
}

// The model each agent is running, from Claude Code's own session logs: the
// newest session in the first mate's home, in a second mate's home, and in a
// worker's worktree. Re-read every cockpit.tokens_refresh_ms.
const tokens = new Tokens();
let tokensAt = 0;
function running(meta: Map<string, Meta>): Map<string, string> {
  if (Date.now() - tokensAt > cfg().cockpit.tokens_refresh_ms) {
    try {
      tokens.refresh();
    } catch {
      // no logs readable: the records stand alone
    }
    tokensAt = Date.now();
  }
  const out = new Map<string, string>();
  const put = (key: string, dir: string | undefined, exact = false) => {
    const model = dir ? tokens.latestIn(dir, exact, true)?.model : undefined;
    if (model) out.set(key, model);
  };
  put(FIRST, COS_HOME, true);
  for (const m of secondMates()) put(mateKey(m.id), m.home);
  for (const [task, x] of meta) if (!out.has(task)) put(task, x.worktree);
  return out;
}

// What each second mate holds for the captain: the open items it tagged
// (hold-kind: captain) in its own work list, by mate id.
function holds(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of secondMates()) {
    try {
      const h = holdsIn(readFileSync(join(m.home, "data", "backlog.md"), "utf8"));
      if (h.length) out.set(m.id, h.map((x) => x.title ?? x.text));
    } catch {
      // no work list
    }
  }
  return out;
}

const loadSaved = (): Saved => {
  try {
    return parseSaved(readFileSync(FLEET_ORDER, "utf8"));
  } catch {
    return { order: {}, names: {} };
  }
};
let saved: Saved = loadSaved();

// Change the order or the names: on the file as it is now, under a lock, so an
// edit made in another Fleet pane is kept. Throws when it cannot be written (the
// change then still shows in this pane, for this run).
function edit(change: (s: Saved) => Saved) {
  let next: Saved | undefined;
  try {
    updateText(FLEET_ORDER, (text) => {
      let now: Saved = { order: {}, names: {} };
      try {
        if (text !== undefined) now = parseSaved(text);
      } catch {}
      next = change(now);
      return next === now ? undefined : JSON.stringify(next, null, 2) + "\n";
    });
  } catch (e) {
    saved = change(saved);
    throw e;
  }
  if (next) saved = next;
}

const F = () => cfg().fleet;
const arrange = (owners: Owner[]) => applyNames(applyOrder(owners, saved.order), saved.names);

interface Fleet {
  owners: Owner[];
  rexUp: boolean;
}

// The session this pane is in: a click there needs no session switch.
let own: string | undefined;

async function read(): Promise<Fleet> {
  const F = cfg().fleet;
  const tree = await rexTree(F.timeout_ms, F.parallel);
  if (!tree) return { owners: [], rexUp: false };
  own = tree.find((b) => b.blockId === process.env.REX_BLOCK)?.sessionId;
  const probes = await pool(tree, F.parallel, (b) => probeBlock(b, F.timeout_ms));
  const seen: Seen[] = tree.map((b, i) => ({ ...b, ...probes[i] }));
  let owners = buildFleet(seen);
  if (F.done_from_ledger) owners = applyLedger(owners, ledgerStates());
  const meta = metas();
  owners = applyHolds(applyModels(applyMeta(owners, meta), running(meta)), holds());
  saved = loadSaved(); // other Fleet panes' orders and names show here too
  return { owners: arrange(owners), rexUp: true };
}

// ---- the screen ----

// The body of the panel, and the screen row (0-based) of its first tree row.
const HEAD = 2;
const FOOT = 2;

const underline = (text: string, color: string) => `${fg(color)}\x1b[4m${text.replaceAll("\x1b[0m", "\x1b[0m" + fg(color) + "\x1b[4m")}\x1b[0m`;

function frame(f: Fleet, w: number, h: number, sel: Member | undefined, offset: number, said?: { text: string; ok: boolean }, typing?: string, dropAt?: number): { lines: string[]; room: number; of: number[] } {
  const inner = w - 3;
  const members = flatten(f.owners);
  const room = Math.max(1, h - 2 - HEAD - FOOT);
  const { lines: tree, of } = treeRows(f.owners, inner, sel);
  const body: string[] = [];
  const summary = counts(members);
  body.push(
    !f.rexUp
      ? paint(palette.muted, "Rex server not reachable")
      : !cfg().fleet.show_summary
        ? ""
        : members.length === 0
        ? paint(palette.muted, `no agents in Rex (${cfg().fleet.first_session})`)
        : paint(palette.info, `${f.owners.length}`, true) + paint(palette.text, ` owner${f.owners.length === 1 ? "" : "s"} · `) +
          paint(palette.info, `${members.length - f.owners.length}`, true) + paint(palette.text, " workers") +
          paint(palette.muted, summary ? ` (${summary})` : ""),
  );
  body.push("");
  const shownRows = tree.slice(offset, offset + room);
  // Where a dragged row would land: a line above flat row dropAt, which is the
  // blank line under the count above the list, or the foot of the row before.
  if (dropAt !== undefined) {
    const first = of.indexOf(dropAt); // the screen line that member starts on; none: under the last
    const i = (first < 0 ? tree.length : first) - 1 - offset;
    if (i === -1) body[1] = paint(cfg().fleet.drop_color, "━".repeat(inner), true);
    else if (i >= 0 && i < shownRows.length) shownRows[i] = underline(shownRows[i], cfg().fleet.drop_color);
  }
  body.push(...shownRows);
  while (body.length < HEAD + room) body.push("");
  body.push("");
  body.push(typing !== undefined ? paint(palette.accent, truncate(`name: ${typing}▏`, inner)) : !cfg().fleet.show_detail && !said ? "" : said ? paint(said.ok ? palette.success : palette.error, truncate(said.text, inner)) : detail(sel, inner));
  const keys = cfg().fleet.show_hints ? paint(palette.muted, "[↵] go to  [n] name  [r] refresh  [q] quit") : "";
  return { lines: box(cfg().fleet.title, w, h, body, palette.border, palette.accent, keys), room, of };
}

// The plain frame, for --once.
function plain(f: Fleet, w: number, h: number): string {
  return frame(f, w, h, undefined, 0).lines.map((l) => stripAnsi(l).trimEnd()).join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--once")) {
    const cols = Number(args.find((a) => a.startsWith("--cols="))?.slice(7)) || process.stdout.columns || 40;
    const rows = Number(args.find((a) => a.startsWith("--rows="))?.slice(7)) || process.stdout.rows || 24;
    console.log(plain(await read(), cols, rows));
    return;
  }

  const screen = new Screen();
  screen.section = "fleet";
  let fleet: Fleet = { owners: [], rexUp: true };
  let selected: string | undefined; // the selected member's pane (its name when the pane is gone)
  let offset = 0;
  let revealed: string | undefined; // the selection the view was last scrolled to show
  let room = 1;
  let of: number[] = []; // the member of each tree line as last drawn: offset and the pointer count lines
  const key = (m: Member) => m.where?.blockId ?? `\0${m.name}`;
  const members = () => flatten(fleet.owners);
  const current = () => members().find((m) => key(m) === selected) ?? members()[0];

  let dropAtNow: () => number | undefined = () => undefined;
  const render = () => {
    pictures();
    const sel = current();
    const idx = members().indexOf(sel as Member);
    const f = frame(fleet, screen.cols, screen.rows, sel, offset, said && Date.now() < said.until ? said : undefined, editing?.text, dropAtNow());
    room = f.room;
    of = f.of;
    // Scroll to keep the selected row on screen only when the selection has moved;
    // otherwise the wheel's own scrolling would be undone by this very render.
    const mine = sel ? key(sel) : undefined;
    let at = clampOffset(of.length, room, offset);
    // the member's last line first, then its first, so both show where there is room for both
    if (mine !== revealed) at = reveal(of.length, room, reveal(of.length, room, at, Math.max(0, of.lastIndexOf(idx))), Math.max(0, of.indexOf(idx)));
    revealed = mine;
    if (at !== offset) {
      offset = at;
      return render();
    }
    screen.title(`◈ FLEET · ${members().filter((m) => m.state === "working").length} working`);
    screen.draw(f.lines);
  };

  let busy = false;
  let again = false;
  const refresh = async () => {
    if (busy) return void (again = true);
    busy = true;
    try {
      fleet = await read();
    } catch {
      fleet = { ...fleet, rexUp: false };
    } finally {
      busy = false;
    }
    // A pick made while the list was still loading is followed now, not at the next poll.
    readFocus();
    render();
    watchAll();
    if (again) {
      again = false;
      void refresh();
    }
  };

  const move = (d: number) => {
    const all = members();
    if (all.length === 0) return;
    const i = Math.max(0, Math.min(all.length - 1, all.indexOf(current() as Member) + d));
    selected = key(all[i]);
  };
  // What a click or enter did, in the line under the tree, for a few seconds.
  let editing: { key: string; text: string } | undefined; // a name being typed
  let said: { text: string; ok: boolean; until: number } | undefined;
  const say = (text: string, ok: boolean) => {
    said = { text, ok, until: Date.now() + 4000 };
    render();
    setTimeout(render, 4100);
  };
  // Going to an agent is remembered in one file every Fleet pane reads (there is one
  // in each session), so the pane you land in highlights the agent you went to.
  let focusStamp = 0;
  let wanted: { key: string; at: number } | undefined; // the agent last gone to, until this pane has it in its list
  const readFocus = () => {
    try {
      const st = statSync(FLEET_FOCUS).mtimeMs;
      if (st !== focusStamp) {
        focusStamp = st;
        const k = readFileSync(FLEET_FOCUS, "utf8").trim();
        wanted = k ? { key: k, at: Date.now() } : undefined;
      }
    } catch {
      // nothing remembered yet
    }
    // One that is not in the list yet (the first read of Rex is still on its way)
    // waits for a later look, for half a minute.
    if (!wanted || Date.now() - wanted.at > 30_000) return false;
    const k = wanted.key;
    if (!members().some((m) => key(m) === k)) return false;
    wanted = undefined;
    if (k === selected) return false;
    selected = k;
    return true;
  };
  const rememberFocus = (m: Member) => {
    try {
      mkdirSync(dirname(FLEET_FOCUS), { recursive: true });
      const tmp = `${FLEET_FOCUS}.${process.pid}.tmp`;
      writeFileSync(tmp, key(m) + "\n");
      renameSync(tmp, FLEET_FOCUS);
      focusStamp = statSync(FLEET_FOCUS).mtimeMs;
    } catch {
      // the pane you land in just keeps its own selection
    }
  };
  const go = async (m: Member | undefined) => {
    if (!m) return;
    if (!m.where) return say(`${shown(m)}: its pane is gone`, false);
    const why = await focusBlock(m.where, own);
    if (!why) rememberFocus(m); // the other panes highlight it only once the app has gone there
    say(why ? `${shown(m)}: ${why}` : `went to ${shown(m)}`, !why);
  };

  screen.onKey = (k) => {
    const K = cfg().keys;
    if (editing) {
      const target = members().find((m) => key(m) === editing!.key);
      if (k === "enter" && target) {
        const text = editing.text;
        try {
          edit((s) => ({ ...s, names: rename(s.names, fleet.owners, target, text) }));
        } catch (e) {
          say(`could not save the name: ${(e as Error).message}`, false); // it still shows for this run
        }
        fleet = { ...fleet, owners: arrange(fleet.owners) };
        editing = undefined;
      } else if (k === "enter" || k === "escape" || k === "ctrl+c") editing = undefined;
      else editing.text = typeKey(editing.text, k);
      return render();
    }
    if (k === "ctrl+c" || keyIs(k, K.quit)) process.exit(0);
    if (keyIs(k, K.refresh)) void refresh();
    else if (keyIs(k, K.move_down)) move(1);
    else if (keyIs(k, K.move_up)) move(-1);
    else if (keyIs(k, K.fleet_focus)) void go(current());
    else if (keyIs(k, K.fleet_rename) && current()) editing = { key: key(current() as Member), text: shown(current() as Member) };
    render();
  };

  // A press on a row starts a drag; releasing on the same row is a click (go to
  // its tab); releasing elsewhere drops it (an owner among the owners, a worker
  // among its owner's; below the last row means the end, above the first the start),
  // and a line shows where while it is dragged. The order is kept in
  // paths.fleet_order. If the app drops a release, the next motion with no button
  // held ends the drag where the pointer is.
  const clicks = clickGate();
  let hover = -2; // the flat row under the pointer while dragging (-1 above the list, the row count below it)
  let drag: string | undefined; // the dragged row's key: a refresh in mid-drag replaces the rows
  // The member under the screen row (1-based): -1 above the list, the member count below it.
  const rowAt = (y: number) => {
    const line = y - 2 - HEAD; // less the border and the head
    if (line < 0) return -1;
    return line < room ? (of[line + offset] ?? members().length) : members().length;
  };
  const dragged = () => members().find((m) => key(m) === drag);
  dropAtNow = () => {
    const from = dragged();
    if (!from || hover === -2) return undefined;
    const to = dropTarget(fleet.owners, from, hover);
    return to ? dropLine(fleet.owners, from, to) : undefined;
  };
  const drop = (idx: number) => {
    const from = dragged();
    drag = undefined;
    hover = -2;
    if (!from) return render();
    const to = dropTarget(fleet.owners, from, idx);
    // A click is a press and a release on the same row; a drop anywhere else that
    // moves nothing (an owner dropped on its own worker, say) does nothing at all.
    if (idx >= 0 && idx < members().length && members()[idx] === from) void go(from);
    else if (to && to !== from) {
      try {
        edit((s) => {
          const o = reorder(s.order, fleet.owners, from, to);
          return o ? { ...s, order: o } : s;
        });
        fleet = { ...fleet, owners: arrange(fleet.owners) };
      } catch (e) {
        say(`could not save the order: ${(e as Error).message}`, false);
      }
    }
    selected = key(from);
    render();
  };
  screen.onMouse = (m) => {
    if (editing) return;
    if (F().debug_mouse) {
      try {
        appendFileSync(join(dirname(FLEET_ORDER), "fleet-mouse.log"), `${new Date().toISOString()} ${JSON.stringify(m)} drag=${drag ?? "-"}\n`);
      } catch {
        // a log that cannot be written is no loss
      }
    }
    if (m.kind === "wheel") {
      offset = clampOffset(of.length, room, offset + m.button);
      return render();
    }
    const idx = rowAt(m.y);
    const inside = idx >= 0 && idx < members().length;
    if (m.kind === "release") return drag ? drop(idx) : undefined;
    if (m.kind === "move" && m.button === 3 && drag) return drop(idx); // the release never came
    if (m.kind === "press" && inside && clicks(m.kind, m.button, Date.now())) drag = key(members()[idx]);
    if (drag) hover = idx;
    // fleet.hover_select: a pointer that only moves selects too; else only a press or a drag does. While dragging, it is where the row would land.
    if (inside && (F().hover_select || m.kind !== "move" || drag)) selected = key(members()[idx]);
    render();
  };
  // Agent pictures: on where icon_mode says so (auto asks the terminal), stored
  // in the terminal now and again after a resize or a change to the settings.
  let canDraw = false;
  const pictures = (force = false) => {
    const mode = wantImages();
    const on = mode === "kitty" || (mode === "auto" && canDraw);
    const out = sendImages(on, force);
    if (out) process.stdout.write(out);
    return on;
  };
  screen.onResize = () => {
    pictures(true);
    render();
  };
  screen.start(undefined, { mouse: true });
  if (wantImages() === "auto") canDraw = await screen.probeImages();
  pictures(true);
  render();
  // React instead of waiting for a timer (settings: [live]): the shared selection
  // file and Firstmate's records are watched, and Rex's event stream says when its
  // tabs, panes or labels change. The timers below stay as the fallback: the
  // selection poll slows down only while its watch works, and the Rex timer stays
  // as it is because what an agent is doing is not an event.
  const selection = new Watches(() => {
    if (readFocus()) render();
  }, isFile(FLEET_FOCUS));
  const records = new Watches(debounced(() => void refresh(), () => cfg().live.debounce_ms), isRecord);
  let watching = false;
  const watchAll = () => {
    watching = selection.sync([dirname(FLEET_FOCUS)]);
    records.sync(homes().map((h) => join(h.home, "state")));
  };
  new RexEvents(() => void refresh()).start();

  watchAll();
  void refresh();
  every(() => cfg().fleet.refresh_ms, () => void refresh());
  every(() => (watching ? Math.max(cfg().cockpit.selection_poll_ms, cfg().live.safety_poll_ms) : cfg().cockpit.selection_poll_ms), () => {
    watchAll();
    if (readFocus()) render();
  });
}

void main();
