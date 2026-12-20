-- muster.lua - adds the Fleet pane to a Rex session.
--
-- Load it from ~/.config/rex/init.lua (see the README: Install), then run
-- `rex do muster_fleet_up`, the command palette ("Muster: Add Fleet Pane"), or
-- <muster>/bin/muster-up. It adds a block labelled muster-fleet, split to the
-- right of the first mate in the session named by layout.fleet_session in
-- muster.toml (chief-of-staff by default; the width is layout.fleet_share, 28%).
-- The first mate's pane is found by its label, muster-firstmate, else it is the
-- first pane of the session's first tab. The pane is made through the app's own
-- layout API, not `rex split`, so it keeps the app's colours. It touches no other
-- block, does nothing when the pane is there, and never creates the session.

-- Paths come from where this file lives (<muster>/rex/muster.lua). The Firstmate
-- home is the parent directory of the muster clone, or its grandparent when that
-- parent is `projects`, unless COS_HOME is set in the Rex server's environment.
local here = debug.getinfo(1, "S").source:gsub("^@", "")
local MUSTER = here:match("^(.*)/rex/[^/]+$") or (os.getenv("HOME") .. "/muster")
local function home_of(dir)
  local parent = dir:match("^(.*)/[^/]+$")
  return parent:match("^(.*)/projects$") or parent
end
local HOME = os.getenv("COS_HOME") or home_of(MUSTER)
local BIN = MUSTER .. "/bin"
local SHELL = "com.superlogical.terminal.shell"
local FLEET_SESSION = "chief-of-staff"
local FLEET_SHARE = 0.28

-- ---- the [layout] settings of muster.toml ----
local function config_path() return os.getenv("MUSTER_CONFIG") or (HOME .. "/config/muster.toml") end

-- "section.key" -> the raw text of its value, for the lines of the file that look
-- like `key = value` under a `[section]` header (comments cut). No file: empty.
local function read_config()
  local out, section = {}, nil
  local f = io.open(config_path(), "r")
  if f == nil then return out end
  for line in f:lines() do
    line = (line:gsub("^%s*#.*$", ""):gsub("%s+#.*$", ""))
    local sec = line:match("^%s*%[([%w_]+)%]%s*$")
    if sec then
      section = sec
    else
      local k, v = line:match("^%s*([%w_]+)%s*=%s*(.-)%s*$")
      if k and section and v ~= "" then out[section .. "." .. k] = v end
    end
  end
  f:close()
  return out
end

local function setting_num(c, key, default, lo, hi)
  local n = tonumber(c["layout." .. key])
  if n == nil or n < lo or n > hi then return default end
  return n
end

local function setting_str(c, key, default)
  local v = c["layout." .. key]
  local s = v and v:match('^"(.*)"$')
  if s == nil or s == "" then return default end
  return s
end

local function load_layout()
  local c = read_config()
  FLEET_SESSION = setting_str(c, "fleet_session", "chief-of-staff")
  FLEET_SHARE = setting_num(c, "fleet_share", 0.28, 0.05, 0.95)
end

local function check(result, err)
  if err ~= nil then error(err, 0) end
  return result
end

local function pane(label, program)
  local options = { cwd = HOME }
  if program then options.initial_input = program .. "\n" end
  return rex.layout.block{ flavor = SHELL, label = label, options = options }
end

-- The labelled blocks of a session, and its windows in order.
local function inventory(sid)
  local view = check(rex.session.view{ session_id = sid })
  local blocks, order = {}, {}
  for _, w in ipairs(view.windows or {}) do
    table.insert(order, w.window_id)
    for _, layer in ipairs(w.layers or {}) do
      for _, b in ipairs(layer.blocks or {}) do
        if b.label then blocks[b.label] = { block_id = b.block_id, window_id = w.window_id } end
      end
    end
  end
  return blocks, order
end

local function fleet_session()
  local list = check(rex.call("session.list", {}))
  for _, s in ipairs(list.sessions or {}) do
    if s.label == FLEET_SESSION then
      check(rex.call("session.attach", { session_id = s.session_id }))
      return s.session_id
    end
  end
  error("no " .. FLEET_SESSION .. " session", 0)
end

local function fleet_up()
  load_layout()
  local sid = fleet_session()
  local blocks, order = inventory(sid)
  if blocks["muster-fleet"] then return { session_id = sid, created = false } end
  local anchor = blocks["muster-firstmate"]
  if anchor == nil then
    -- the first pane of the first tab
    local view = check(rex.session.view{ session_id = sid })
    for _, w in ipairs(view.windows or {}) do
      if w.window_id == order[1] then
        for _, layer in ipairs(w.layers or {}) do
          if layer.kind == "tiled" and layer.blocks and layer.blocks[1] then
            anchor = { block_id = layer.blocks[1].block_id, window_id = w.window_id }
          end
        end
      end
    end
  end
  if anchor == nil then error(FLEET_SESSION .. " has no pane to put it beside", 0) end
  check(rex.session.new_split{
    session_id = sid, anchor_id = anchor.block_id, direction = "horizontal",
    side = "after", ratio = 1 - FLEET_SHARE, layout = pane("muster-fleet", BIN .. "/muster"), focus = false,
  })
  return { session_id = sid, created = true }
end

rex.action{
  name = "muster_fleet_up",
  title = "Muster: Add Fleet Pane",
  description = "Add the Fleet pane (muster-fleet) beside the first mate in the chief-of-staff session: the first mate and each second mate with its workers nested beneath and a state each. Does nothing when it is there.",
  category = "Muster",
  keywords = "muster fleet herdr side panel sidebar first mate second mates workers working idle done",
  run = fleet_up,
}
