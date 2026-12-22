import { afterEach, expect, test } from "bun:test";
import { useConfigText } from "../src/lib/config";
import { taskState, sendImages, toolColor, FIRST, applyModels, applyHolds, applyMeta, modelText, toolOf, dropLine, dropTarget, applyLedger, applyOrder, buildFleet, lastState, parseSaved, reorder, applyNames, rename, counts, detail, flatten, overlay, parseLabel, treeLines, treeRows, type Seen } from "../src/lib/fleetpane";
import { stripAnsi, width } from "../src/lib/term";
import { placeholder, transmit, loadPng } from "../src/lib/cellimage";
import { modelFromName, Tokens } from "../src/lib/tokens";

afterEach(() => useConfigText(undefined));

let n = 0;
// A pane as Rex reports it: its session, tab and label, and what its agent reports.
const pane = (session: string, window: string, label: string, state: Seen["state"] = "idle", agent = true, msg?: string): Seen => {
  n++;
  return { sessionId: `session:${session}`, sessionLabel: session, windowId: `window:${session}/${window}`, windowLabel: window, blockId: `block:${n}`, blockLabel: label, state, agent, msg };
};

// The fleet as Rex had it: the first mate and a worker in chief-of-staff, a
// second mate with three workers, one with none, one custom-named, and a
// dashboard session no agent is in.
const REX: Seen[] = [
  pane("dashboard", "cockpit", "cos-stats", "unknown", false),
  pane("dashboard", "cockpit", "cos-tasks", "unknown", false),
  pane("dashboard", "Spec tool server", "spec-tool-server", "exited", false),
  pane("chief-of-staff", "first-mate", "shell", "idle"),
  pane("chief-of-staff", "fleet-side-pane", "fm-firstmate-11111111-fix-login-redirect", "working"),
  pane("rigging-d3-config-mgmt", "rigging-second-mate", "fm-2ndmate-rigging-mate-22222222-rigging-mate", "idle"),
  pane("rigging-d3-config-mgmt", "fm-rigging-d1-draft", "fm-2ndmate-rigging-mate-22222222-rigging-d1-draft", "working", true, "Running ls"),
  pane("rigging-d3-config-mgmt", "fm-rigging-d3-draft", "fm-2ndmate-rigging-mate-22222222-rigging-d3-draft", "idle"),
  pane("rigging-d3-config-mgmt", "fm-rigging-d2-review", "fm-2ndmate-rigging-mate-22222222-rigging-d2-review", "exited", false),
  pane("2ndmate-rudder-mate-33333333", "rudder-second-mate", "fm-2ndmate-rudder-mate-33333333-rudder-mate", "idle"),
  pane("anchor-mate", "Anchor mate", "Anchor mate", "idle"),
];

test("a worker pane's label says whose it is and which task; no other label does", () => {
  expect(parseLabel("fm-firstmate-11111111-fix-login-redirect")).toEqual({ home: "firstmate", task: "fix-login-redirect" });
  expect(parseLabel("fm-2ndmate-rigging-mate-22222222-rigging-d1-draft")).toEqual({ home: "secondmate", mate: "rigging-mate", task: "rigging-d1-draft" });
  expect(parseLabel("fm-2ndmate-rigging-mate-22222222-rigging-mate")).toEqual({ home: "secondmate", mate: "rigging-mate", task: "rigging-mate" });
  for (const l of ["shell", "Anchor mate", "cos-stats", "fm-rigging-d1-draft", "fm-firstmate-zz-x", ""]) expect(parseLabel(l)).toBeUndefined();
});

test("the first mate's session gives the first mate; every other session with an agent gives a second mate; a session with none is not listed", () => {
  const owners = buildFleet(REX);
  expect(owners.map((o) => [o.kind, o.name, o.workers.map((w) => w.name)])).toEqual([
    ["firstmate", "first mate", ["fix-login-redirect"]],
    ["secondmate", "Anchor mate", []],
    ["secondmate", "rigging-mate", ["rigging-d1-draft", "rigging-d3-draft", "rigging-d2-review"]],
    ["secondmate", "rudder-mate", []],
  ]);
});

test("a worker's state is what its agent reports; a worker whose agent quit shows as exited, and keeps its place", () => {
  const rigging = buildFleet(REX).find((o) => o.name === "rigging-mate")!;
  expect(rigging.workers.map((w) => w.state)).toEqual(["working", "idle", "exited"]);
  expect(rigging.workers[0].msg).toBe("Running ls");
  expect(rigging.state).toBe("idle");
});

test("a second mate takes its name from its pane's label, else its tab, else its session", () => {
  const without = (label: string) => buildFleet(REX.filter((b) => b.sessionLabel === label));
  expect(without("2ndmate-rudder-mate-33333333")[0].name).toBe("rudder-mate");
  expect(without("anchor-mate")[0].name).toBe("Anchor mate");
  // its own pane gone: the session's label, less Firstmate's decoration
  const gone = REX.filter((b) => b.sessionLabel === "2ndmate-rudder-mate-33333333").map((b) => ({ ...b, blockLabel: "fm-2ndmate-rudder-mate-33333333-other-task", agent: true }));
  const o = buildFleet(gone)[0];
  expect(o.name).toBe("rudder-mate");
  expect(o.state).toBe("exited");
  expect(o.workers.map((w) => w.name)).toEqual(["other-task"]);
});

test("another agent in the first mate's session is listed under it, by its tab", () => {
  const owners = buildFleet([...REX, pane("chief-of-staff", "scratch claude", "shell", "working")]);
  expect(owners[0].workers.map((w) => w.name)).toEqual(["fix-login-redirect", "scratch claude"]);
});

