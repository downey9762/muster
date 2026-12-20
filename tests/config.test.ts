import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigStore, cfg, defaults, every, exampleToml, expandPath, keyIs, parseConfig, useConfigText, warningFor, GLOBAL } from "../src/lib/config";
import { SPEC } from "../src/lib/configspec";
import { Screen, stripAnsi } from "../src/lib/term";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cockpit-config-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  useConfigText(undefined);
});
const file = () => join(dir, "muster.toml");
const store = () => new ConfigStore(file, () => ({}));

// ---- the loader: defaults, an override, an unknown key, a bad value, a reload ----

test("no file at all: every setting has its default and there is nothing to warn about", () => {
  const l = store().get();
  expect(l.exists).toBe(false);
  expect(l.values).toEqual(defaults());
  expect(l.warnings).toEqual({});
  expect(l.values.fleet.parallel).toBe(8);
  expect(l.values.layout.fleet_share).toBe(0.28);
});

test("a file overrides what it names and leaves the rest at the defaults", () => {
  writeFileSync(file(), '[fleet]\nparallel = 4\nicon_mode = "kitty"\nstate_words = ["a", "b", "c", "d", "e", "f", "g"]\n[layout]\nfleet_share = 0.4\n');
  const l = store().get();
  expect(l.exists).toBe(true);
  expect(l.warnings).toEqual({});
  expect(l.values.fleet.parallel).toBe(4);
  expect(l.values.fleet.icon_mode).toBe("kitty");
  expect(l.values.fleet.state_words[0]).toBe("a");
  expect(l.values.layout.fleet_share).toBe(0.4);
  expect(l.values.fleet.timeout_ms).toBe(4000);
});

test("an unknown key or table is ignored with a warning for the table it is in", () => {
  writeFileSync(file(), "[fleet]\nbogus = 1\nparallel = 3\n[nowhere]\nx = 1\n");
  const l = store().get();
  expect(l.values.fleet.parallel).toBe(3);
  expect(l.warnings.fleet).toEqual(["muster.toml: fleet.bogus is not a setting; ignored"]);
  expect(warningFor("fleet", l)).toBe("⚠ muster.toml: [nowhere] is not a table of settings; ignored (+1 more: bin/config check)");
  expect(warningFor("layout", l)).toBe("⚠ muster.toml: [nowhere] is not a table of settings; ignored");
  expect(warningFor("layout", { ...l, warnings: {} })).toBeUndefined();
});

test("a bad value keeps the default and says why", () => {
  writeFileSync(file(), '[fleet]\nparallel = "many"\ntimeout_ms = 10\nicon_cells = 2.5\nicon_mode = "emoji"\nstate_words = "x"\n[theme]\naccent = "purple"\n[layout]\nfleet_share = 2\n');
  const l = store().get();
  expect(l.values.fleet.parallel).toBe(8);
  expect(l.values.fleet.timeout_ms).toBe(4000);
  expect(l.values.fleet.icon_cells).toBe(1);
  expect(l.values.fleet.icon_mode).toBe("text");
  expect(l.values.fleet.state_words).toEqual(SPEC.fleet.state_words.def);
  expect(l.values.theme.accent).toBe(SPEC.theme.accent.def);
  expect(l.values.layout.fleet_share).toBe(0.28);
  expect(l.warnings.fleet).toHaveLength(5);
  expect(l.warnings.fleet![0]).toBe('muster.toml: fleet.parallel: expected a number, got "many"; using 8');
  expect(l.warnings.fleet![1]).toContain("below the least, 500");
  expect(l.warnings.layout![0]).toContain("above the most, 0.95");
});

test("a file that is not TOML gives the defaults and one warning", () => {
  writeFileSync(file(), "[fleet\nparallel = ");
  const l = store().get();
  expect(l.values).toEqual(defaults());
  expect(l.warnings[GLOBAL]![0]).toContain("not valid TOML");
});

test("the file is looked at again when it changes, and the defaults return when it goes", () => {
  writeFileSync(file(), "[cockpit]\nreload_check_ms = 0\n[fleet]\nparallel = 3\n");
  const s = store();
  expect(s.get().values.fleet.parallel).toBe(3);
  writeFileSync(file(), "[cockpit]\nreload_check_ms = 0\n[fleet]\nparallel = 9\n");
  utimesSync(file(), new Date(Date.now() + 5000), new Date(Date.now() + 5000));
  expect(s.get().values.fleet.parallel).toBe(9);
  rmSync(file());
  expect(s.get(true).values.fleet.parallel).toBe(8);
});

test("an environment variable that predates the file overrides it, and a bad one is ignored with a warning", () => {
  expect(parseConfig("[fleet]\nrefresh_ms = 5000\n", { COCKPIT_FLEET_REFRESH_MS: "9000" }).values.fleet.refresh_ms).toBe(9000);
  const bad = parseConfig("[fleet]\nrefresh_ms = 5000\n", { COCKPIT_FLEET_REFRESH_MS: "lots" });
  expect(bad.values.fleet.refresh_ms).toBe(5000);
  expect(bad.warnings.fleet![0]).toContain("COCKPIT_FLEET_REFRESH_MS=lots");
});

test("paths expand {home} and ~", () => {
  expect(expandPath("{home}/data/x.json", "/h")).toBe("/h/data/x.json");
  expect(expandPath("~/a", "/h")).toBe(`${process.env.HOME}/a`);
  expect(expandPath("/abs/path", "/h")).toBe("/abs/path");
});

