// Reacting instead of polling: Rex's event stream for what Rex knows, and file
// watches for the shared selection file and Firstmate's records. Both only say
// "look again now"; what to look at is still read the usual way, and the timers
// in muster.ts stay as the fallback when either is down (settings: [live]).
//
// What the stream carries (checked against a running Rex, rex events --json):
// session_created/destroyed, and per session block_created/closed,
// window_created/label_changed, active_window_changed (the tab in front), and
// session_view_changed (a revision bump for any other layout change: a block's
// label, the focused pane). client_connected/disconnected and
// block_owner_changed are not changes to the fleet. What it does not carry:
// what an agent is doing (working, idle), which stays on fleet.refresh_ms.

import { watch, type FSWatcher } from "node:fs";
import { basename } from "node:path";
import { cfg } from "./config";
import { spawnEvents } from "./rex";

const TOP = new Set(["session_created", "session_destroyed"]);
const INNER = new Set(["block_created", "block_closed", "block_label_changed", "window_created", "window_closed", "window_label_changed", "active_window_changed", "session_view_changed"]);

// Does one line of `rex events --json` change what the Fleet pane shows?
export function relevantEvent(line: string): boolean {
  let e: any;
  try {
    e = JSON.parse(line);
  } catch {
    return false;
  }
  if (TOP.has(e?.type)) return true;
  return e?.type === "session_event" && INNER.has(e?.payload?.event?.type);
}

// Run `fn` once, `ms` after the last call.
export function debounced(fn: () => void, ms: () => number): () => void {
  let t: ReturnType<typeof setTimeout> | undefined;
  return () => {
    if (t) clearTimeout(t);
    t = setTimeout(() => {
      t = undefined;
      fn();
    }, ms());
  };
}

// The relevant events of a stream's text, across chunks: `rest` is the line not finished yet.
export function lines(chunk: string, rest: string): { done: string[]; rest: string } {
  const all = (rest + chunk).split("\n");
  return { rest: all.pop() ?? "", done: all.filter(Boolean) };
}

// Follow the event stream, calling `onEvent` (debounced) for each relevant one;
// restart it live.reconnect_ms after it ends. `up` is whether it is running now.
export class RexEvents {
  up = false;
  private stopped = false;
  private proc: ReturnType<typeof spawnEvents> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ping: () => void;

  // `spawn` starts the stream: Rex's own, unless a test gives another.
  constructor(onEvent: () => void, private spawn: () => ReturnType<typeof spawnEvents> = spawnEvents) {
    this.ping = debounced(() => cfg().live.rex_events && onEvent(), () => cfg().live.debounce_ms);
  }

  start() {
    if (this.stopped || this.proc || !cfg().live.rex_events) return this.retry();
    let proc: ReturnType<typeof spawnEvents>;
    try {
      proc = this.spawn();
    } catch {
      return this.retry();
    }
    this.proc = proc;
    this.up = true;
    void (async () => {
      let rest = "";
      try {
        for await (const chunk of proc.stdout as unknown as AsyncIterable<Uint8Array>) {
          const got = lines(Buffer.from(chunk).toString("utf8"), rest);
          rest = got.rest;
          if (got.done.some(relevantEvent)) this.ping();
        }
      } catch {
        // the stream broke: same as it ending
      }
      await proc.exited;
      this.up = false;
      this.proc = undefined;
      // Whatever happened while it was down is looked at once it is back.
      if (!this.stopped) {
        this.ping();
        this.retry();
      }
    })();
  }

  private retry() {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.start();
    }, cfg().live.reconnect_ms);
  }

  stop() {
    this.stopped = true;
    this.up = false;
    clearTimeout(this.timer);
    this.proc?.kill();
  }
}

// Watch directories for a change to a file `want` accepts. fs.watch tells which
// file changed in the directory, and sees an atomic rename (how these files are
// written). A directory that is not there yet is tried again by sync().
export class Watches {
  private by = new Map<string, FSWatcher>();

  constructor(private onChange: () => void, private want: (name: string) => boolean) {}

  // Watch exactly `dirs`; true when every one of them is being watched.
  sync(dirs: string[]): boolean {
    if (!cfg().live.watch_files) {
      this.close();
      return false;
    }
    for (const [d, w] of this.by) if (!dirs.includes(d)) (w.close(), this.by.delete(d));
    let all = true;
    for (const d of dirs) {
      if (this.by.has(d)) continue;
      try {
        const w = watch(d, (_ev, name) => {
          if (cfg().live.watch_files && (name === null || this.want(String(name)))) this.onChange();
        });
        w.on("error", () => {
          w.close();
          if (this.by.get(d) === w) this.by.delete(d);
        });
        this.by.set(d, w);
      } catch {
        all = false; // not there (yet)
      }
    }
    return all && dirs.length > 0;
  }

  close() {
    for (const w of this.by.values()) w.close();
    this.by.clear();
  }
}

// A file in a Firstmate state directory that the Fleet pane reads.
export const isRecord = (name: string): boolean => !name.startsWith(".") && (name.endsWith(".status") || name.endsWith(".meta") || name === "fleet-ledger.jsonl");

export const isFile = (path: string) => (name: string) => name === basename(path);