test("fleet.first_session and fleet.worker_prefix are settings", () => {
  useConfigText('[fleet]\nfirst_session = "anchor-mate"\nworker_prefix = "wk-"\n');
  const owners = buildFleet(REX);
  expect(owners[0].name).toBe("first mate");
  expect(owners[0].workers).toEqual([]);
  expect(owners.slice(1).map((o) => o.name)).toEqual(["first-mate", "rigging-second-mate", "rudder-second-mate"]); // the other sessions, now second mates, named by their tabs
  expect(parseLabel("wk-firstmate-11111111-x")?.task).toBe("x");
  expect(parseLabel("fm-firstmate-11111111-x")).toBeUndefined();
});

test("done comes only from Firstmate's ledger, and never over work in progress", () => {
  expect(overlay("idle", "done")).toBe("done");
  expect(overlay("exited", "done")).toBe("done");
  expect(overlay("working", "done")).toBe("working");
  expect(overlay("working", "needs-decision")).toBe("blocked");
  expect(overlay("idle", "needs-decision")).toBe("blocked");
  expect(overlay("idle", "captain-held")).toBe("blocked");
  expect(overlay("idle", "paused")).toBe("idle");
  expect(overlay("idle", null)).toBe("idle");
  expect(overlay("blocked", "done")).toBe("blocked");
  const ledger = new Map<string, string | null>([["rigging-mate/rigging-d3-draft", "done"], ["rigging-mate/rigging-d2-review", "needs-decision"], ["rigging-mate", "done"]]);
  const rigging = applyLedger(buildFleet(REX), ledger).find((o) => o.name === "rigging-mate")!;
  expect(rigging.workers.map((w) => w.state)).toEqual(["working", "done", "blocked"]);
  expect(rigging.state).toBe("idle"); // an owner is never done
});

test("the tree: owners marked, workers hung beneath, a state at the right edge; every line is the pane's width", () => {
  const owners = applyLedger(buildFleet(REX), new Map([["rigging-mate/rigging-d3-draft", "done"]]));
  for (const w of [60, 40, 28, 20]) {
    const lines = treeLines(owners, w);
    expect(lines.length).toBe(flatten(owners).length);
    for (const l of lines) expect(width(l)).toBe(w);
  }
  const plain = treeLines(owners, 40).map((l) => stripAnsi(l));
  expect(plain[0]).toMatch(/^◌ ★ first mate\s+idle ◌$/);
  expect(plain[1]).toMatch(/^ └ fix-login-redirect\s+⠿$/);
  expect(plain.filter((l) => /├|└/.test(l)).length).toBe(4);
  expect(plain.find((l) => /rigging-d3-draft/.test(l))).toMatch(/ ✓$/);
  expect(treeLines(owners, 40).length).toBe(flatten(owners).length); // one line a member, in order
});

test("a narrow pane keeps the icon and gives up the word", () => {
  const owners = buildFleet(REX);
  const plain = treeLines(owners, 24).map((l) => stripAnsi(l));
  expect(plain[1]).toMatch(/⠿$/);
  expect(plain[1]).not.toContain("working");
  expect(plain[0]).toMatch(/^◌ ★/);
});

test("a long name is cut with an ellipsis, an owner's at fleet.mate_label_width", () => {
  const long = [pane("x", "A very long owner name indeed here", "shell", "idle")];
  expect(stripAnsi(treeLines(buildFleet(long), 60)[0])).toContain("A very long owner name …");
  useConfigText("[fleet]\nmate_label_width = 8\n");
  expect(stripAnsi(treeLines(buildFleet(long), 60)[0])).toContain("A very …");
});

test("the count line and the selected member's detail", () => {
  const owners = buildFleet(REX);
  expect(counts(flatten(owners))).toBe("2 working · 5 idle · 1 exited");
  const w = flatten(owners).find((m) => m.name === "rigging-d1-draft")!;
  expect(stripAnsi(detail(w, 40))).toBe("rigging-d1-draft: Running ls");
  expect(stripAnsi(detail(flatten(owners)[0], 40))).toBe("first mate: idle");
  expect(detail(undefined, 40)).toBe("");
});

test("dragging reorders owners among owners and a worker among its owner's workers, and nothing else", () => {
  const owners = buildFleet(REX);
  const names = (os: typeof owners) => os.map((o) => o.name);
  const [fm, anchor, rigging, req] = owners;
  // an owner dropped on a later one takes its place (down: after it); dropped on an earlier one, before it
  let order = reorder({}, owners, fm, rigging)!;
  expect(names(applyOrder(owners, order))).toEqual(["Anchor mate", "rigging-mate", "first mate", "rudder-mate"]);
  const now = applyOrder(owners, order); // the pane drags what is on screen, so from and to come from this list
  order = reorder(order, now, now.find((o) => o === now[3] && o.name === req.name)!, now.find((o) => o.name === anchor.name)!)!;
  expect(names(applyOrder(owners, order))).toEqual(["rudder-mate", "Anchor mate", "rigging-mate", "first mate"]);
  // workers: within their owner only
  const [d1, d3, d2] = rigging.workers;
  const w = reorder({}, owners, d2, d1)!;
  expect(applyOrder(owners, w).find((o) => o.name === "rigging-mate")!.workers.map((x) => x.name)).toEqual(["rigging-d2-review", "rigging-d1-draft", "rigging-d3-draft"]);
  expect(reorder({}, owners, d3, fm.workers[0])).toBeUndefined(); // another owner's worker
  expect(reorder({}, owners, d3, rigging)).toBeUndefined(); // an owner
  expect(reorder({}, owners, rigging, rigging)).toBeUndefined();
});