test("keyIs matches any of a setting's keys", () => {
  expect(keyIs("j", cfg().keys.move_down)).toBe(true);
  expect(keyIs("down", cfg().keys.move_down)).toBe(true);
  expect(keyIs("x", cfg().keys.move_down)).toBe(false);
  useConfigText('[keys]\nmove_down = ["n"]\n');
  expect(keyIs("n", cfg().keys.move_down)).toBe(true);
  expect(keyIs("j", cfg().keys.move_down)).toBe(false);
});

test("every() reads its interval again each time, so a changed value applies from the next run", async () => {
  let ms = 5;
  let n = 0;
  const stop = every(() => ms, () => n++);
  await Bun.sleep(40);
  const fast = n;
  expect(fast).toBeGreaterThan(2);
  ms = 1000;
  await Bun.sleep(30);
  const after = n;
  await Bun.sleep(60);
  expect(n).toBeLessThanOrEqual(after + 1);
  stop();
});

// ---- a pane shows the warning for its table ----

test("a pane's Screen replaces its last line with the warning for its table, and the colours follow [theme]", () => {
  useConfigText("[fleet]\nbogus = 1\n[theme]\naccent = \"#112233\"\n");
  const out: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  (process.stdout as any).write = (s: string) => (out.push(String(s)), true);
  try {
    const screen = new Screen();
    screen.rows = 3;
    screen.cols = 80;
    screen.section = "fleet";
    screen.draw(["a", "b", "c"]);
    const other = new Screen();
    other.rows = 3;
    other.cols = 80;
    other.section = "layout";
    other.draw(["a", "b", "c"]);
  } finally {
    process.stdout.write = write;
  }
  expect(stripAnsi(out[0])).toContain("⚠ muster.toml: fleet.bogus is not a setting; ignored");
  expect(stripAnsi(out[1])).not.toContain("⚠"); // another pane is not affected
});

// ---- the schema, the example file and the rule ----

test("muster.example.toml is generated from the schema and lists every parameter with its default and meaning", () => {
  const onDisk = readFileSync(join(import.meta.dir, "..", "muster.example.toml"), "utf8");
  expect(onDisk).toBe(exampleToml()); // regenerate with: bin/config example > muster.example.toml
  for (const [t, keys] of Object.entries(SPEC)) {
    expect(onDisk).toContain(`[${t}]`);
    for (const [k, s] of Object.entries(keys as Record<string, { doc: string }>)) {
      expect(onDisk).toContain(`\n${k} = `);
      expect(onDisk).toContain(s.doc);
    }
  }
  // it is valid: loading it changes nothing, and warns of nothing
  const l = parseConfig(onDisk, {});
  expect(l.values).toEqual(defaults());
  expect(l.warnings).toEqual({});
  // every key setting is named in it
  for (const c of ["quit", "refresh", "move_down", "fleet_focus", "fleet_rename"]) expect(onDisk).toContain(c);
});

test("every parameter is read by something: no dead setting (the rule: a new behaviour adds its parameter)", () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|lua)$/.test(p) && !p.endsWith("configspec.ts") && !p.endsWith("lib/config.ts")) files.push(p);
    }
  };
  const root = join(import.meta.dir, "..");
  walk(join(root, "src"));
  walk(join(root, "rex"));
  const text = files.map((f) => readFileSync(f, "utf8")).join("\n");
  const dead: string[] = [];
  for (const [t, keys] of Object.entries(SPEC)) {
    for (const k of Object.keys(keys)) {
      if (t === "cockpit" && k === "reload_check_ms") continue; // read by the loader itself (tested above)
      const re = new RegExp(`(\\.|"|\\b)${k}\\b`);
      if (!re.test(text) && !(t === "paths" && new RegExp(`"${k}"`).test(text))) dead.push(`${t}.${k}`);
    }
  }
  expect(dead).toEqual([]);
});

test("rex/muster.lua keeps the same defaults as the schema, and reads the [layout] table", () => {
  const lua = readFileSync(join(import.meta.dir, "..", "rex", "muster.lua"), "utf8");
  for (const [k, spec] of Object.entries(SPEC.layout)) {
    const m = new RegExp(`setting_(?:num|str)\\(c, "${k}", ("[^"]*"|[0-9.]+)`).exec(lua);
    expect(m, `muster.lua reads layout.${k}`).not.toBeNull();
    expect(typeof spec.def === "string" ? JSON.parse(m![1]) : Number(m![1])).toBe(spec.def);
  }
});

test("rex/muster.lua's reader takes the [layout] values from a file (needs luajit; skipped without it)", () => {
  const luajit = Bun.which("luajit") || Bun.which("lua");
  if (!luajit) return;
  const lua = readFileSync(join(import.meta.dir, "..", "rex", "muster.lua"), "utf8");
  const a = lua.indexOf("-- ---- the [layout] settings");
  const b = lua.indexOf("local function pane(");
  const conf = join(dir, "c.toml");
  writeFileSync(conf, '# c\n[layout]\nfleet_share = 0.4 # wider\nfleet_session = "Desk"\n[fleet]\nfleet_share = 0.99\n');
  const script = `
local HOME = "/nowhere"
local FLEET_SESSION, FLEET_SHARE = "chief-of-staff", 0.28
${lua.slice(a, b)}
load_layout()
print(FLEET_SHARE, FLEET_SESSION)
`;
  const f = join(dir, "t.lua");
  writeFileSync(f, script);
  const r = Bun.spawnSync([luajit, f], { env: { ...process.env, MUSTER_CONFIG: conf } });
  expect(r.stdout.toString().trim().split(/\s+/)).toEqual(["0.4", "Desk"]);
});
