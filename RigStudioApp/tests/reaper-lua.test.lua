-- Deterministic host contract tests; run with pixi exec --spec lua lua tests/reaper-lua.test.lua.
-- No real REAPER, audio, MIDI device, or user file is accessed.
local source = 'resources/reaper/bridge.lua'
local native_io, native_remove, native_rename, native_time = io.open, os.remove, os.rename, os.time
local files, projects, active, history, plugins, writes, sequence, fail_setter = {}, {}, nil, {}, {}, 0, 0, nil
local clock, save_dirty, mismatch_add, uid = 2000000000, false, false, 0
local function id(prefix) uid = uid + 1; return '{' .. prefix .. uid .. '}' end
local function clone(value)
  if type(value) ~= 'table' then return value end
  local result = {}; for key, item in pairs(value) do result[key] = clone(item) end; return result
end
local function project()
  local value = { id = id('PROJECT'), tracks = {}, ext = {}, path = '', dirty = false }
  projects[#projects + 1] = value; active = value; return value
end
local function track(parent)
  local value = { guid = id('TRACK'), fx = {}, values = { I_RECARM = 0, I_RECMON = 0, I_RECINPUT = 0 }, parent = parent }
  parent.tracks[#parent.tracks + 1] = value; return value
end
local function dirty(item) writes = writes + 1; item.parent.dirty = true end
local function event(status, first, second, device)
  sequence = sequence + 1
  table.insert(history, 1, { sequence = sequence, bytes = string.char(status, first) .. (second and string.char(second) or ''), device = device or 0 })
end
local function base64(bytes)
  local chars, output = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', {}
  for index = 1, #bytes, 3 do
    local a, b, c = bytes:byte(index, index + 2); local packed = (a << 16) | ((b or 0) << 8) | (c or 0)
    output[#output + 1] = chars:sub(((packed >> 18) & 63) + 1, ((packed >> 18) & 63) + 1)
      .. chars:sub(((packed >> 12) & 63) + 1, ((packed >> 12) & 63) + 1)
      .. (b and chars:sub(((packed >> 6) & 63) + 1, ((packed >> 6) & 63) + 1) or '=')
      .. (c and chars:sub((packed & 63) + 1, (packed & 63) + 1) or '=')
  end
  return table.concat(output)
end
local function native_state(fx)
  local function property(key, raw) return key .. '\0' .. string.char(1, #raw) .. raw end
  local state = 'T3KBTONE3000State\0' .. string.char(1, 3)
    .. property('schemaVersion', string.char(1) .. string.pack('<i4', 1))
    .. property('activePresetId', string.char(5) .. (fx.activePresetId or '') .. '\0')
    .. property('activePresetName', string.char(5) .. (fx.activePresetName or '') .. '\0') .. '\0'
  return base64(string.pack('<I4I4', #state, 1) .. state)
end
io.open = function(path, mode)
  if mode == 'rb' then
    if not files[path] then return nil end
    return { read = function(_, count) return files[path]:sub(1, count) end, close = function() return true end }
  end
  assert(mode == 'wb', mode)
  local pending = ''
  return { write = function(self, bytes) pending = pending .. bytes; return self end,
    close = function() files[path] = pending; return true end }
end
os.remove = function(path) files[path] = nil; return true end
os.rename = function(from, to) if not files[from] then return nil end; files[to], files[from] = files[from], nil; return true end
os.time = function() return clock end

reaper = {
  time_precise = function() return clock end,
  EnumProjects = function(index, buffer) assert(type(buffer) == 'string'); if index == -1 then return active, active and active.path or '' end; local value = projects[index + 1]; return value, value and value.path end,
  ValidatePtr = function(value) for _, item in ipairs(projects) do if item == value then return true end end; return false end,
  GetProjExtState = function(value, _, key) return value.ext[key] and 1 or 0, value.ext[key] or '' end,
  SetProjExtState = function(value, _, key, data) value.ext[key] = data; value.dirty = true; return 1 end,
  GetAppVersion = function() return '7.76/test' end,
  CountTracks = function(value) return #value.tracks end,
  GetTrack = function(value, index) return value.tracks[index + 1] end,
  GetTrackGUID = function(value) return value.guid end,
  EnumInstalledFX = function(index) local value = plugins[index + 1]; return value ~= nil, value and value.name, value and value.ident end,
  TrackFX_GetCount = function(value) return #value.fx end,
  TrackFX_GetFXGUID = function(value, index) return value.fx[index + 1].guid end,
  TrackFX_GetFXName = function(value, index, buffer) assert(type(buffer) == 'string'); return true, value.fx[index + 1].name end,
  TrackFX_GetNamedConfigParm = function(value, index, key, buffer)
    assert(type(buffer) == 'string')
    if key == 'fx_ident' then return true, value.fx[index + 1].ident end
    if key == 'vst_chunk' then return true, value.fx[index + 1].nativeState or native_state(value.fx[index + 1]) end
    local parameter = key:match('^param%.(%d+)%.automatable$')
    if parameter then
      local item = value.fx[index + 1].params[tonumber(parameter) + 1]
      if item.unknown_automation then return false, '' end
      return true, item.automatable == false and '0' or '1'
    end
    return false, ''
  end,
  TrackFX_GetEnabled = function(value, index) return value.fx[index + 1].enabled end,
  TrackFX_GetOffline = function(value, index) return value.fx[index + 1].offline end,
  TrackFX_GetNumParams = function(value, index) return #value.fx[index + 1].params end,
  TrackFX_GetParamFromIdent = function(value, index, ident)
    for number, item in ipairs(value.fx[index + 1].params) do if item.ident == ident then return number - 1 end end; return -1
  end,
  TrackFX_GetParamIdent = function(value, index, param, buffer) assert(type(buffer) == 'string'); return true, value.fx[index + 1].params[param + 1].ident end,
  TrackFX_GetParamName = function(value, index, param, buffer) assert(type(buffer) == 'string'); return true, value.fx[index + 1].params[param + 1].name end,
  TrackFX_GetFormattedParamValue = function(value, index, param, buffer) assert(type(buffer) == 'string'); return true, tostring(value.fx[index + 1].params[param + 1].value) end,
  TrackFX_GetParamNormalized = function(value, index, param) return value.fx[index + 1].params[param + 1].value end,
  TrackFX_GetParameterStepSizes = function() return true, 0.01, 0.01, 0.1, false end,
  TrackFX_GetPreset = function(value, index, buffer)
    assert(type(buffer) == 'string'); return true, value.fx[index + 1].presetName or 'Factory default'
  end,
  TrackFX_GetPresetIndex = function(value, index) return value.fx[index + 1].presetIndex or 0, 128 end,
  TrackFX_SetPreset = function(value, index, name)
    local fx = value.fx[index + 1]; fx.presetCalls = (fx.presetCalls or 0) + 1
    local target = (fx.programs or {})[name]; if not target then return false end
    fx.presetName, fx.presetIndex = name, target.index
    if fx.presetMode == 'swallow0' and (fx.activePresetId or '') == '' and target.index == 0 then return true end
    fx.activePresetId = (fx.presetMode == 'wrong-id' or target.badId) and 'user:wrong' or target.id
    fx.activePresetName = fx.presetMode == 'wrong-name' and 'Wrong name' or name
    dirty(value); return true
  end,
  TrackFX_SetParamNormalized = function(value, index, param, amount)
    if fail_setter and fail_setter(index, param, amount) then return false end
    value.fx[index + 1].params[param + 1].value = amount; dirty(value); return true
  end,
  TrackFX_SetEnabled = function(value, index, enabled) value.fx[index + 1].enabled = enabled; dirty(value) end,
  TrackFX_AddByName = function(value, ident)
    local chosen; for _, item in ipairs(plugins) do if item.ident == ident then chosen = item end end
    if not chosen then return -1 end
    value.fx[#value.fx + 1] = { guid = id('FX'), ident = mismatch_add and 'wrong-plugin' or ident, name = chosen.name, enabled = true, offline = false,
      params = { { ident = 'gain', name = 'Gain', value = 0.25 }, { ident = 'mix', name = 'Mix', value = 0.5 } } }
    dirty(value); return #value.fx - 1
  end,
  TrackFX_Delete = function(value, index) table.remove(value.fx, index + 1); dirty(value); return true end,
  TrackFX_CopyToTrack = function(value, from, _, to) local item = table.remove(value.fx, from + 1); table.insert(value.fx, to + 1, item); dirty(value) end,
  TrackFX_Show = function() end,
  GetNumAudioInputs = function() return 2 end,
  GetInputChannelName = function(index) return 'Input ' .. (index + 1) end,
  GetNumMIDIInputs = function() return 2 end,
  GetMIDIInputName = function(index, buffer) assert(type(buffer) == 'string'); return true, 'Controller ' .. index end,
  GetMediaTrackInfo_Value = function(value, key) return value.values[key] end,
  SetMediaTrackInfo_Value = function(value, key, data) value.values[key] = data; dirty(value); return true end,
  GetSetMediaTrackInfo_String = function(value, _, name) value.name = name; return true, name end,
  Main_OnCommand = function(command) assert(command == 40859); project() end,
  InsertTrackAtIndex = function(index) assert(index == 0); track(active) end,
  TrackList_AdjustWindows = function() end,
  MarkProjectDirty = function(value) value.dirty = true end,
  IsProjectDirty = function(value) return value.dirty and 1 or 0 end,
  Main_SaveProjectEx = function(value, path, options)
    assert(options == 8); value.path = path; value.dirty = save_dirty; files[path] = 'RPP native opaque payload'
    files[path .. ':project'] = value
  end,
  Main_openProject = function(path)
    local saved = assert(files[path .. ':project']); active.ext, active.tracks = clone(saved.ext), {}
    for _, original in ipairs(saved.tracks) do local copied = track(active); copied.guid, copied.fx, copied.values = original.guid, clone(original.fx), clone(original.values) end
    active.path, active.dirty = path, false
  end,
  MIDI_GetRecentInputEvent = function(index)
    local value = history[index + 1]; if not value then return 0, '', 0, 0 end
    return value.sequence, value.bytes, 0, value.device
  end,
}
__RIGSTUDIO_BRIDGE_DIR__ = 'C:/RigStudioTest'
RIGSTUDIO_TEST = true
plugins = {
  { name = 'VST3: TONE3000 (TONE3000)', ident = 'tone3000.vst3' },
  { name = 'VST: ReaEQ (Cockos)', ident = 'reaeq.dll' },
  { name = 'VST: ReaDelay (Cockos)', ident = 'readelay.dll' },
  { name = 'VST: ReaVerbate (Cockos)', ident = 'reaverbate.dll' },
}
project(); local foreign = active; local foreign_track = track(foreign)
event(0xC0, 99) -- startup history must never execute
local bridge = dofile(source)
local cases = 0
local function test(name, body)
  local ok, reason = pcall(body)
  if not ok then error(name .. ': ' .. tostring(reason), 0) end
  cases = cases + 1; print('ok ' .. cases .. ' - ' .. name)
end
local function rejects(body, expected)
  local ok, reason = pcall(body); assert(not ok, 'expected rejection')
  if expected then assert(tostring(reason):find(expected, 1, true), tostring(reason)) end
end
local function call(action, payload) return bridge.command(action, payload) end
local function fx() return active.tracks[1].fx[1] end
local function current_track() return active.tracks[1] end

test('JSON preserves arrays, Unicode and rejects ambiguous or unbounded values', function()
  local parsed = bridge.decode('{"unicode":"caf\\u00e9 \\ud83c\\udfb8","items":[],"number":-1.5e2,"flag":false}')
  assert(parsed.unicode == 'café 🎸' and parsed.number == -150 and parsed.flag == false)
  assert(bridge.encode(parsed):find('"items":[]', 1, true))
  for _, bad in ipairs({ '{"x":1,"x":2}', '[1,]', '01', '1e9999', 'true false', '"\\udc00"', string.rep('[', 30) .. '0' .. string.rep(']', 30) }) do rejects(function() bridge.decode(bad) end) end
end)
test('qualified native VST suffix preserves full path and rejects substitutions', function()
  local path = 'C:\\Program Files\\Common Files\\VST3\\TONE3000.vst3\\Contents\\x86_64-win\\TONE3000.vst3'
  local suffix = '<1633553899{ABCDEF019182FAEB5446544654334B30'
  assert(bridge.same_plugin_ident(path, path .. suffix))
  assert(bridge.same_plugin_ident('C:/REAPER/Plugins/FX/reaeq.dll', 'C:/REAPER/Plugins/FX/reaeq.dll<1919247729'))
  assert(not bridge.same_plugin_ident(path, 'C:/Other/TONE3000.vst3' .. suffix))
  assert(not bridge.same_plugin_ident(path, path .. '<1633553899{bad'))
  assert(not bridge.same_plugin_ident(path .. suffix, path .. '<1633553899{ABCDEF019182FAEB5446544654334B31'))
  assert(not bridge.same_plugin_ident('plugin.jsfx', 'plugin.jsfx<123'))
end)
test('empty snapshot is connected without claiming a foreign project', function()
  local state = call('snapshot'); assert(state.projectId == '' and #state.effects == 0 and #state.audioInputs == 2)
  assert(state.bridgeVersion == 2, 'Capability version distinguishes an older running bridge')
  rejects(function() call('setEnabled', { guid = 'other', enabled = true }) end, 'Aucun projet')
  assert(foreign_track.values.I_RECARM == 0)
end)
test('missing starter rejects before creating a project or changing selection', function()
  local removed = table.remove(plugins); local count = #projects
  rejects(function() call('createRig', { id = 'rig-1', name = 'Test', starter = true }) end, 'ReaVerbate')
  assert(#projects == count and active == foreign); plugins[#plugins + 1] = removed
end)
test('starter creates only owned track with exact installed plugins, unarmed', function()
  local state = call('createRig', { id = 'rig-1', name = 'Test', starter = true })
  assert(state.projectId == 'rig-1' and #state.effects == 4 and not state.monitoring)
  assert(active ~= foreign and #foreign.tracks == 1 and #foreign_track.fx == 0)
end)
test('parameter writes resolve stable identities and reject invalid input without setters', function()
  local guid, before = fx().guid, writes
  rejects(function() call('setParam', { guid = guid, ident = 'gain', value = 1.1 }) end)
  rejects(function() call('setParam', { guid = guid, ident = 'missing', value = 0.2 }) end)
  assert(writes == before)
  local state = call('setParam', { guid = guid, ident = 'gain', value = 0.7 }); assert(state.effects[1].parameters[1].value == 0.7)
end)

test('2128 raw TONE parameters exclude synthetic MIDI and automatable Program controls', function()
  local original = fx().params; fx().params = clone(original)
  for index = 1, 2080 do fx().params[#fx().params + 1] = { ident = 'midi' .. index, name = 'MIDI CC ' .. index, value = 0, automatable = false } end
  for index = 1, 45 do fx().params[#fx().params + 1] = { ident = 'control' .. index, name = 'Control ' .. index, value = 0.5 } end
  fx().params[#fx().params + 1] = { ident = 'program-id', name = 'Program', value = 0 }
  assert(#fx().params == 2128)
  local state = call('snapshot'); assert(#state.effects[1].parameters == 47)
  assert(table.concat(state.warnings, ' '):find('2081 paramètres', 1, true))
  local before = writes
  rejects(function() call('setParam', { guid = fx().guid, ident = 'midi1', value = 1 }) end, 'interface native')
  rejects(function() call('setParam', { guid = fx().guid, ident = 'program-id', value = 1 }) end, 'interface native')
  assert(writes == before)
  call('captureScene', { id = 'eligible-only', name = 'Eligible only' })
  assert(#call('snapshot').scenes[1].fx[1].parameters == 47)
  fx().params[3].value = 0.75
  call('recallScene', { id = 'eligible-only' }); assert(fx().params[3].value == 0.75)
  local saved = bridge.decode(active.ext.scenes)
  saved[1].fx[1].parameters[1].ident = 'program-id'; active.ext.scenes = bridge.encode(saved)
  before = writes; rejects(function() call('recallScene', { id = 'eligible-only' }) end, 'exclu des scènes'); assert(writes == before)
  call('deleteScene', { id = 'eligible-only' }); fx().params = original
end)

test('unknown automation metadata excludes controls and reports native-editor requirement', function()
  fx().params[1].unknown_automation = true
  local state, before = call('snapshot'), writes
  assert(#state.effects[1].parameters == 1)
  assert(table.concat(state.warnings, ' '):find('éligibilité à l’automation inconnue', 1, true))
  rejects(function() call('setParam', { guid = fx().guid, ident = 'gain', value = 1 }) end, 'éligibilité inconnue')
  assert(writes == before); fx().params[1].unknown_automation = nil
end)

test('raw parameter count is bounded at 4096 with exact plugin diagnostic', function()
  local original = fx().params; fx().params = {}
  for index = 1, 4097 do fx().params[index] = { ident = 'large' .. index, name = 'Control', value = 0.5 } end
  rejects(function() call('snapshot') end, 'TONE3000 (TONE3000) ; paramètres=4097')
  fx().params = original
end)

test('oversized scene response refuses capture before replacing saved extstate', function()
  local original, old_scenes, old_active = fx().params, active.ext.scenes, active.ext.activeSceneId
  fx().params = {}
  for index = 1, 4096 do fx().params[index] = { ident = string.rep('p', 240) .. index, name = 'Control', value = 0.5 } end
  local refused = false
  for index = 1, 8 do
    local previous, previous_active = active.ext.scenes, active.ext.activeSceneId
    local ok, reason = pcall(call, 'captureScene', { id = 'large-' .. index, name = 'Large ' .. index })
    if not ok then
      assert(tostring(reason):find('volumineuse', 1, true), tostring(reason))
      assert(active.ext.scenes == previous and active.ext.activeSceneId == previous_active)
      assert(#bridge.decode(active.ext.scenes) == index - 1)
      refused = true; break
    end
  end
  assert(refused, 'expected bounded response rejection')
  fx().params, active.ext.scenes, active.ext.activeSceneId = original, old_scenes, old_active
end)
test('plugin substitution is rejected and added mismatch removed', function()
  mismatch_add = true; local count = #current_track().fx
  rejects(function() call('addFx', { ident = plugins[2].ident }) end, 'Identité')
  assert(#current_track().fx == count); mismatch_add = false
end)

local tone_payload = { guid = '', presetName = 'RigStudio Test', presetId = 'user:' .. string.rep('a', 32),
  primerName = 'RigStudio Primer', primerId = 'user:' .. string.rep('b', 32) }
local function tone_fixture(mode)
  local item = fx()
  item.activePresetId, item.activePresetName, item.presetName, item.presetIndex = '', '', nil, nil
  item.presetCalls, item.presetMode, item.nativeState = 0, mode, nil
  item.programs = { [tone_payload.presetName] = { id = tone_payload.presetId, index = 0 },
    [tone_payload.primerName] = { id = tone_payload.primerId, index = 1 } }
  local payload = clone(tone_payload); payload.guid = item.guid; return payload
end

test('native TONE state header confirms active identity and rejects malformed framing', function()
  local header = bridge.tone_state_header(native_state({ activePresetId = tone_payload.presetId, activePresetName = tone_payload.presetName }))
  assert(header.activePresetId == tone_payload.presetId and header.activePresetName == tone_payload.presetName)
  rejects(function() bridge.tone_state_header('!' .. native_state({}):sub(2)) end, 'base64')
  rejects(function() bridge.tone_state_header(base64(string.pack('<I4I4', 128, 2) .. string.rep('x', 128))) end, 'Conteneur')
  rejects(function() bridge.tone_state_header(native_state({}):sub(1, 40)) end)
end)

test('TONE preset loads directly and validates native active identity rather than dropdown alone', function()
  local payload = tone_fixture()
  local state = call('loadTonePreset', payload)
  assert(not state.monitoring and fx().presetCalls == 1 and fx().activePresetId == payload.presetId)
end)

test('only qualified empty program-zero no-op permits app primer then target', function()
  local payload = tone_fixture('swallow0')
  call('loadTonePreset', payload)
  assert(fx().presetCalls == 3 and fx().activePresetId == payload.presetId and fx().activePresetName == payload.presetName)
  payload = tone_fixture('swallow0'); fx().programs[payload.primerName].badId = true
  rejects(function() call('loadTonePreset', payload) end, 'Amorçage')
  assert(fx().presetCalls == 2, 'unconfirmed primer must never select target again')
end)

test('TONE preset mismatch has no automatic retry and invalid state rejects before setter', function()
  for _, mode in ipairs({ 'wrong-id', 'wrong-name' }) do
    local payload = tone_fixture(mode)
    rejects(function() call('loadTonePreset', payload) end, 'aucun rejeu')
    assert(fx().presetCalls == 1)
  end
  local payload = tone_fixture(); fx().nativeState = string.rep('A', 100)
  rejects(function() call('loadTonePreset', payload) end, 'Conteneur')
  assert(fx().presetCalls == 0); fx().nativeState = nil
end)

test('TONE loading requires fresh unarmed project with no scenes and exact plugin identity', function()
  local payload = tone_fixture(); local before = writes
  active.path = 'C:/RigStudioTest/projects/saved.rpp'
  rejects(function() call('loadTonePreset', payload) end, 'nouveau rig'); active.path = ''
  current_track().values.I_RECMON = 1
  rejects(function() call('loadTonePreset', payload) end, 'Désactivez'); current_track().values.I_RECMON = 0
  current_track().values.I_RECARM = 1
  rejects(function() call('loadTonePreset', payload) end, 'Désactivez'); current_track().values.I_RECARM = 0
  local saved = active.ext.scenes; active.ext.scenes = '[{"id":"existing"}]'
  rejects(function() call('loadTonePreset', payload) end, 'sans scène'); active.ext.scenes = saved
  local name = fx().name; fx().name = 'VST3: Another plugin (TONE3000)'
  rejects(function() call('loadTonePreset', payload) end, 'exact'); fx().name = name
  assert(fx().presetCalls == 0 and writes == before)
end)
test('capture overwrites same scene and mapping collisions include all-device wildcard', function()
  call('captureScene', { id = 'clean', name = 'Clean', midi = { type = 'pc', channel = 1, number = 0, device = -1 } })
  call('setParam', { guid = fx().guid, ident = 'gain', value = 0.8 })
  local state = call('captureScene', { id = 'clean', name = 'Clean 2', midi = { type = 'pc', channel = 1, number = 0, device = -1 } })
  assert(#state.scenes == 1 and state.scenes[1].fx[1].parameters[1].value == 0.8)
  rejects(function() call('captureScene', { id = 'duplicate', name = 'Duplicate', midi = { type = 'pc', channel = 1, number = 0, device = 1 } }) end, 'déjà utilisée')
  assert(#call('snapshot').scenes == 1)
end)
test('scene preflight validates whole topology before changing first parameter', function()
  local second = current_track().fx[2]; local guid = second.guid; second.guid = 'changed'
  local before = writes
  rejects(function() call('recallScene', { id = 'clean' }) end, 'identité')
  assert(writes == before); second.guid = guid
  call('setParam', { guid = fx().guid, ident = 'gain', value = 0.1 }); call('recallScene', { id = 'clean' })
  assert(fx().params[1].value == 0.8)
end)
test('native plugin edits invalidate active scene display without mutating metadata', function()
  assert(call('snapshot').activeSceneId == 'clean')
  local before = writes; fx().params[1].value = 0.42
  assert(call('snapshot').activeSceneId == nil and active.ext.activeSceneId == 'clean' and writes == before)
  fx().params[1].value = 0.8; assert(call('snapshot').activeSceneId == 'clean')
end)
test('scene setters rollback earlier changes after a later setter rejects', function()
  call('setParam', { guid = fx().guid, ident = 'gain', value = 0.15 })
  local once = false
  fail_setter = function(index) if index == 1 and not once then once = true; return true end return false end
  rejects(function() call('recallScene', { id = 'clean' }) end, 'restauré')
  fail_setter = nil; assert(fx().params[1].value == 0.15)
end)
test('offline plugin rejects parameter write and scene capture', function()
  fx().offline = true; local before = writes
  rejects(function() call('setParam', { guid = fx().guid, ident = 'gain', value = 0.2 }) end, 'hors ligne')
  rejects(function() call('captureScene', { id = 'bad', name = 'Bad' }) end, 'hors ligne')
  assert(writes == before); fx().offline = false
end)
test('removed installed plugin is warned and cannot be activated', function()
  local installed = table.remove(plugins, 1); local before = writes
  assert(table.concat(call('snapshot').warnings, ' '):find('absent du catalogue', 1, true))
  rejects(function() call('setEnabled', { guid = fx().guid, enabled = true }) end, 'absent du catalogue')
  assert(writes == before); table.insert(plugins, 1, installed)
end)
test('move preserves GUID and invalidates previous scene order', function()
  local guid = fx().guid
  local state = call('moveFx', { guid = guid, delta = 1 }); assert(state.effects[2].guid == guid)
  rejects(function() call('recallScene', { id = 'clean' }) end, 'ordre')
  call('moveFx', { guid = guid, delta = -1 })
end)
test('MIDI startup watermark ignores old event and PC recalls one scene', function()
  local before = writes; bridge.poll_midi(); assert(writes == before)
  event(0xC0, 0, nil, 0x10001); bridge.poll_midi()
  assert(fx().params[1].value == 0.8 and call('snapshot').lastMidi.device == 1)
  before = writes; bridge.poll_midi(); assert(writes == before)
end)
test('MIDI CC rising threshold, release, channel and device state are independent', function()
  call('setParam', { guid = fx().guid, ident = 'gain', value = 0.4 })
  call('captureScene', { id = 'lead', name = 'Lead', midi = { type = 'cc', channel = 2, number = 64, device = 1 } })
  call('setParam', { guid = fx().guid, ident = 'gain', value = 0.1 })
  event(0xB1, 64, 127, 1); bridge.poll_midi(); assert(fx().params[1].value == 0.4)
  call('setParam', { guid = fx().guid, ident = 'gain', value = 0.2 })
  local before = writes; event(0xB1, 64, 100, 1); bridge.poll_midi(); assert(writes == before)
  event(0xB1, 64, 0, 1); event(0xB1, 64, 127, 0); bridge.poll_midi(); assert(writes == before)
  event(0xB1, 64, 127, 1); bridge.poll_midi(); assert(fx().params[1].value == 0.4)
end)
test('held CC does not retrigger after scene recapture or bridge restart', function()
  call('captureScene', { id = 'lead', name = 'Lead', midi = { type = 'cc', channel = 2, number = 64, device = 1 } })
  call('setParam', { guid = fx().guid, ident = 'gain', value = 0.3 })
  local before = writes; event(0xB1, 64, 127, 1); bridge.poll_midi(); assert(writes == before)
  bridge = dofile(source); event(0xB1, 64, 127, 1); bridge.poll_midi(); assert(writes == before)
  event(0xB1, 64, 0, 1); event(0xB1, 64, 127, 1); bridge.poll_midi(); assert(fx().params[1].value == 0.4)
end)
test('MIDI background foreign project cannot execute scenes', function()
  local owned, before = active, writes; active = foreign
  event(0xC0, 0); bridge.poll_midi(); assert(writes == before and #foreign_track.fx == 0)
  active = owned; bridge.poll_midi(); assert(writes == before)
end)
test('scene metadata update removes omitted MIDI binding without recapturing controls', function()
  local state = call('updateScene', { id = 'lead', name = 'No pedal' })
  assert(state.scenes[2].midi == nil and state.scenes[2].fx[1].parameters[1].value == 0.4)
  call('deleteScene', { id = 'lead' }); assert(#call('snapshot').scenes == 1)
end)
test('input selection persists while monitoring is off and missing devices do not prevent stopping', function()
  local state = call('setMonitoring', { enabled = false, input = 1 })
  assert(state.input == 1 and not state.monitoring)
  assert(current_track().values.I_RECARM == 0 and current_track().values.I_RECMON == 0)
  local available = reaper.GetNumAudioInputs; reaper.GetNumAudioInputs = function() return 0 end
  state = call('setMonitoring', { enabled = false, input = 0 })
  assert(state.input == 1 and not state.monitoring and current_track().values.I_RECARM == 0)
  rejects(function() call('setMonitoring', { enabled = true, input = 0 }) end, 'Aucune entrée')
  reaper.GetNumAudioInputs = available
end)

test('monitoring is explicit; save retains it and requires native clean state', function()
  assert(call('setMonitoring', { enabled = true, input = 1 }).monitoring)
  local path = 'C:/RigStudioTest/projects/rig-1.rpp'
  save_dirty = true; rejects(function() call('saveProject', { path = path }) end, 'non confirmée')
  save_dirty = false; local state = call('saveProject', { path = path })
  assert(state.monitoring and not state.dirty and state.projectPath == path and files[path])
  state = call('setMonitoring', { enabled = false, input = 1 }); assert(not state.monitoring and current_track().values.I_RECARM == 0)
end)
test('project paths cannot escape application library', function()
  for _, path in ipairs({ 'C:/Other/projects/x.rpp', 'C:/RigStudioTest/projects/../x.rpp', 'C:/RigStudioTest/projects/a/x.rpp', 'C:/RigStudioTest/projects/x.rpp:stream' }) do
    rejects(function() call('saveProject', { path = path }) end)
  end
end)
test('save and reopen retain plugin opaque state and scene project metadata', function()
  local path = 'C:/RigStudioTest/projects/rig-1.rpp'; call('saveProject', { path = path })
  local previous, guid, count = active, fx().guid, #projects
  local state = call('openProject', { path = path })
  assert(active ~= previous and #projects == count + 1 and state.effects[1].guid == guid and #state.scenes == 1 and not state.dirty)
end)
local function request(id_value, action, payload, expires)
  files['C:/RigStudioTest/request.json'] = bridge.encode({ protocol = 1, id = id_value, expiresAt = expires or (clock + 20) * 1000, action = action, payload = payload or {} })
  bridge.poll_request(); return bridge.decode(assert(files['C:/RigStudioTest/response.json']))
end
test('expired and subsecond-expired requests cannot change host state', function()
  local before = writes
  assert(not request('expired', 'setParam', { guid = fx().guid, ident = 'gain', value = 0.9 }, clock * 1000 - 1).ok)
  assert(not request('fraction-expired', 'setParam', { guid = fx().guid, ident = 'gain', value = 0.9 }, clock * 1000 + 100).ok)
  assert(writes == before)
end)
test('mailbox consumes before mutation and rejects changed-payload replay', function()
  local result = request('once', 'setParam', { guid = fx().guid, ident = 'gain', value = 0.6 }); assert(result.ok)
  local before = writes; result = request('once', 'setParam', { guid = fx().guid, ident = 'gain', value = 0.7 })
  assert(not result.ok and result.error:find('déjà consommée', 1, true) and writes == before)
  assert(bridge.decode(files['C:/RigStudioTest/consumed.json']).once)
end)
test('failed command is consumed and cannot execute with repaired payload', function()
  assert(not request('failed', 'setParam', { guid = fx().guid, ident = 'missing', value = 0.6 }).ok)
  assert(not request('failed', 'setParam', { guid = fx().guid, ident = 'gain', value = 0.6 }).ok)
end)
test('durable consumed ledger rejects replay after bridge restart', function()
  bridge = dofile(source)
  local before = writes; assert(not request('once', 'setParam', { guid = fx().guid, ident = 'gain', value = 0.7 }).ok)
  assert(writes == before)
end)
test('Windows response sharing retries publication without executing command again', function()
  local rename = os.rename
  os.rename = function(from, to)
    if to == 'C:/RigStudioTest/response.json' then return nil end
    return rename(from, to)
  end
  files['C:/RigStudioTest/request.json'] = bridge.encode({ protocol = 1, id = 'publication', expiresAt = (clock + 20) * 1000,
    action = 'setParam', payload = { guid = fx().guid, ident = 'gain', value = 0.23 } })
  bridge.poll_request(); local after = writes
  assert(fx().params[1].value == 0.23 and files['C:/RigStudioTest/request.json'] == nil)
  bridge.poll_request(); assert(writes == after)
  os.rename = rename; bridge.poll_request()
  local response = bridge.decode(files['C:/RigStudioTest/response.json'])
  assert(response.id == 'publication' and response.ok and writes == after)
end)
test('interrupted Windows ledger replacement preserves receipts on restart', function()
  local rename = os.rename
  os.rename = function(from, to)
    if to == 'C:/RigStudioTest/consumed.json' then return nil end
    return rename(from, to)
  end
  local before = writes
  assert(not request('interrupted', 'setParam', { guid = fx().guid, ident = 'gain', value = 0.99 }).ok)
  assert(writes == before and files['C:/RigStudioTest/consumed.json'] == nil)
  os.rename = rename; bridge = dofile(source)
  assert(not request('once', 'setParam', { guid = fx().guid, ident = 'gain', value = 0.99 }).ok)
  assert(writes == before)
end)
io.open, os.remove, os.rename, os.time = native_io, native_remove, native_rename, native_time
print('Passed ' .. cases .. ' REAPER bridge tests.')