test("something new, or gone, does not disturb a saved order: new things come last", () => {
  const owners = buildFleet(REX);
  const order = { "": ["rudder-mate", "gone-mate", "rigging-mate"] };
  expect(applyOrder(owners, order).map((o) => o.name)).toEqual(["rudder-mate", "rigging-mate", "first mate", "Anchor mate"]);
  expect(applyOrder(owners, {}).map((o) => o.name)).toEqual(owners.map((o) => o.name));
});

test("what is saved is read back; anything unreadable is nothing saved", () => {
  expect(parseSaved('{"order":{"":["a","b"],"rigging-mate":["x"],"bad":3},"names":{"rigging-mate":"RIGGING","x":"","y":4}}')).toEqual({ order: { "": ["a", "b"], "rigging-mate": ["x"] }, names: { "rigging-mate": "RIGGING" } });
  for (const t of ["", "nope", "null", "[1]", "{}"]) expect(parseSaved(t)).toEqual({ order: {}, names: {} });
});

test("a name typed over keeps the original's place, order and key; blank or the original puts it back", () => {
  const owners = buildFleet(REX);
  const rigging = owners.find((o) => o.name === "rigging-mate")!;
  let names = rename({}, owners, rigging, "  RIGGING  ");
  names = rename(names, owners, rigging.workers[0], "drafting D1");
  expect(names).toEqual({ "rigging-mate": "RIGGING", "rigging-mate/rigging-d1-draft": "drafting D1" });
  const shownNames = applyNames(owners, names);
  const r = shownNames.find((o) => o.name === "rigging-mate")!;
  expect(r.alias).toBe("RIGGING");
  expect(r.workers.map((w) => w.alias)).toEqual(["drafting D1", undefined, undefined]);
  const plain = treeLines(shownNames, 50).map((l) => stripAnsi(l));
  expect(plain.some((l) => /^◌ ◆ RIGGING\s+idle ◌$/.test(l))).toBe(true);
  expect(plain.some((l) => /^ ├ drafting D1\s+⠿$/.test(l))).toBe(true);
  expect(plain.join("\n")).not.toContain("rigging-d1-draft");
  expect(rename(names, owners, rigging, "")).toEqual({ "rigging-mate/rigging-d1-draft": "drafting D1" });
  expect(rename(names, owners, rigging, "rigging-mate")).toEqual({ "rigging-mate/rigging-d1-draft": "drafting D1" });
  // dragging still works on the originals
  const order = reorder({}, shownNames, shownNames[2], shownNames[0])!;
  expect(order[""]).toEqual(["rigging-mate", "first mate", "Anchor mate", "rudder-mate"]);
});

test("a task's state is the first word of its status file's last line", () => {
  expect(lastState("working [at=1]: a\nneeds-decision [at=2]: pick one\n")).toBe("needs-decision");
  expect(lastState("needs-decision [at=1]: x\n\ndone [at=3]: PR https://x\n\n")).toBe("done");
  expect(lastState("")).toBeUndefined();
  expect(lastState("???")).toBeUndefined();
  // a second mate's workers, which only have status files: done and waiting show for them too
  const owners = applyLedger(buildFleet(REX), new Map([["rigging-mate/rigging-d3-draft", lastState("done [at=1]: ok")!], ["rigging-mate/rigging-d1-draft", lastState("needs-decision [at=1]: q")!]]));
  const rigging = owners.find((o) => o.name === "rigging-mate")!;
  expect(rigging.workers.map((w) => w.state)).toEqual(["blocked", "done", "exited"]);
});

test("a drop below the list lands at the end of the dragged row's group; above it, at the start; never in another group", () => {
  const owners = buildFleet(REX); // first mate(+1 worker), Anchor, rigging-mate(+3), rudder
  const flat = flatten(owners);
  const [fm, anchor, rigging, req] = owners;
  const n = flat.length;
  expect(dropTarget(owners, anchor, n)).toBe(req); // below the last row: the last owner
  expect(dropTarget(owners, req, -1)).toBe(fm);
  expect(dropTarget(owners, fm, flat.indexOf(rigging.workers[1]))).toBe(rigging); // on a worker: its owner
  const d1 = rigging.workers[0], d2 = rigging.workers[2];
  expect(dropTarget(owners, d1, n)).toBe(d2); // below the list: its owner's last worker
  expect(dropTarget(owners, d2, 0)).toBe(d1); // above: its first
  expect(dropTarget(owners, d1, flat.indexOf(anchor))).toBe(d1); // on another owner's row, above its own: the first
  // the same, saved and read back: dropping the first owner below the list puts it last
  const o = reorder({}, owners, fm, dropTarget(owners, fm, n)!)!;
  expect(applyOrder(owners, o).map((x) => x.name)).toEqual(["Anchor mate", "rigging-mate", "rudder-mate", "first mate"]);
  const w = reorder({}, owners, d1, dropTarget(owners, d1, n)!)!;
  expect(applyOrder(owners, w).find((x) => x.name === "rigging-mate")!.workers.map((x) => x.name)).toEqual(["rigging-d3-draft", "rigging-d2-review", "rigging-d1-draft"]);
});

test("the drop line sits above the row the dragged one will be before, or under the row it will follow (an owner's workers included)", () => {
  const owners = buildFleet(REX);
  const flat = flatten(owners);
  const [fm, anchor, rigging, req] = owners;
  expect(dropLine(owners, req, anchor)).toBe(flat.indexOf(anchor)); // moving up: above it
  expect(dropLine(owners, fm, rigging)).toBe(flat.indexOf(rigging) + 1 + rigging.workers.length); // moving down: under its workers
  expect(dropLine(owners, fm, req)).toBe(flat.length); // the very bottom
  expect(dropLine(owners, rigging.workers[0], rigging.workers[2])).toBe(flat.indexOf(rigging.workers[2]) + 1);
  expect(dropLine(owners, rigging.workers[2], rigging.workers[0])).toBe(flat.indexOf(rigging.workers[0]));
  expect(dropLine(owners, fm, fm)).toBeUndefined();
});

