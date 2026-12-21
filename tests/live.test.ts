import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useConfigText } from "../src/lib/config";
import { RexEvents, Watches, debounced, isFile, isRecord, lines, relevantEvent } from "../src/lib/live";

afterEach(() => useConfigText(undefined));

const ev = (type: string, extra: object = {}) => JSON.stringify({ type: "session_event", payload: { session_id: "session:s1", event: { type, payload: extra } } });

test("the events that change the fleet are relevant; client joins, owner changes and junk are not", () => {
  for (const t of ["block_created", "block_closed", "window_created", "window_label_changed", "active_window_changed", "session_view_changed"]) expect(relevantEvent(ev(t)), t).toBe(true);
  for (const t of ["client_connected", "client_disconnected", "block_owner_changed"]) expect(relevantEvent(ev(t)), t).toBe(false);
  expect(relevantEvent(JSON.stringify({ type: "session_created", payload: { session: { session_id: "session:s1", label: "x" } } }))).toBe(true);
  expect(relevantEvent(JSON.stringify({ type: "session_destroyed", payload: { session_id: "session:s1" } }))).toBe(true);
  expect(relevantEvent(JSON.stringify({ type: "client_joined", payload: {} }))).toBe(false);
  expect(relevantEvent("not json")).toBe(false);
  expect(relevantEvent("")).toBe(false);
});

test("lines() keeps a half line until the rest of it arrives", () => {
  const a = lines('{"a":1}\n{"b"', "");
  expect(a.done).toEqual(['{"a":1}']);
  const b = lines(':2}\n', a.rest);
  expect(b.done).toEqual(['{"b":2}']);
  expect(b.rest).toBe("");
});

test("debounced() runs once after a burst, and reads its delay each time", async () => {
  let n = 0;
  let ms = 20;
  const d = debounced(() => n++, () => ms);
  d(); d(); d();
  expect(n).toBe(0);
  await Bun.sleep(60);
  expect(n).toBe(1);
  ms = 0;
  d();
  await Bun.sleep(15);
  expect(n).toBe(2);
});

test("isRecord takes task records and the ledger, not scratch files", () => {
  expect(isRecord("t1.status")).toBe(true);
  expect(isRecord("t1.meta")).toBe(true);
  expect(isRecord("fleet-ledger.jsonl")).toBe(true);
  expect(isRecord(".t1.status")).toBe(false);
  expect(isRecord("t1.status.123.tmp")).toBe(false);
  expect(isRecord("t1.log")).toBe(false);
});

test("Watches sees an atomic rename of the watched file, ignores others, and live.watch_files = false turns it off", async () => {
  const dir = mkdtempSync(join(tmpdir(), "muster-live-"));
  try {
    let n = 0;
    const w = new Watches(() => n++, isFile(join(dir, "pick")));
    expect(w.sync([dir])).toBe(true);
    writeFileSync(join(dir, "pick.1.tmp"), "a\n");
    renameSync(join(dir, "pick.1.tmp"), join(dir, "pick"));
    await Bun.sleep(150);
    expect(n).toBeGreaterThan(0);
    const seen = n;
    writeFileSync(join(dir, "other"), "x");
    await Bun.sleep(150);
    expect(n).toBe(seen);
    useConfigText("[live]\nwatch_files = false\n");
    expect(w.sync([dir])).toBe(false);
    writeFileSync(join(dir, "pick"), "b\n");
    await Bun.sleep(150);
    expect(n).toBe(seen);
    w.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Watches reports a directory that is not there, and picks it up once it is", () => {
  const dir = mkdtempSync(join(tmpdir(), "muster-live-"));
  try {
    const w = new Watches(() => {}, () => true);
    const later = join(dir, "later");
    expect(w.sync([later])).toBe(false);
    require("node:fs").mkdirSync(later);
    expect(w.sync([later])).toBe(true);
    w.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const fake = (text: string, starts: { n: number }) => () => {
  starts.n++;
  return { stdout: new Response(text).body, exited: Promise.resolve(0), kill() {} } as any;
};

test("RexEvents calls back for relevant events only, and starts the stream again after it ends (live.reconnect_ms, live.debounce_ms)", async () => {
  useConfigText("[live]\ndebounce_ms = 0\nreconnect_ms = 500\n");
  const starts = { n: 0 };
  let n = 0;
  const e = new RexEvents(() => n++, fake(ev("client_connected") + "\n" + ev("session_view_changed", { revision: 2 }) + "\n", starts));
  e.start();
  await Bun.sleep(100);
  expect(n).toBeGreaterThan(0);
  expect(starts.n).toBe(1);
  await Bun.sleep(600);
  expect(starts.n).toBeGreaterThan(1); // the stream ended, so it was started again
  e.stop();
});

test("live.rex_events = false never starts the stream", async () => {
  useConfigText("[live]\nrex_events = false\nreconnect_ms = 500\n");
  const starts = { n: 0 };
  const e = new RexEvents(() => {}, fake("", starts));
  e.start();
  await Bun.sleep(50);
  expect(starts.n).toBe(0);
  expect(e.up).toBe(false);
  e.stop();
});
