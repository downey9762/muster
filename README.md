# muster

A Fleet pane for [Rex](https://www.superlogical.com/rex) terminals around a
[Firstmate](https://github.com/kunchenguid/firstmate) home: each owner (the first
mate, then each second mate) with its workers nested beneath and a state beside
each (`working`, `idle`, `waiting` on a decision, `done`), so a fleet of agents
reads at a glance. Herdr's side panel, over Rex.

```
╭─ ◈ Fleet ──────────────────────────────╮
│ 4 owners · 4 workers (2 working ·…)    │
│                                        │
│ ★ first mate                     ◌ idle│
│   └ fix-login-redirect        ⠿ working│
│ ◆ docs-mate                      ◌ idle│
│   ├ docs-d1-draft             ⠿ working│
│   ├ docs-d3-draft               ✓ done │
│   └ docs-d2-review            ⠿ working│
╰────────────── [↵] go to  [r] refresh ─╯
```

muster began as a pane of a larger cockpit app and is now its own program.

## Install

Needs the Rex app (server API revision 5+) and a Firstmate home. Bun is needed
only to build or to run from source; a compiled binary has no dependencies.

```sh
git clone <this repo> ~/muster
~/muster/bin/build            # compiles build/muster (needs bun; optional, see below)
~/muster/bin/muster --once    # print one frame, to see what it reads
```

Add the action to Rex's config, `~/.config/rex/init.lua`:

```lua
package.path = os.getenv("HOME") .. "/muster/rex/?.lua;" .. package.path
require("muster")
```

then `bin/muster-up` (palette: **Muster: Add Fleet Pane**, `rex do muster_fleet_up`)
splits a `muster-fleet` pane off the right of the first mate's pane in the
`layout.fleet_session` session (`chief-of-staff`), taking `layout.fleet_share`
(28%) of its width. It does nothing when the pane is there and never creates a
session. The first mate's pane is the one labelled `muster-firstmate`, else the
session's first pane. `bin/muster-up` and the pane itself were not exercised
end to end against a fresh Rex session when this was split out; `bin/muster --once`
and the compiled binary were.

### Without Bun

`bin/build` compiles each `src/*.ts` with `bun build --compile` into a standalone
binary, `build/<name>` (gitignored), which runs on a machine with no Bun, Node or
other runtime. `bin/muster` runs `build/muster` when it exists and `src/muster.ts`
under Bun otherwise; while Bun is installed, a binary older than anything under
`src/` counts as stale and Bun runs the source instead. Build on one machine, copy
`build/` to another. A binary runs only on the OS and CPU it was built for: pass a
Bun target to build for another, e.g. `bin/build --target=bun-darwin-x64`.

## What it reads

Nothing sets the pane: no agent has to declare anything. Every `fleet.refresh_ms`
(3 s) it reads:

- **Rex's tree** (`rex ls`, `rex session inspect`): the session named by
  `fleet.first_session` (`chief-of-staff`) is the first mate's, with its workers in
  its tabs; every other session with an agent in it is a second mate's. A pane
  Firstmate's Rex backend opened is labelled `fm-<home>-<hash>-<task>`: that label
  (prefix `fleet.worker_prefix`) makes it a worker and names it by its task. Any
  other pane an agent reports from is an owner, named by its tab. Sessions with no
  agent are left out.
- **Program status** of each pane (what Claude Code reports to Rex, OSC 7501):
  `working`, `idle`, or `blocked` on a prompt. A worker whose pane is still there
  but whose agent quit shows `exited`.
- **Firstmate's records**: the fleet ledger (`state/fleet-ledger.jsonl`) and each
  task's `state/<task>.status`, because Rex cannot tell an idle agent from a
  finished one. A worker that is not busy is `done` when its task's latest status
  is `done`, and `waiting` when it is `needs-decision` or `blocked`
  (`fleet.done_from_ledger = false` turns this off). A second mate is `waiting`
  when its home's `data/backlog.md` holds items tagged `(hold-kind: captain)`.

The Firstmate home is the parent directory of the clone (or its grandparent when
that parent is `projects/`); `COS_HOME` overrides it. When the clone is not inside
a home, `FM_HOME`, else `~/firstmate`, is used.

The agent icons line up in one column down the pane, across mates and workers (`fleet.align_agent_icons`), and so does the model text (`fleet.align_models`); either can be turned off.

With `fleet.model_position = "below"` the model is written on a line of its own under each name, starting where the name starts, so an agent with a model takes two lines; the default, `inline`, keeps it on the agent's line.

```
◌ ★ ✻ first mate                idle ◌
      opus-5.5
 ├  ✻ fix-login-redirect             ⠿
 │    sonnet-5.5 · medium
 └  ✻ docs-draft                     ✓
```

Each agent shows its program's icon (`✻` Claude, `◈` Codex), and its model and
effort where Firstmate recorded them, else the model of its newest Claude Code
session. `fleet.icon_mode = "kitty"` (or `auto`) draws the pictures in
`assets/icons` instead, with the Kitty graphics protocol; if the cells stay blank,
set it back to `"text"`. The two icons are from the LobeHub icon set (MIT); the
Claude and Codex marks belong to Anthropic and OpenAI.

### Reacting to events

The pane does not wait for its timers where something can say "now" (`[live]` in
the settings):

- **Rex's event stream** (`rex events`): a tab or pane opened or closed, a label
  changed, the tab in front changed, a session created or destroyed, or any other
  layout change (it reports those as a bare revision bump) makes the pane read Rex
  again after `live.debounce_ms` (150 ms). Joins and leaves of Rex clients, which
  the pane's own calls cause, are ignored. **What the stream does not carry** is
  what an agent is doing: `working`, `idle` and `blocked` come from each pane's
  program status, which is not an event, so they still change on
  `fleet.refresh_ms`. If the stream drops it is started again after
  `live.reconnect_ms`, and the timer carries on in the meantime.
- **Files**: the shared selection file (`paths.fleet_focus`) is watched, so a pane
  follows a pick made in another pane at once; `cockpit.selection_poll_ms` is then
  only a safety net, slowed to `live.safety_poll_ms`, and is back to its own value if the
  watch cannot be set up. Firstmate's `state/*.status`, `*.meta` and
  `fleet-ledger.jsonl` in each home are watched too, so a worker going to `waiting`
  or `done` shows without waiting for the timer.

`live.rex_events = false` and `live.watch_files = false` turn each off, leaving the
timers as they were.

## Keys and mouse

`j`/`k` select, and so does a press or a drag; hovering selects only with `fleet.hover_select = true` (off by default); `enter` (or a click) goes to the selected agent's tab in
Rex and, for an agent in another session, asks the app to show that session (needs
**Remote Control** on in Rex Settings, General); `r` refreshes; `q` quits. Drag a
row onto another to reorder it (an owner among the owners, a worker among its
owner's workers); `n` gives the selected row a name of your own (enter saves, esc
cancels, blank restores the original). Order and names are kept in
`paths.fleet_order`; the agent last gone to in `paths.fleet_focus`, so every Fleet
pane highlights it.

## Settings

`<home>/config/muster.toml` (`MUSTER_CONFIG` names another). Every setting has a
default; `muster.example.toml` lists them all with what each does and is generated
from `src/lib/configspec.ts` by `bin/config example`. `bin/config check` reports
problems with your file, `bin/config show` prints what is in effect. A running pane
picks a change up when the file is saved. What each row shows and where is
`fleet.first_mate_row`, `fleet.mate_row` and `fleet.worker_row`; the state icons,
words and colours, marks, tree glyphs, colours and title are each a setting.

## Develop

```sh
bun test      # no network, no Rex needed
bin/build     # compile
```

A new setting is added to `src/lib/configspec.ts`, read through `cfg()`, and
`muster.example.toml` regenerated (`bin/config example > muster.example.toml`); a
test fails on a setting nothing reads.