test("which agent program, model and effort: from what the pane reports, then Firstmate's record; 'default' says nothing", () => {
  expect(toolOf("claude-code")).toBe("claude");
  expect(toolOf("codex")).toBe("codex");
  expect(toolOf("codex-cli")).toBe("codex");
  expect(toolOf(undefined)).toBeUndefined();
  const seen = REX.map((b) => (b.blockLabel.endsWith("rigging-d1-draft") ? { ...b, app: "claude-code" } : b));
  const meta = new Map([
    ["rigging-mate/rigging-d1-draft", { harness: "codex", model: "gpt-6.2-sol", effort: "high" }],
    ["rigging-mate/rigging-d3-draft", { harness: "claude", model: "default", effort: "default" }],
    ["rigging-mate", { harness: "claude", model: "claude-sonnet-5-5", effort: "medium" }],
  ]);
  const owners = applyMeta(buildFleet(seen), meta);
  const rigging = owners.find((o) => o.name === "rigging-mate")!;
  expect(rigging.workers.map((w) => [w.tool, w.model, w.effort])).toEqual([["codex", "gpt-6.2-sol", "high"], ["claude", undefined, undefined], [undefined, undefined, undefined]]);
  expect([rigging.tool, modelText(rigging)]).toEqual(["claude", "sonnet-5.5 · medium"]);
  expect(modelText(rigging.workers[1])).toBe("");
  expect(buildFleet(seen).find((o) => o.name === "rigging-mate")!.workers[0].tool).toBe("claude"); // before the record: what it reports
});

test("a mate with questions held for the captain is waiting, however idle its pane looks; a mate with none is not", () => {
  const owners = buildFleet(REX);
  const held = applyHolds(owners, new Map([["rigging-mate", ["Owner calls on the drafts", "Second call"]]]));
  const rigging = held.find((o) => o.name === "rigging-mate")!;
  expect(rigging.state).toBe("blocked");
  expect(rigging.msg).toBe("2 open for you: Owner calls on the drafts; Second call");
  expect(held.find((o) => o.name === "rudder-mate")!.state).toBe("idle");
  expect(rigging.workers.map((w) => w.state)).toEqual(["working", "idle", "exited"]); // its workers are not touched
  expect(applyHolds(owners, new Map([["first mate", ["x"]]])).find((o) => o.kind === "firstmate")!.state).toBe("idle"); // the first mate has none of its own
});

test("the tree: icon beside the agent, model and effort in darker text where there is room, workers quieter than owners", () => {
  const owners = applyMeta(buildFleet(REX.map((b) => ({ ...b, app: "claude-code" }))), new Map([["rigging-mate/rigging-d1-draft", { harness: "codex", model: "claude-sonnet-5-5", effort: "medium" }]]));
  // by default a worker keeps its state's colour (working: green); owners are bold and a worker is not
  const d0 = treeLines(owners, 60).findIndex((l) => stripAnsi(l).includes("rigging-d1-draft"));
  expect(treeLines(owners, 60)[d0]).toContain("157;255;101");
  expect(treeLines(owners, 60)[d0]).toContain("\x1b[38;2;157;255;101m⠿");
  useConfigText("[fleet]\ndim_workers = true\n");
  const lines = treeLines(owners, 60);
  const plain = lines.map((l) => stripAnsi(l));
  expect(plain[0]).toMatch(/^◌ ★ ✻ first mate\s+idle ◌$/);
  const d1 = plain.findIndex((l) => l.includes("rigging-d1-draft"));
  expect(plain[d1]).toMatch(/^ ├  ◈ rigging-d1-draft\s+sonnet-5\.5 · medium\s+⠿$/);
  for (const l of lines) expect(width(l)).toBe(60);
  // narrow: the model goes, the name and state stay
  expect(stripAnsi(treeLines(owners, 34)[d1])).not.toContain("sonnet");
  expect(stripAnsi(treeLines(owners, 34)[d1])).toContain("rigging-d1-draft");
  // owners are bold; a worker's name is not, and its state word is quiet unless it asks something
  expect(lines[0]).toContain("\x1b[1m");
  const worker = lines[d1];
  expect(worker).not.toContain("\x1b[1m"); // dim_workers: not bold
  expect(worker.endsWith("\x1b[38;2;109;109;109m⠿\x1b[0m")).toBe(true); // its state icon, at the right edge, greyed (palette.muted #6d6d6d), not the working green
  useConfigText("[fleet]\nworker_row = [\"state_icon\", \"branch\", \"agent_icon\", \"name\"]\n");
  expect(stripAnsi(treeLines(owners, 60)[d1])).not.toContain("sonnet");
  expect(treeLines(owners, 60)[d1]).toContain("157;255;101"); // working green again
});

test("the model text is dark against the name, and fleet.model_color changes it", () => {
  const owners = applyMeta(buildFleet(REX), new Map([["rigging-mate", { harness: "claude", model: "claude-sonnet-5-5", effort: "medium" }]]));
  const line = () => treeLines(owners, 60).find((l) => stripAnsi(l).includes("rigging-mate"))!;
  expect(line()).toContain("\x1b[38;2;72;72;72msonnet-5.5 · medium"); // #484848
  useConfigText('[fleet]\nmodel_color = "#ff0000"\n');
  expect(line()).toContain("\x1b[38;2;255;0;0msonnet-5.5 · medium");
});

test("a worker shows its state as an icon only, in the state's colour; a mate always has the word; a worker_row with state_word brings the word back", () => {
  const owners = buildFleet(REX);
  const plain = () => treeLines(owners, 60).map((l) => stripAnsi(l));
  expect(plain().filter((l) => /^ {2}[├└]/.test(l)).every((l) => !/working|idle|done|waiting|exited/.test(l))).toBe(true);
  expect(plain().filter((l) => /^[★◆]/.test(l)).every((l) => /(working|idle|done|waiting|exited)$/.test(l))).toBe(true);
  useConfigText('[fleet]\nworker_row = ["state_icon", "branch", "name", "state_word"]\n');
  expect(plain().find((l) => l.includes("rigging-d1-draft"))).toMatch(/^⠿ {2}├ rigging-d1-draft\s+working$/);
});

test("the selected row has one background all along, not reversed colours that change mid-line", () => {
  const owners = buildFleet(REX.map((b) => ({ ...b, app: "claude-code" })));
  const sel = flatten(owners)[1];
  const text = treeLines(owners, 50, sel)[1];
  expect(text).not.toContain("\x1b[7m");
  expect(text.startsWith("\x1b[48;2;97;97;97m")).toBe(true); // palette.border
  // after every colour reset inside the row the same background is set again
  const resets = text.split("\x1b[0m").length - 1;
  expect(text.split("\x1b[48;2;97;97;97m").length - 1).toBe(resets); // one at the start and after every reset but the last
  expect(stripAnsi(text)).toBe(stripAnsi(treeLines(owners, 50)[1]));
  expect(width(text)).toBe(50);
  // the dark model text would vanish on the highlight: it is the plain text colour there
  const withModel = applyMeta(owners, new Map([["rigging-mate", { harness: "claude", model: "claude-sonnet-5-5", effort: "medium" }]]));
  const rigging = flatten(withModel).find((m) => m.name === "rigging-mate")!;
  const line = treeLines(withModel, 60, rigging)[flatten(withModel).findIndex((m) => m.name === rigging.name)];
  expect(line).toContain("\x1b[38;2;237;236;238msonnet-5.5");
  expect(line).not.toContain("\x1b[38;2;72;72;72m");
});

test("a mate or the first mate whose record says nothing shows the model its newest session runs; a recorded model stands; codex is left alone", () => {
  const owners = applyMeta(buildFleet(REX.map((b) => ({ ...b, app: "claude-code" }))), new Map([
    ["rigging-mate", { harness: "claude", model: "default", effort: "default" }],
    ["rudder-mate", { harness: "claude", model: "claude-opus-5-5" }],
    ["rigging-mate/rigging-d1-draft", { harness: "codex" }],
  ]));
  const running = new Map([[FIRST, "claude-fable-5-2"], ["mate:rigging-mate", "claude-sonnet-5-5"], ["mate:rudder-mate", "claude-sonnet-5-5"], ["rigging-mate/rigging-d1-draft", "claude-sonnet-5-5"], ["rigging-mate/rigging-d3-draft", "claude-haiku-5-5"]]);
  const got = applyModels(owners, running);
  const by = (n: string) => flatten(got).find((m) => m.name === n)!;
  expect(modelText(by("first mate"))).toBe("fable-5.2");
  expect(modelText(by("rigging-mate"))).toBe("sonnet-5.5"); // 'default' in its record
  expect(modelText(by("rudder-mate"))).toBe("opus-5.5"); // recorded: stands
  expect(modelText(by("rigging-d1-draft"))).toBe(""); // codex: the Claude logs say nothing of it
  expect(modelText(by("rigging-d3-draft"))).toBe("haiku-5.5");
  expect(modelText(by("Anchor mate"))).toBe(""); // nothing known
});

test("a worker's name is pure white and bold, apart from its dark model text; fleet.name_color changes it", () => {
  const owners = applyMeta(buildFleet(REX), new Map([["rigging-mate/rigging-d1-draft", { harness: "claude", model: "claude-sonnet-5-5" }]]));
  const line = () => treeLines(owners, 60).find((l) => stripAnsi(l).includes("rigging-d1-draft"))!;
  expect(line()).toContain("\x1b[38;2;255;255;255m\x1b[1mrigging-d1-draft");
  expect(line()).toContain("\x1b[38;2;72;72;72msonnet-5.5");
  useConfigText('[fleet]\nname_color = "#00ff00"\n');
  expect(line()).toContain("\x1b[38;2;0;255;0m\x1b[1mrigging-d1-draft");
});

test("a /model switch in a session's log is the model it runs until the agent next replies", () => {
  const t = new Tokens() as any;
  const line = (o: object) => t.line(JSON.stringify({ sessionId: "s1", cwd: "/home/mate", timestamp: "2026-12-19T19:00:00Z", ...o }));
  const assistant = (model: string, id: string) => line({ type: "assistant", requestId: id, message: { id, model, usage: { input_tokens: 1, output_tokens: 1 } } });
  assistant("claude-sonnet-5-5", "a");
  expect(t.latestIn("/home/mate").model).toBe("claude-sonnet-5-5");
  line({ type: "user", message: { role: "user", content: "<local-command-stdout>Set model to `Opus 5.5` and saved as your default for new sessions\u001b[2m\u001b[22m</local-command-stdout>" } });
  expect(t.latestIn("/home/mate").model).toBe("claude-opus-5-5");
  assistant("claude-opus-5-5", "b");
  expect(t.latestIn("/home/mate").model).toBe("claude-opus-5-5");
  line({ type: "user", message: { role: "user", content: "<local-command-stdout>Set model to `Haiku 5.5`</local-command-stdout>" } });
  expect(t.latestIn("/home/mate").model).toBe("claude-haiku-5-5");
  expect(modelFromName("Fable 5.2")).toBe("claude-fable-5-2");
  expect(modelFromName("Some Other 1")).toBe("some other 1");
});

test("everything a row shows is a setting: which parts, in what order, the icons, words, colours, glyphs and model style", () => {
  const owners = applyMeta(buildFleet(REX.map((b) => ({ ...b, app: "claude-code" }))), new Map([["rigging-mate/rigging-d1-draft", { harness: "codex", model: "claude-sonnet-5-5", effort: "medium" }]]));
  const rows = (w = 60) => treeLines(owners, w).map((l) => stripAnsi(l));
  const d1 = () => rows().find((l) => l.includes("rigging-d1-draft"))!;
  // the parts and their places: the agent icon and the state at the right edge, no model
  useConfigText('[fleet]\nworker_row = ["branch", "name", "agent_icon", "state_icon"]\n');
  expect(d1()).toMatch(/^ ├ rigging-d1-draft\s+◈ ⠿$/);
  // owners likewise
  useConfigText('[fleet]\nfirst_mate_row = ["name", "state_word", "state_icon"]\n');
  expect(rows()[0]).toMatch(/^first mate\s+idle ◌$/);
  // icons, words, glyphs, marks, the nesting, model style and effort
  useConfigText('[fleet]\nstate_icons = ["W", "I", "?", "D"]\nstate_words = ["busy", "free"]\nfirst_mate_mark = "#"\nmate_mark = "@"\nbranch_mid = "+"\nbranch_last = "`"\nworker_indent = "--"\ntool_icons = ["codex=X", "claude=C"]\nmodel_style = "raw"\nshow_effort = false\nworker_row = ["state_icon", "branch", "agent_icon", "name", "model", "state_word"]\n');
  const r = rows();
  expect(r[0]).toMatch(/^I #\s+C first mate\s+free I$/);
  expect(r.find((l) => l.includes("rigging-d1-draft"))).toMatch(/^W --\+ X rigging-d1-draft\s+claude-sonnet-5-5\s+busy$/);
  expect(r.find((l) => l.includes("fix-login-redirect"))).toContain("--`"); // an owner's last worker
  // colours: a state's colour is a theme role; names, marks, branches, models are colours
  useConfigText('[fleet]\nstate_colors = ["error", "info"]\nfirst_mate_color = "#010203"\nbranch_color = "#040506"\nname_color = "#070809"\nmodel_color = "#0a0b0c"\ntool_colors = ["codex=error"]\n');
  const raw = treeLines(owners, 60);
  const d1raw = raw.find((l) => stripAnsi(l).includes("rigging-d1-draft"))!;
  expect(d1raw).toContain("\x1b[38;2;255;103;103m⠿"); // working = error red
  expect(d1raw).toContain("\x1b[38;2;4;5;6m"); // branch
  expect(d1raw).toContain("\x1b[38;2;7;8;9m\x1b[1mrigging-d1-draft");
  expect(d1raw).toContain("\x1b[38;2;10;11;12msonnet-5.5");
  expect(d1raw).toContain("\x1b[38;2;255;103;103m◈"); // the codex icon's colour
  expect(raw[0]).toContain("\x1b[38;2;1;2;3m★");
  // what is not in the lists is not shown, and a state without an entry falls back to its default
  useConfigText('[fleet]\nstate_icons = ["W"]\n');
  expect(rows()[0]).toMatch(/^◌ /);
  // the model style, pretty
  useConfigText('[fleet]\nmodel_style = "pretty"\n');
  expect(d1()).toContain("Sonnet 5.5 · medium");
  // the selection colour and the widest names
  useConfigText('[fleet]\nselection_color = "#102030"\nworker_label_width = 8\n');
  const sel = flatten(owners)[1];
  expect(treeLines(owners, 60, sel)[1].startsWith("\x1b[48;2;16;32;48m")).toBe(true);
  expect(rows().find((l) => l.includes("rigging…"))).toBeDefined();
});

test("the first mate, a second mate and a worker each have their own row setting; by default a mate shows its state on both sides and a worker on the right only", () => {
  const owners = buildFleet(REX);
  const rows = () => treeLines(owners, 50).map((l) => stripAnsi(l));
  const [fm, , rigging] = [0, 1, 2].map((i) => rows().find((l) => l.includes(["first mate", "Anchor mate", "rigging-mate"][i]))!);
  expect(fm).toMatch(/^◌ ★ first mate\s+idle ◌$/);
  expect(rigging).toMatch(/^◌ ◆ rigging-mate\s+idle ◌$/);
  expect(rows().find((l) => l.includes("rigging-d1-draft"))).toMatch(/^ ├ rigging-d1-draft\s+⠿$/);
  useConfigText('[fleet]\nfirst_mate_row = ["name"]\nmate_row = ["branch", "name", "state_icon"]\nworker_row = ["state_icon", "name"]\n');
  expect(rows().find((l) => l.includes("first mate"))).toMatch(/^first mate\s*$/);
  expect(rows().find((l) => l.includes("rigging-mate"))).toMatch(/^◆ rigging-mate\s+◌$/);
  expect(rows().find((l) => l.includes("rigging-d1-draft"))).toMatch(/^⠿ rigging-d1-draft\s*$/);
});

test("odd settings never break a row: an empty list, a repeated part, a part with nothing to show, a narrow pane", () => {
  const owners = buildFleet(REX);
  for (const cfgText of [
    "[fleet]\nmate_row = []\nworker_row = []\nfirst_mate_row = []\n",
    '[fleet]\nmate_row = ["name", "name", "state_word", "state_word"]\n',
    '[fleet]\nworker_row = ["model", "agent_icon", "state_word"]\n', // no name at all
    '[fleet]\nstate_icons = []\nstate_words = []\nstate_colors = []\ntool_icons = []\n',
  ]) {
    useConfigText(cfgText);
    for (const w of [80, 30, 12, 3, 1]) for (const l of treeLines(owners, w)) expect(width(l)).toBe(w);
  }
});

test("an agent's picture is stored once, drawn in cells that measure like text, and only where asked for", () => {
  const w = (rows: string[]) => rows.map((r) => width(r));
  const fleet = () => {
    const o = buildFleet(REX);
    flatten(o).forEach((m) => (m.tool = "claude"));
    return o;
  };
  const before = treeLines(fleet(), 60);
  // Text mode: nothing to store, the characters stay.
  expect(sendImages(false)).toBe("");
  expect(before.some((l) => stripAnsi(l).includes("✻"))).toBe(true);

  useConfigText('[fleet]\nicon_mode = "kitty"\n');
  const out = sendImages(true, true);
  // Each picture is sent as chunks of at most 4096 base64 characters, then placed
  // over one cell (icon_cells), with replies switched off.
  expect(out).toContain("\x1b_Ga=t,f=100,i=");
  expect(out).toContain("U=1,c=1,r=1,q=2"); // half the old two-cell size
  expect(placeholder(1, 1).length).toBeLessThan(placeholder(1, 2).length);
  expect([...out.matchAll(/\x1b_G([^;]*);([^\x1b]*)\x1b\\/g)].every((m) => m[2].length <= 4096)).toBe(true);
  expect(sendImages(true)).toBe(""); // unchanged: not sent again

  const after = treeLines(fleet(), 60);
  const mate = after.find((l) => stripAnsi(l).includes("rigging-mate"))!;
  expect(mate).toContain("\u{10EEEE}");
  expect(stripAnsi(mate)).not.toContain("✻");
  expect(w(after.map((l) => l))).toEqual(w(before.map((l) => l))); // the picture takes two cells, the row is still the pane's width
});

test("a placeholder is as wide as its cells and carries the picture's id as a colour", () => {
  const p = placeholder(0x4c0001, 2);
  expect(width(p)).toBe(2);
  expect(p).toContain("\x1b[38;2;76;0;1m");
  expect(width(placeholder(5, 99))).toBe(8); // never more cells than the mark table has
  expect(transmit(3, new Uint8Array([1, 2, 3]), 2)).toContain("i=3");
});

test("a picture that is missing, or a file that is not a PNG, leaves the character", () => {
  useConfigText('[fleet]\nicon_mode = "kitty"\ntool_images = ["claude=nope/missing.png", "codex=README.md"]\n');
  expect(sendImages(true, true)).toBe("");
  const o = buildFleet(REX);
  flatten(o).forEach((m) => (m.tool = "claude"));
  expect(treeLines(o, 60).some((l) => l.includes("\u{10EEEE}"))).toBe(false);
  expect(treeLines(o, 60).some((l) => stripAnsi(l).includes("✻"))).toBe(true);
  expect(loadPng("README.md")).toBeUndefined();
  sendImages(false);
});

test("the Codex icon is pure white by default, and a tool colour may be a theme name or a hex value", () => {
  expect(toolColor("codex")).toBe("#ffffff");
  expect(toolColor("claude")).not.toBe("#ffffff");
  useConfigText('[fleet]\ntool_colors = ["codex=#112233", "claude=error"]\n');
  expect(toolColor("codex")).toBe("#112233");
  expect(toolColor("claude")).not.toBe("#112233");
});

test("a task with a keyed decision still open is waiting, whatever it said last", () => {
  const log = (...l: string[]) => l.join("\n") + "\n";
  expect(taskState(log("needs-decision [key=choice] [at=1]: pick", "working [at=2]: carrying on"))).toBe("needs-decision");
  expect(taskState(log("needs-decision [key=choice]: pick", "working: on", "resolved [key=choice]: done that"))).toBe("resolved"); // not asking: the pane's own state shows
  // two open, one resolved: the other still asks
  expect(taskState(log("needs-decision [key=a]: x", "blocked [key=b]: y", "resolved [key=a]: ok", "working: on"))).toBe("needs-decision");
  expect(taskState(log("needs-decision [key=a]: x", "done: PR https://x"))).toBe("done"); // a finished task closes its asks
  expect(taskState(log("working: on"))).toBe("working");
});

test("a task of the same name in two homes keeps each home's records", () => {
  const alpha = (label: string) => `fm-2ndmate-alpha-aaaaaaaa-${label}`;
  const beta = (label: string) => `fm-2ndmate-beta-bbbbbbbb-${label}`;
  const seen = [
    pane("alpha", "mate", alpha("alpha"), "idle"),
    pane("alpha", "repeated", alpha("repeated"), "idle"),
    pane("beta", "mate", beta("beta"), "idle"),
    pane("beta", "repeated", beta("repeated"), "idle"),
  ];
  const ledger = new Map<string, string | null>([["alpha/repeated", "done"], ["beta/repeated", "needs-decision"]]);
  const meta = new Map([["alpha/repeated", { harness: "claude", model: "claude-haiku-5-5" }], ["beta/repeated", { harness: "codex", model: "gpt-6.2-sol" }]]);
  const owners = applyMeta(applyLedger(buildFleet(seen), ledger), meta);
  const w = (o: string) => owners.find((x) => x.name === o)!.workers[0];
  expect([w("alpha").state, w("alpha").tool, w("alpha").model]).toEqual(["done", "claude", "claude-haiku-5-5"]);
  expect([w("beta").state, w("beta").tool, w("beta").model]).toEqual(["blocked", "codex", "gpt-6.2-sol"]);
  // the first mate's worker of that name, in the main home, is neither
  const first = applyLedger(buildFleet([pane("chief-of-staff", "w", "fm-firstmate-cccccccc-repeated", "idle"), pane("chief-of-staff", "m", "shell", "idle")]), ledger);
  expect(flatten(first).find((m) => m.task === "repeated")!.state).toBe("idle");
});

test("the model shown is a session someone is in, not a print-mode one in the same directory", () => {
  const t = new Tokens() as any;
  const line = (o: object) => t.line(JSON.stringify({ cwd: "/home/first", timestamp: "2026-12-19T19:00:00Z", ...o }));
  const assistant = (sid: string, model: string, ts: string, entrypoint: string) =>
    line({ sessionId: sid, entrypoint, timestamp: ts, type: "assistant", requestId: sid, message: { id: sid, model, usage: { input_tokens: 1, output_tokens: 1 } } });
  assistant("interactive", "claude-opus-5-5", "2026-12-19T19:00:00Z", "cli");
  assistant("engine", "claude-haiku-5-5", "2026-12-19T19:05:00Z", "sdk-cli");
  expect(t.latestIn("/home/first", true).model).toBe("claude-haiku-5-5"); // newest, whoever it is
  expect(t.latestIn("/home/first", true, true).model).toBe("claude-opus-5-5");
});

// ---- alignment and hover ----
// Mates and workers carrying agents of different programs and models, so the columns have something to line up.
const aligned = () =>
  applyMeta(
    buildFleet(REX.map((b) => ({ ...b, app: "claude-code" }))),
    new Map([
      ["rigging-mate/rigging-d1-draft", { harness: "codex", model: "gpt-5", effort: "high" }],
      ["rigging-mate/rigging-d3-draft", { harness: "claude", model: "claude-sonnet-5-5", effort: "medium" }],
      ["rigging-mate", { harness: "claude", model: "claude-opus-5-5", effort: "max" }],
    ]),
  );
const col = (lines: string[], needle: string, from = 0) => lines.map((l) => stripAnsi(l)).filter((l) => l.includes(needle)).map((l) => l.indexOf(needle, from));

test("the agent icons line up in one column down the pane, across mates and workers", () => {
  const lines = treeLines(aligned(), 70).map((l) => stripAnsi(l));
  const icons = lines.map((l) => [...l].findIndex((ch) => ch === "✻" || ch === "◈")).filter((i) => i >= 0);
  expect(icons.length).toBeGreaterThan(2);
  expect(new Set(icons).size).toBe(1);
  useConfigText("[fleet]\nalign_agent_icons = false\n");
  const loose = treeLines(aligned(), 70).map((l) => stripAnsi(l));
  const at = loose.map((l) => [...l].findIndex((ch) => ch === "✻" || ch === "◈")).filter((i) => i >= 0);
  expect(new Set(at).size).toBeGreaterThan(1); // off puts them back where each row's own parts leave them
});

test("the model text lines up in one column down the pane, and a row that cannot fit it there still shows it", () => {
  const lines = treeLines(aligned(), 70).map((l) => stripAnsi(l));
  const starts = lines.map((l) => l.search(/(sonnet|opus|gpt)-5/)).filter((i) => i >= 0);
  expect(starts.length).toBeGreaterThan(2);
  expect(new Set(starts).size).toBe(1);
  for (const l of lines) expect(width(l)).toBe(70);
  useConfigText("[fleet]\nalign_models = false\n");
  const loose = treeLines(aligned(), 70).map((l) => stripAnsi(l)).map((l) => l.search(/(sonnet|opus|gpt)-5/)).filter((i) => i >= 0);
  expect(new Set(loose).size).toBeGreaterThan(1);
  // narrow: the column is wider than the pane, so each row falls back to its model right after its name
  const narrow = treeLines(aligned(), 44).map((l) => stripAnsi(l));
  for (const l of narrow) expect(width(l)).toBe(44);
  expect(col(narrow, "sonnet").length + col(narrow, "opus").length).toBeGreaterThan(0);
});

// ---- the model below the name ----
test("fleet.model_position = below writes each model on a line under its name, starting where the name does", () => {
  const inline = treeRows(aligned(), 70);
  expect(inline.of).toEqual(flatten(aligned()).map((_, i) => i)); // the default: one line a member
  useConfigText('[fleet]\nmodel_position = "below"\n');
  const owners = aligned();
  const { lines, of } = treeRows(owners, 70);
  const plain = lines.map((l) => stripAnsi(l));
  for (const l of lines) expect(width(l)).toBe(70);
  let checked = 0;
  flatten(owners).forEach((m, i) => {
    const [row, under, ...more] = plain.filter((_, l) => of[l] === i);
    expect(more).toEqual([]);
    expect(row).toContain(m.name);
    expect(row).toMatch(/[✻◈]/); // the icon stays beside the name
    expect(row).not.toMatch(/(sonnet|opus|gpt)-5/);
    expect(under !== undefined).toBe(!!m.model);
    if (under === undefined) return;
    checked++;
    expect(under).not.toMatch(/[✻◈]/);
    expect(under.search(/(sonnet|opus|gpt)-5/)).toBe(row.indexOf(m.name));
  });
  expect(checked).toBe(3);
});

test("below: the tree line runs past a worker with another under it, not the last, and fleet.branch_pipe is a setting", () => {
  useConfigText('[fleet]\nmodel_position = "below"\nbranch_pipe = "!"\n');
  const owners = applyModels(buildFleet(REX), new Map(["rigging-mate/rigging-d1-draft", "rigging-mate/rigging-d2-review"].map((k) => [k, "claude-opus-5-5"])));
  const { lines, of } = treeRows(owners, 60);
  const under = (name: string) => stripAnsi(lines[of.lastIndexOf(flatten(owners).findIndex((m) => m.name === name))]);
  expect(under("rigging-d1-draft")).toMatch(/^ ! +opus-5\.5\s*$/);
  expect(under("rigging-d2-review")).toMatch(/^   opus-5\.5\s*$/); // the last: no tree line
  expect(lines.length).toBe(flatten(owners).length + 2);
});
