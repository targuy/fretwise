-- RigStudio REAPER bridge, protocol 1. REAPER owns audio and complete plugin state.
-- Installed from this template by Electron; no shell, sockets, or external dependencies.
local BRIDGE_DIR = __RIGSTUDIO_BRIDGE_DIR__
local R = reaper
local SECTION = 'RigStudio'
local BRIDGE_VERSION = 2
local MAX_JSON, MAX_FX, MAX_PARAMS, MAX_SCENES = 4 * 1024 * 1024, 32, 4096, 32
local array_mt = { __json_array = true }
local null = {}
local function array(value) return setmetatable(value or {}, array_mt) end
local function fail(message) error(message, 0) end
local function check(value, message) if not value then fail(message) end return value end
local function finite(value) return type(value) == 'number' and value == value and math.abs(value) < math.huge end
local function integer(value, low, high)
  return finite(value) and value % 1 == 0 and value >= low and value <= high
end
local function text(value, limit)
  return type(value) == 'string' and #value > 0 and #value <= (limit or 256) and not value:find('[%z\1-\31]')
end

-- Deliberately small strict JSON codec. Empty arrays retain their type on round-trip.
local function decode(source)
  check(type(source) == 'string' and #source <= MAX_JSON, 'JSON absent ou trop volumineux.')
  local pos, count = 1, 0
  local parse
  local function space() local _, last = source:find('^[ \r\n\t]*', pos); pos = (last or pos - 1) + 1 end
  local function string_value()
    check(source:sub(pos, pos) == '"', 'Chaîne JSON attendue.'); pos = pos + 1
    local output, start = {}, pos
    while pos <= #source do
      local char = source:sub(pos, pos)
      if char == '"' then output[#output + 1] = source:sub(start, pos - 1); pos = pos + 1; return table.concat(output) end
      if char == '\\' then
        output[#output + 1] = source:sub(start, pos - 1); pos = pos + 1
        local escaped = source:sub(pos, pos)
        local escapes = { ['"'] = '"', ['\\'] = '\\', ['/'] = '/', b = '\b', f = '\f', n = '\n', r = '\r', t = '\t' }
        if escaped == 'u' then
          local hex = source:sub(pos + 1, pos + 4)
          check(#hex == 4 and hex:match('^%x+$'), 'Échappement Unicode invalide.')
          local code = tonumber(hex, 16); pos = pos + 5
          if code >= 0xD800 and code <= 0xDBFF then
            check(source:sub(pos, pos + 1) == '\\u', 'Paire Unicode incomplète.')
            local tail = source:sub(pos + 2, pos + 5)
            check(#tail == 4 and tail:match('^%x+$'), 'Paire Unicode invalide.')
            local low = tonumber(tail, 16)
            check(low >= 0xDC00 and low <= 0xDFFF, 'Paire Unicode invalide.')
            code = 0x10000 + (code - 0xD800) * 0x400 + low - 0xDC00; pos = pos + 6
          else check(code < 0xDC00 or code > 0xDFFF, 'Paire Unicode invalide.') end
          output[#output + 1] = utf8.char(code)
        else check(escapes[escaped], 'Échappement JSON invalide.'); output[#output + 1] = escapes[escaped]; pos = pos + 1 end
        start = pos
      else check(char:byte() >= 32, 'Caractère de contrôle JSON.'); pos = pos + 1 end
    end
    fail('Chaîne JSON incomplète.')
  end
  parse = function(depth)
    count = count + 1; check(depth <= 24 and count <= 150000, 'JSON trop complexe.'); space()
    local char = source:sub(pos, pos)
    if char == '"' then return string_value() end
    if char == '{' or char == '[' then
      local is_array, result = char == '[', char == '[' and array() or {}; pos = pos + 1; space()
      local closing = is_array and ']' or '}'
      if source:sub(pos, pos) == closing then pos = pos + 1; return result end
      while true do
        local key
        if is_array then key = #result + 1 else
          space(); key = string_value(); check(result[key] == nil, 'Clé JSON dupliquée.'); space()
          check(source:sub(pos, pos) == ':', 'Deux-points JSON attendu.'); pos = pos + 1
        end
        result[key] = parse(depth + 1); space()
        local separator = source:sub(pos, pos); pos = pos + 1
        if separator == closing then return result end
        check(separator == ',', 'Séparateur JSON invalide.')
      end
    end
    for token, value in pairs({ ['true'] = true, ['false'] = false, ['null'] = null }) do
      if source:sub(pos, pos + #token - 1) == token then pos = pos + #token; return value end
    end
    local start = pos
    if char == '-' then pos = pos + 1 end
    if source:sub(pos, pos) == '0' then pos = pos + 1 else
      check(source:sub(pos, pos):match('[1-9]'), 'Nombre JSON invalide.')
      repeat pos = pos + 1 until not source:sub(pos, pos):match('%d')
    end
    if source:sub(pos, pos) == '.' then
      pos = pos + 1; check(source:sub(pos, pos):match('%d'), 'Fraction JSON invalide.')
      repeat pos = pos + 1 until not source:sub(pos, pos):match('%d')
    end
    if source:sub(pos, pos):match('[eE]') then
      pos = pos + 1
      if source:sub(pos, pos):match('[+-]') then pos = pos + 1 end
      check(source:sub(pos, pos):match('%d'), 'Exposant JSON invalide.')
      repeat pos = pos + 1 until not source:sub(pos, pos):match('%d')
    end
    local number = tonumber(source:sub(start, pos - 1)); check(finite(number), 'Nombre JSON hors limites.'); return number
  end
  local value = parse(0); space(); check(pos > #source, 'Données après JSON.'); return value
end

local function encode(value)
  local ancestors = {}
  local function visit(item, depth)
    check(depth <= 24, 'JSON trop profond.')
    if item == null then return 'null' end
    local kind = type(item)
    if kind == 'boolean' then return item and 'true' or 'false' end
    if kind == 'number' then check(finite(item), 'Nombre non fini.'); return string.format('%.17g', item) end
    if kind == 'string' then
      return '"' .. item:gsub('[%z\1-\31\\"]', function(char)
        local escaped = { ['"'] = '\\"', ['\\'] = '\\\\', ['\n'] = '\\n', ['\r'] = '\\r', ['\t'] = '\\t' }
        return escaped[char] or string.format('\\u%04x', char:byte())
      end) .. '"'
    end
    check(kind == 'table' and not ancestors[item], 'Valeur JSON invalide ou cyclique.'); ancestors[item] = true
    local output, is_array = {}, getmetatable(item) == array_mt
    if is_array then for index = 1, #item do output[#output + 1] = visit(item[index], depth + 1) end
    else
      local keys = {}; for key in pairs(item) do check(type(key) == 'string', 'Clé JSON invalide.'); keys[#keys + 1] = key end
      table.sort(keys)
      for _, key in ipairs(keys) do output[#output + 1] = visit(key, depth + 1) .. ':' .. visit(item[key], depth + 1) end
    end
    ancestors[item] = nil
    return (is_array and '[' or '{') .. table.concat(output, ',') .. (is_array and ']' or '}')
  end
  local result = visit(value, 0); check(#result <= MAX_JSON, 'Réponse trop volumineuse.'); return result
end

local function read_file(path, limit)
  local file = io.open(path, 'rb'); if not file then return nil end
  local bytes = file:read((limit or MAX_JSON) + 1); file:close()
  check(#bytes <= (limit or MAX_JSON), 'Fichier trop volumineux.'); return bytes
end
local function atomic_write(path, bytes)
  local temporary = path .. '.tmp'
  local file = check(io.open(temporary, 'wb'), 'Écriture du pont impossible.')
  local ok, reason = file:write(bytes); local closed = file:close()
  check(ok and closed, 'Publication du pont impossible : ' .. tostring(reason))
  -- Windows rename cannot replace an existing file. Readers see either absence or a complete file.
  os.remove(path)
  check(os.rename(temporary, path), 'Publication du pont impossible.')
end
local function ext(project, key) local _, value = R.GetProjExtState(project, SECTION, key); return value or '' end
local function put(project, key, value) check(R.SetProjExtState(project, SECTION, key, value) > 0, 'Métadonnées projet non enregistrées.') end
local function project_valid(project)
  return project ~= nil and R.ValidatePtr(project, 'ReaProject*') and ext(project, 'protocol') == '1' and text(ext(project, 'projectId'), 128)
end
local tracked = nil
local active_at_start = R.EnumProjects(-1, '')
if project_valid(active_at_start) then tracked = active_at_start end
local last_midi, midi_warning
local midi_cursor
local cc_values = {}
local function reset_midi_cursor()
  midi_cursor = R.MIDI_GetRecentInputEvent(0); cc_values = {}
  -- Remember held CC values without executing history. A repeated high value
  -- after startup/rebinding is not a fresh foot-switch press.
  for index = 0, 1023 do
    local sequence, bytes, _, device = R.MIDI_GetRecentInputEvent(index)
    if sequence == 0 then break end
    local status, number, value = bytes:byte(1, 3)
    if status and (status & 0xF0) == 0xB0 and number and number < 128 and value and value < 128 then
      local key = (device & 0xFFFF) .. ':' .. ((status & 0x0F) + 1) .. ':' .. number
      if cc_values[key] == nil then cc_values[key] = value end
    end
  end
end
reset_midi_cursor()

local function own_track(optional)
  if not project_valid(tracked) then
    tracked = nil; if optional then return nil end
    fail('Aucun projet RigStudio associé. Créez ou ouvrez un rig PC.')
  end
  local guid = ext(tracked, 'trackGuid')
  for index = 0, R.CountTracks(tracked) - 1 do
    local track = R.GetTrack(tracked, index)
    if R.GetTrackGUID(track) == guid then return tracked, track end
  end
  if optional then return nil end
  fail('Piste RigStudio absente. Aucune autre piste ne sera modifiée.')
end
local function catalog()
  local result, seen = array(), {}
  for index = 0, 9999 do
    local ok, name, ident = R.EnumInstalledFX(index); if not ok then return result end
    if text(name, 1024) and text(ident, 2048) and not seen[ident] then
      seen[ident] = true; result[#result + 1] = { name = name, ident = ident }
    end
  end
  fail('Catalogue REAPER trop volumineux.')
end
local function same_plugin_ident(expected, actual)
  if type(expected) ~= 'string' or type(actual) ~= 'string' then return false end
  local function path(value)
    value = value:gsub('\\', '/')
    if value:match('^[A-Za-z]:/') then value = value:lower() end
    return value
  end
  expected, actual = path(expected), path(actual)
  if expected == actual then return true end
  -- REAPER 7.76 reports a catalog pathname but appends its native VST identity
  -- to fx_ident: <numeric-id for VST2; <numeric-id{32-hex-UID for VST3.
  -- Strip only that qualified suffix. Never reduce a path to its basename,
  -- ignore an expected component ID, or substitute a display-name match.
  local base, number, component = actual:match('^(.-)<(%-?%d+){(%x+)$')
  if base then
    return #number <= 11 and #component == 32 and base:lower():match('%.vst3$') ~= nil and expected == base
  end
  base, number = actual:match('^(.-)<(%-?%d+)$')
  return base ~= nil and #number <= 11 and base:lower():match('%.dll$') ~= nil and expected == base
end
local function find_plugin(ident)
  check(text(ident, 2048), 'Identifiant plugin invalide.')
  for _, plugin in ipairs(catalog()) do if same_plugin_ident(plugin.ident, ident) then return plugin end end
  fail('Plugin absent du catalogue REAPER : ' .. ident)
end
local function tone_state_header(encoded)
  -- REAPER 7.76 VST3 chunk: little-endian component byte length and version 1,
  -- followed by T3KB + JUCE ValueTree. Decode only its bounded metadata prefix;
  -- embedded NAM/IR bytes never cross IPC or need parsing here.
  check(type(encoded) == 'string' and #encoded > 32 and #encoded <= 180 * 1024 * 1024 and #encoded % 4 == 0, 'État TONE3000 hors limites.')
  local chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  local values = {}; for index = 1, #chars do values[chars:sub(index, index)] = index - 1 end
  local prefix, output = encoded:sub(1, 8192), {}
  for index = 1, #prefix, 4 do
    local a, b, c, d = prefix:sub(index, index), prefix:sub(index + 1, index + 1), prefix:sub(index + 2, index + 2), prefix:sub(index + 3, index + 3)
    check(values[a] and values[b] and (values[c] or c == '=') and (values[d] or d == '=')
      and (c ~= '=' or d == '=') and (c ~= '=' and d ~= '=' or index + 3 == #encoded), 'État TONE3000 base64 invalide.')
    local packed = (values[a] << 18) | (values[b] << 12) | ((values[c] or 0) << 6) | (values[d] or 0)
    output[#output + 1] = string.char((packed >> 16) & 255)
    if c ~= '=' then output[#output + 1] = string.char((packed >> 8) & 255) end
    if d ~= '=' then output[#output + 1] = string.char(packed & 255) end
  end
  local bytes = table.concat(output)
  local component_size, version = string.unpack('<I4I4', bytes)
  local padding = encoded:sub(-2) == '==' and 2 or encoded:sub(-1) == '=' and 1 or 0
  check(component_size >= 32 and component_size <= 128 * 1024 * 1024 and version == 1
    and component_size + 8 <= #encoded // 4 * 3 - padding, 'Conteneur VST3 TONE3000 non qualifié.')
  check(bytes:sub(9, 12) == 'T3KB', 'État TONE3000 T3KB absent.')
  local position, limit = 13, math.min(#bytes, component_size + 8)
  local function take(size)
    check(integer(size, 0, 4096) and position + size - 1 <= limit, 'Métadonnées TONE3000 tronquées.')
    local result = bytes:sub(position, position + size - 1); position = position + size; return result
  end
  local function string_value()
    local last = bytes:find('\0', position, true)
    check(last and last - position <= 1024 and last <= limit, 'Chaîne TONE3000 invalide.')
    local result = take(last - position); take(1); return result
  end
  local function compressed()
    local width = take(1):byte(); check(width <= 4, 'Compteur TONE3000 invalide.')
    local value, data = 0, take(width)
    for index = 1, width do value = value | (data:byte(index) << ((index - 1) * 8)) end
    return value
  end
  check(string_value() == 'TONE3000State', 'Racine TONE3000 non qualifiée.')
  local count, result, seen = compressed(), {}, {}
  check(count <= 64, 'Trop de métadonnées TONE3000.')
  for _ = 1, count do
    local key = string_value(); check(not seen[key], 'Métadonnée TONE3000 dupliquée.'); seen[key] = true
    local raw = take(compressed())
    if key == 'activePresetId' or key == 'activePresetName' then
      check(#raw >= 2 and raw:byte(1) == 5 and raw:sub(-1) == '\0' and not raw:sub(2, -2):find('\0', 1, true), 'Identité preset TONE3000 invalide.')
      result[key] = raw:sub(2, -2)
    elseif key == 'schemaVersion' then
      check(#raw == 5 and raw:byte(1) == 1 and string.unpack('<i4', raw, 2) == 1, 'Schéma TONE3000 non qualifié.')
      result.schemaVersion = 1
    end
  end
  check(result.schemaVersion == 1 and result.activePresetId ~= nil and result.activePresetName ~= nil, 'Identité preset TONE3000 indisponible.')
  return result
end
local function tone_state(track, index)
  local available, chunk = R.TrackFX_GetNamedConfigParm(track, index, 'vst_chunk', '')
  check(available, 'Lecture de l’état TONE3000 indisponible.'); return tone_state_header(chunk)
end
local function fx_index(track, guid)
  check(text(guid, 128), 'GUID effet invalide.')
  for index = 0, R.TrackFX_GetCount(track) - 1 do if R.TrackFX_GetFXGUID(track, index) == guid then return index end end
  fail('Effet introuvable : ' .. guid)
end
local function parameter_index(track, fx, ident)
  check(text(ident, 256), 'Identifiant paramètre invalide.')
  local index = R.TrackFX_GetParamFromIdent(track, fx, ident)
  check(index >= 0 and index < R.TrackFX_GetNumParams(track, fx), 'Paramètre absent ou modifié : ' .. ident)
  local ok, actual = R.TrackFX_GetParamIdent(track, fx, index, '')
  check(ok and actual == ident, 'Identité paramètre ambiguë.'); return index
end
local function parameter_eligible(track, fx, index)
  -- JUCE VST3 exposes 16 * 130 synthetic MIDI controls as nonautomatable
  -- parameters. Writing them can dispatch MIDI or reload a plugin preset.
  -- Missing host metadata fails closed; the native editor remains available.
  local available, value = R.TrackFX_GetNamedConfigParm(track, fx, 'param.' .. index .. '.automatable', '')
  if not available or tonumber(value) == nil then return false, 'unknown' end
  if tonumber(value) ~= 1 then return false, 'nonautomatable' end
  local identified, ident = R.TrackFX_GetParamIdent(track, fx, index, '')
  if not identified or not text(ident, 256) then return false, 'identity' end
  local _, name = R.TrackFX_GetParamName(track, fx, index, '')
  local _, fx_name = R.TrackFX_GetFXName(track, fx, '')
  -- JUCE's ProgramChangeParameter is itself automatable. REAPER does not expose
  -- the VST3 kIsProgramChange flag here, so exclude its exact documented label
  -- conservatively, plus the native program identity. This is not a universal
  -- classifier for every third-party preset selector.
  if ident == ':program' or ((fx_name or ''):match('^VST3:') and name == 'Program') then return false, 'program' end
  return true, nil, ident, name
end
local function eligible_parameters(track, fx)
  local count = R.TrackFX_GetNumParams(track, fx)
  local _, name = R.TrackFX_GetFXName(track, fx, '')
  check(integer(count, 0, MAX_PARAMS), 'Plugin avec plus de 4096 paramètres non pris en charge : ' .. tostring(name) .. ' ; paramètres=' .. count)
  local result, excluded = array(), { unknown = 0, nonautomatable = 0, identity = 0, program = 0 }
  for index = 0, count - 1 do
    local eligible, reason, ident, param_name = parameter_eligible(track, fx, index)
    if eligible then result[#result + 1] = { index = index, ident = ident, name = param_name }
    else excluded[reason] = excluded[reason] + 1 end
  end
  return result, excluded
end
local function usable_fx(track, index)
  check(not R.TrackFX_GetOffline(track, index), 'Plugin hors ligne : ouvrez REAPER pour le réactiver.')
  local _, name = R.TrackFX_GetFXName(track, index, '')
  check(not (name or ''):lower():find('!!!', 1, true), 'Plugin manquant : ' .. (name or ''))
  local ok, container = R.TrackFX_GetNamedConfigParm(track, index, 'container_count', '')
  check(not ok or tonumber(container) == nil or tonumber(container) == 0, 'Conteneurs FX imbriqués non pris en charge.')
  local identified, ident = R.TrackFX_GetNamedConfigParm(track, index, 'fx_ident', '')
  check(identified and text(ident, 2048), 'Identité plugin indisponible.')
  find_plugin(ident)
end
local function effects(track)
  local result, warnings = array(), array(); check(R.TrackFX_GetCount(track) <= MAX_FX, 'Maximum 32 effets par rig PC.')
  for index = 0, R.TrackFX_GetCount(track) - 1 do
    local _, name = R.TrackFX_GetFXName(track, index, '')
    local _, ident = R.TrackFX_GetNamedConfigParm(track, index, 'fx_ident', '')
    local item = { guid = R.TrackFX_GetFXGUID(track, index), name = name or '', ident = ident or '',
      enabled = R.TrackFX_GetEnabled(track, index), offline = R.TrackFX_GetOffline(track, index), parameters = array() }
    local eligible, excluded = eligible_parameters(track, index)
    if excluded.unknown > 0 then warnings[#warnings + 1] = item.name .. ' : éligibilité à l’automation inconnue pour ' .. excluded.unknown .. ' paramètres ; édition native requise.' end
    if excluded.nonautomatable + excluded.program + excluded.identity > 0 then
      warnings[#warnings + 1] = item.name .. ' : ' .. (excluded.nonautomatable + excluded.program + excluded.identity) .. ' paramètres non automatisables, programme ou sans identité exclus des contrôles et scènes.'
    end
    local seen = {}
    for _, parameter in ipairs(eligible) do
      local param, param_ident = parameter.index, parameter.ident
        check(not seen[param_ident], 'Identifiants paramètres dupliqués.'); seen[param_ident] = true
        local _, formatted = R.TrackFX_GetFormattedParamValue(track, index, param, '')
        local value = R.TrackFX_GetParamNormalized(track, index, param)
        if finite(value) and value >= 0 and value <= 1 then
          local entry = { ident = param_ident, index = param, name = parameter.name or param_ident, value = value, formatted = formatted or '' }
          local step_ok, step, _, _, toggle = R.TrackFX_GetParameterStepSizes(track, index, param)
          if step_ok then if finite(step) and step > 0 and step <= 1 then entry.step = step end; entry.toggle = toggle == true end
          item.parameters[#item.parameters + 1] = entry
        end
    end
    result[#result + 1] = item
  end
  return result, warnings
end
local function scenes(project)
  local raw = ext(project, 'scenes'); if raw == '' then return array() end
  local value = decode(raw)
  check(getmetatable(value) == array_mt and #value <= MAX_SCENES, 'Métadonnées scènes invalides.'); return value
end
local function binding(value)
  if value == nil then return nil end
  check(type(value) == 'table' and (value.type == 'pc' or value.type == 'cc') and integer(value.channel, 1, 16)
    and integer(value.number, 0, 127) and integer(value.device, -1, 65535), 'Affectation MIDI invalide.')
  for key in pairs(value) do check(key == 'type' or key == 'channel' or key == 'number' or key == 'device', 'Champ MIDI inconnu.') end
  return { type = value.type, channel = value.channel, number = value.number, device = value.device }
end
local function mapping_unique(items, id, midi)
  if not midi then return end
  for _, scene in ipairs(items) do
    local other = scene.midi
    if scene.id ~= id and other and other.type == midi.type and other.channel == midi.channel and other.number == midi.number then
      check(other.device ~= midi.device and other.device ~= -1 and midi.device ~= -1, 'Affectation MIDI déjà utilisée par ' .. tostring(scene.name))
    end
  end
end
local function scene_plan(track, scene)
  check(type(scene.fx) == 'table' and #scene.fx == R.TrackFX_GetCount(track), 'Scène périmée : nombre d’effets modifié.')
  local plan = array()
  for position, saved in ipairs(scene.fx) do
    check(type(saved) == 'table' and saved.guid == R.TrackFX_GetFXGUID(track, position - 1), 'Scène périmée : ordre ou identité des effets modifié.')
    check(type(saved.enabled) == 'boolean' and type(saved.parameters) == 'table', 'État scène invalide.')
    usable_fx(track, position - 1)
    local eligible, seen, parameters = eligible_parameters(track, position - 1), {}, array()
    check(#saved.parameters == #eligible, 'Scène périmée : paramètres du plugin modifiés.')
    for _, parameter in ipairs(saved.parameters) do
      check(type(parameter) == 'table' and finite(parameter.value) and parameter.value >= 0 and parameter.value <= 1, 'Valeur de scène invalide.')
      local index = parameter_index(track, position - 1, parameter.ident)
      check(parameter_eligible(track, position - 1, index), 'Paramètre exclu des scènes : ' .. parameter.ident)
      check(not seen[index], 'Paramètre de scène dupliqué.'); seen[index] = true
      parameters[#parameters + 1] = { index = index, value = parameter.value }
    end
    plan[#plan + 1] = { index = position - 1, enabled = saved.enabled, parameters = parameters }
  end
  return plan
end
local function clear_scene(project) put(project, 'activeSceneId', '') end
local function verify_controls(track, expected)
  check(#expected == R.TrackFX_GetCount(track), 'Topologie modifiée pendant le rappel.')
  for index, item in ipairs(expected) do
    check(item.guid == R.TrackFX_GetFXGUID(track, index - 1) and item.enabled == R.TrackFX_GetEnabled(track, index - 1), 'État effet non confirmé.')
    for _, parameter in ipairs(item.parameters) do
      local actual = R.TrackFX_GetParamNormalized(track, index - 1, parameter_index(track, index - 1, parameter.ident))
      check(finite(actual) and math.abs(actual - parameter.value) <= 0.000001, 'Valeur de scène non confirmée : ' .. parameter.ident)
    end
  end
end
local function recall(project, track, id)
  local chosen
  for _, scene in ipairs(scenes(project)) do if scene.id == id then chosen = scene end end
  check(chosen, 'Scène introuvable.')
  local plan = scene_plan(track, chosen) -- all identities validated before any setter
  local previous = effects(track)
  local ok, message = pcall(function()
    for _, item in ipairs(plan) do
      for _, parameter in ipairs(item.parameters) do
        check(R.TrackFX_SetParamNormalized(track, item.index, parameter.index, parameter.value), 'Paramètre refusé par REAPER.')
      end
      R.TrackFX_SetEnabled(track, item.index, item.enabled)
      check(R.TrackFX_GetEnabled(track, item.index) == item.enabled, 'Bypass non confirmé.')
    end
    verify_controls(track, chosen.fx)
  end)
  if not ok then
    -- Best-effort rollback uses the fully captured state; failure stays explicit and never replays MIDI.
    local restored = pcall(function()
      for index, item in ipairs(previous) do
        for _, parameter in ipairs(item.parameters) do check(R.TrackFX_SetParamNormalized(track, index - 1, parameter.index, parameter.value), 'Restauration paramètre refusée.') end
        R.TrackFX_SetEnabled(track, index - 1, item.enabled)
      end
      verify_controls(track, previous)
    end)
    clear_scene(project); fail(tostring(message) .. (restored and ' État précédent restauré.' or ' Restauration incertaine : vérifier REAPER.'))
  end
  put(project, 'activeSceneId', chosen.id); R.MarkProjectDirty(project)
end
local function inputs()
  local audio, midi = array(), array()
  for index = 0, math.min(R.GetNumAudioInputs(), 256) - 1 do audio[#audio + 1] = R.GetInputChannelName(index) or ('Entrée ' .. (index + 1)) end
  for index = 0, math.min(R.GetNumMIDIInputs(), 256) - 1 do
    local ok, name = R.GetMIDIInputName(index, ''); if ok then midi[#midi + 1] = { id = index, name = name } end
  end
  return audio, midi
end
local function project_path(project)
  for index = 0, 255 do local value, path = R.EnumProjects(index, ''); if not value then break end; if value == project then return path or '' end end
  return ''
end
local function snapshot()
  local audio, midi = inputs()
  local result = { protocol = 1, bridgeVersion = BRIDGE_VERSION, version = R.GetAppVersion(), projectId = '', name = '', projectPath = '', trackGuid = '',
    effects = array(), scenes = array(), dirty = false, monitoring = false, input = 0, audioInputs = audio, midiInputs = midi, warnings = array() }
  if last_midi then result.lastMidi = last_midi end
  if midi_warning then result.warnings[#result.warnings + 1] = midi_warning end
  local project, track = own_track(true); if not project then return result end
  result.projectId, result.name, result.projectPath = ext(project, 'projectId'), ext(project, 'name'), project_path(project)
  result.trackGuid, result.scenes = R.GetTrackGUID(track), scenes(project)
  local effect_warnings; result.effects, effect_warnings = effects(track)
  for _, warning in ipairs(effect_warnings) do result.warnings[#result.warnings + 1] = warning end
  result.dirty = R.IsProjectDirty(project) ~= 0
  result.monitoring = R.GetMediaTrackInfo_Value(track, 'I_RECMON') ~= 0 and R.GetMediaTrackInfo_Value(track, 'I_RECARM') ~= 0
  result.input = R.GetMediaTrackInfo_Value(track, 'I_RECINPUT')
  local active = ext(project, 'activeSceneId')
  for _, scene in ipairs(result.scenes) do
    if scene.id == active and pcall(verify_controls, track, scene.fx) then result.activeSceneId = active end
  end
  for _, item in ipairs(result.effects) do
    if item.offline or item.name:find('!!!', 1, true) then result.warnings[#result.warnings + 1] = 'Plugin hors ligne ou manquant : ' .. item.name end
    local available = pcall(find_plugin, item.ident)
    if not available then result.warnings[#result.warnings + 1] = 'Plugin absent du catalogue : ' .. item.name end
  end
  for _, scene in ipairs(result.scenes) do
    local ok, reason = pcall(scene_plan, track, scene)
    if not ok then result.warnings[#result.warnings + 1] = tostring(scene.name) .. ' : ' .. tostring(reason) end
  end
  result.warnings[#result.warnings + 1] = 'Les fichiers NAM/IR internes aux plugins restent à vérifier dans leur interface native.'
  return result
end

local function safe_project_path(path)
  check(text(path, 2048), 'Chemin projet invalide.')
  local normalized, root = path:gsub('\\', '/'), BRIDGE_DIR:gsub('\\', '/'):gsub('/+$', '') .. '/projects/'
  check(normalized:sub(1, #root):lower() == root:lower(), 'Projet hors bibliothèque RigStudio.')
  local filename = normalized:sub(#root + 1)
  check(#filename > 4 and #filename <= 200 and not filename:find('[/:\\]') and not filename:find('..', 1, true)
    and filename:lower():match('%.rpp$') and not filename:find('[<>|?*"]'), 'Nom de projet non autorisé.')
  return path
end
local function new_tab()
  local before = R.EnumProjects(-1, ''); R.Main_OnCommand(40859, 0)
  local project = R.EnumProjects(-1, ''); check(project and project ~= before, 'Nouvel onglet REAPER non créé.'); return project
end
local function add_fx(track, plugin)
  local before = R.TrackFX_GetCount(track); check(before < MAX_FX, 'Maximum 32 effets par rig PC.')
  local index = R.TrackFX_AddByName(track, plugin.ident, false, -1)
  check(index >= 0 and R.TrackFX_GetCount(track) == before + 1, 'Chargement du plugin impossible : ' .. plugin.name)
  local _, actual = R.TrackFX_GetNamedConfigParm(track, index, 'fx_ident', '')
  local _, actual_name = R.TrackFX_GetFXName(track, index, '')
  if not same_plugin_ident(plugin.ident, actual) or actual_name ~= plugin.name then
    R.TrackFX_Delete(track, index); fail('Identité du plugin chargé différente : ' .. plugin.name .. ' ; attendu=' .. plugin.ident .. ' ; obtenu=' .. tostring(actual))
  end
  usable_fx(track, index); return index
end
local function starters()
  local installed, selected = catalog(), array()
  local patterns = {
    { label = 'TONE3000 VST3', match = function(name) return name:match('^VST3: TONE3000 %(') ~= nil end },
    { label = 'ReaEQ', match = function(name) return name == 'VST: ReaEQ (Cockos)' end },
    { label = 'ReaDelay', match = function(name) return name == 'VST: ReaDelay (Cockos)' end },
    { label = 'ReaVerbate', match = function(name) return name == 'VST: ReaVerbate (Cockos)' end },
  }
  for _, definition in ipairs(patterns) do
    local candidate
    for _, plugin in ipairs(installed) do
      if definition.match(plugin.name) then check(not candidate, 'Plusieurs plugins correspondent à ' .. definition.label); candidate = plugin end
    end
    check(candidate, 'Plugin requis absent : ' .. definition.label); selected[#selected + 1] = candidate
  end
  return selected
end
local function command(action, payload)
  payload = payload or {}; check(type(payload) == 'table' and payload ~= null, 'Payload invalide.')
  if action == 'snapshot' then return snapshot() end
  if action == 'catalog' then return catalog() end
  if action == 'createRig' then
    check(text(payload.id, 128) and payload.id:match('^[%w_-]+$') and text(payload.name, 160) and type(payload.starter) == 'boolean', 'Nouveau rig invalide.')
    local plugins = payload.starter and starters() or array() -- complete catalog preflight before creating anything
    local project = new_tab(); tracked = project
    R.InsertTrackAtIndex(0, false); local track = check(R.GetTrack(project, 0), 'Piste non créée.')
    R.GetSetMediaTrackInfo_String(track, 'P_NAME', 'RigStudio · ' .. payload.name, true)
    R.SetMediaTrackInfo_Value(track, 'I_RECARM', 0); R.SetMediaTrackInfo_Value(track, 'I_RECMON', 0)
    R.SetMediaTrackInfo_Value(track, 'I_RECINPUT', 0)
    put(project, 'protocol', '1'); put(project, 'projectId', payload.id); put(project, 'name', payload.name)
    put(project, 'trackGuid', R.GetTrackGUID(track)); put(project, 'scenes', '[]'); put(project, 'activeSceneId', '')
    for _, plugin in ipairs(plugins) do add_fx(track, plugin) end
    R.TrackList_AdjustWindows(false); R.MarkProjectDirty(project); reset_midi_cursor(); return snapshot()
  end
  if action == 'openProject' then
    local path = safe_project_path(payload.path); check(read_file(path, 128 * 1024 * 1024), 'Projet enregistré absent.')
    new_tab(); R.Main_openProject(path)
    local opened = R.EnumProjects(-1, ''); check(project_valid(opened), 'Projet sans marque RigStudio : aucune édition autorisée.')
    tracked = opened; own_track()
    reset_midi_cursor(); midi_warning = nil; return snapshot()
  end
  local project, track = own_track()
  if action == 'loadTonePreset' then
    check(text(payload.presetName, 256) and text(payload.primerName, 256) and payload.presetName ~= payload.primerName,
      'Noms de presets TONE3000 invalides.')
    for _, id in ipairs({ payload.presetId or '', payload.primerId or '' }) do
      check(type(id) == 'string' and #id == 37 and id:match('^user:%x+$'), 'Identité de preset TONE3000 invalide.')
    end
    check(payload.presetId ~= payload.primerId, 'Identités de presets TONE3000 dupliquées.')
    check(project_path(project) == '' and #scenes(project) == 0, 'Le chargement TONE3000 nécessite un nouveau rig sans scène.')
    check(R.GetMediaTrackInfo_Value(track, 'I_RECMON') == 0 and R.GetMediaTrackInfo_Value(track, 'I_RECARM') == 0,
      'Désactivez l’écoute avant de charger le preset TONE3000.')
    local index = fx_index(track, payload.guid); usable_fx(track, index)
    local _, fx_name = R.TrackFX_GetFXName(track, index, '')
    check(fx_name == 'VST3: TONE3000 (TONE3000)', 'Cette commande nécessite le plugin TONE3000 VST3 exact.')
    local before = tone_state(track, index) -- qualify the native header before any program change
    local function select(name)
      check(R.TrackFX_SetPreset(track, index, name), 'Preset TONE3000 absent de la liste REAPER : ' .. name)
      local has_name, observed_name = R.TrackFX_GetPreset(track, index, '')
      local observed_index, count = R.TrackFX_GetPresetIndex(track, index)
      check(has_name and observed_name == name and integer(observed_index, 0, count - 1),
        'Sélection du preset TONE3000 non confirmée ; aucun rejeu automatique.')
      return tone_state(track, index), observed_index
    end
    local state, selected_index = select(payload.presetName)
    if state.activePresetId ~= payload.presetId or state.activePresetName ~= payload.presetName then
      -- JUCE suppresses the very first program 0 while no preset is active.
      -- Only that observed no-op permits selecting the app-published duplicate
      -- with a distinct ID. No personal preset is used as an intermediate.
      check(before.activePresetId == '' and state.activePresetId == '' and selected_index == 0,
        'Preset TONE3000 non chargé ; état incertain, aucun rejeu automatique.')
      local primed = select(payload.primerName)
      check(primed.activePresetId == payload.primerId and primed.activePresetName == payload.primerName,
        'Amorçage TONE3000 non confirmé ; aucun rejeu automatique.')
      state = select(payload.presetName)
    end
    check(state.activePresetId == payload.presetId and state.activePresetName == payload.presetName,
      'Identité du preset TONE3000 chargé non confirmée ; aucun rejeu automatique.')
    clear_scene(project)
  elseif action == 'saveProject' then
    local path = safe_project_path(payload.path)
    -- Saving never interrupts audio. Explicit opening restores the native monitoring state.
    R.Main_SaveProjectEx(project, path, 8)
    check(read_file(path, 128 * 1024 * 1024) and R.IsProjectDirty(project) == 0 and project_path(project):gsub('\\', '/'):lower() == path:gsub('\\', '/'):lower(), 'Sauvegarde REAPER non confirmée.')
  elseif action == 'addFx' then add_fx(track, find_plugin(payload.ident)); clear_scene(project)
  elseif action == 'removeFx' then check(R.TrackFX_Delete(track, fx_index(track, payload.guid)), 'Suppression effet refusée.'); clear_scene(project)
  elseif action == 'moveFx' then
    check(payload.delta == -1 or payload.delta == 1, 'Déplacement invalide.')
    local index = fx_index(track, payload.guid); local target = index + payload.delta
    check(target >= 0 and target < R.TrackFX_GetCount(track), 'Déplacement hors chaîne.')
    R.TrackFX_CopyToTrack(track, index, track, target, true)
    check(R.TrackFX_GetFXGUID(track, target) == payload.guid, 'Déplacement non confirmé.'); clear_scene(project)
  elseif action == 'setParam' then
    check(finite(payload.value) and payload.value >= 0 and payload.value <= 1, 'Paramètre normalisé attendu entre 0 et 1.')
    local index = fx_index(track, payload.guid); usable_fx(track, index)
    local parameter = parameter_index(track, index, payload.ident)
    check(parameter_eligible(track, index, parameter), 'Paramètre non automatisable, programme ou éligibilité inconnue : utilisez l’interface native.')
    check(R.TrackFX_SetParamNormalized(track, index, parameter, payload.value), 'Paramètre refusé par REAPER.'); clear_scene(project)
  elseif action == 'setEnabled' then
    check(type(payload.enabled) == 'boolean', 'Bypass invalide.'); local index = fx_index(track, payload.guid); usable_fx(track, index)
    R.TrackFX_SetEnabled(track, index, payload.enabled); check(R.TrackFX_GetEnabled(track, index) == payload.enabled, 'Bypass non confirmé.'); clear_scene(project)
  elseif action == 'showFx' then R.TrackFX_Show(track, fx_index(track, payload.guid), 3)
  elseif action == 'setMonitoring' then
    check(type(payload.enabled) == 'boolean', 'Activation audio invalide.')
    local input_count = R.GetNumAudioInputs()
    local valid_input = integer(payload.input, 0, input_count - 1)
    if payload.enabled then
      check(input_count > 0, 'Aucune entrée audio configurée dans REAPER.')
      check(valid_input, 'Entrée audio invalide.')
      for index = 0, R.TrackFX_GetCount(track) - 1 do usable_fx(track, index) end
      check(R.EnumProjects(-1, '') == project, 'Sélectionnez l’onglet RigStudio dans REAPER avant d’écouter.')
    end
    -- Selecting an input while listening is off must not arm the track. An
    -- explicit stop still works if the device disappeared: retain its input.
    if valid_input then R.SetMediaTrackInfo_Value(track, 'I_RECINPUT', payload.input) end
    R.SetMediaTrackInfo_Value(track, 'I_RECARM', payload.enabled and 1 or 0)
    R.SetMediaTrackInfo_Value(track, 'I_RECMON', payload.enabled and 1 or 0)
  elseif action == 'captureScene' or action == 'updateScene' then
    check(text(payload.id, 128) and text(payload.name, 160), 'Identité scène invalide.')
    local items, midi, existing = scenes(project), binding(payload.midi), nil
    for index, item in ipairs(items) do if item.id == payload.id then existing = index end end
    check(action == 'captureScene' or existing, 'Scène introuvable.')
    check(existing or #items < MAX_SCENES, 'Maximum 32 scènes.'); mapping_unique(items, payload.id, midi)
    local item = existing and items[existing] or { id = payload.id, fx = array() }; item.name, item.midi = payload.name, midi
    if action == 'captureScene' then
      item.fx = array()
      for index = 0, R.TrackFX_GetCount(track) - 1 do usable_fx(track, index) end
      for _, effect in ipairs(effects(track)) do
        local saved = { guid = effect.guid, enabled = effect.enabled, parameters = array() }
        for _, parameter in ipairs(effect.parameters) do saved.parameters[#saved.parameters + 1] = { ident = parameter.ident, value = parameter.value } end
        item.fx[#item.fx + 1] = saved
      end
      scene_plan(track, item); if not existing then items[#items + 1] = item end
    end
    -- Validate persisted JSON and complete next response before touching extstate.
    -- A large capture must leave the previous scene library intact and readable.
    local encoded = encode(items); decode(encoded)
    local prospective = snapshot(); prospective.scenes = items
    if action == 'captureScene' then prospective.activeSceneId = item.id end
    encode({ protocol = 1, id = string.rep('x', 128), ok = true, result = prospective })
    put(project, 'scenes', encoded); if action == 'captureScene' then put(project, 'activeSceneId', item.id) end
    reset_midi_cursor()
  elseif action == 'deleteScene' then
    check(text(payload.id, 128), 'Identité scène invalide.'); local items, found = scenes(project), false
    for index = #items, 1, -1 do if items[index].id == payload.id then table.remove(items, index); found = true end end
    check(found, 'Scène introuvable.'); put(project, 'scenes', encode(items)); if ext(project, 'activeSceneId') == payload.id then clear_scene(project) end
  elseif action == 'recallScene' then check(text(payload.id, 128), 'Identité scène invalide.'); recall(project, track, payload.id)
  else fail('Commande REAPER inconnue.') end
  if action ~= 'saveProject' and action ~= 'showFx' then R.MarkProjectDirty(project) end
  return snapshot()
end

local function poll_midi()
  local newest = R.MIDI_GetRecentInputEvent(0)
  if newest == 0 or newest == midi_cursor then return end
  local events, found = {}, midi_cursor == 0
  for index = 0, 1023 do
    local sequence, bytes, _, device = R.MIDI_GetRecentInputEvent(index)
    if sequence == 0 then break end
    if sequence == midi_cursor then found = true; break end
    events[#events + 1] = { bytes = bytes, device = device & 0xFFFF }
  end
  midi_cursor = newest
  if not found then reset_midi_cursor(); midi_warning = 'Historique MIDI dépassé : événements anciens ignorés.'; return end
  for index = #events, 1, -1 do
    local event = events[index]; local status, first, second = event.bytes:byte(1, 3)
    local kind = status and (status & 0xF0)
    if first and first < 128 and (kind == 0xC0 or (kind == 0xB0 and second and second < 128)) then
      local message = { type = kind == 0xC0 and 'pc' or 'cc', channel = (status & 0x0F) + 1, number = first, value = second or first, device = event.device }
      last_midi = message
      local trigger = kind == 0xC0
      if kind == 0xB0 then
        local key = event.device .. ':' .. message.channel .. ':' .. first
        trigger = second >= 64 and (cc_values[key] or 0) < 64; cc_values[key] = second
      end
      local project, track = own_track(true)
      if trigger and project and R.EnumProjects(-1, '') == project then
        local items = scenes(project)
        for _, scene in ipairs(items) do
          local midi = scene.midi
          if midi and midi.type == message.type and midi.channel == message.channel and midi.number == message.number and (midi.device == -1 or midi.device == message.device) then
            mapping_unique(items, scene.id, binding(midi))
            local ok, reason = pcall(recall, project, track, scene.id)
            midi_warning = ok and nil or ('Rappel MIDI refusé : ' .. tostring(reason)); break
          end
        end
      end
    end
  end
end

local ledger = {}
-- os.time has one-second precision. Use its conservative upper bound so expired
-- requests can never run during the fractional final second of their deadline.
local function now_ms() return (os.time() + 1) * 1000 end
local function consume(id, expiry)
  local timestamp, clean, count = now_ms(), {}, 0
  for key, value in pairs(ledger) do if finite(value) and value >= timestamp then clean[key] = value; count = count + 1 end end
  check(not clean[id], 'Requête déjà consommée ; aucun rejeu.'); check(count < 512, 'Trop de requêtes actives.')
  -- Preserve the complete previous ledger before replacing the Windows current
  -- file. A crash in remove/rename cannot erase receipts for completed commands.
  atomic_write(BRIDGE_DIR .. '/consumed.previous.json', encode(clean))
  clean[id] = expiry; atomic_write(BRIDGE_DIR .. '/consumed.json', encode(clean)); ledger = clean
end
local last_request_bytes
local pending_response, pending_since
local function publish_response()
  if not pending_response then return true end
  local ok, reason = pcall(atomic_write, BRIDGE_DIR .. '/response.json', pending_response)
  if ok then pending_response, pending_since = nil, nil; return true end
  -- Windows readers can briefly hold a handle that prevents replace/delete.
  -- Retrying publication must never retry the already-consumed host command.
  check(R.time_precise() - pending_since < 5, 'Réponse exécutée mais publication impossible : ' .. tostring(reason))
  return false
end
local function poll_request()
  if pending_response then publish_response(); return end
  local raw = read_file(BRIDGE_DIR .. '/request.json', 65536)
  if not raw or raw == last_request_bytes then return end
  last_request_bytes = raw
  local parsed, request = pcall(decode, raw); if not parsed or type(request) ~= 'table' then return end
  if not text(request.id, 128) then return end
  local response = { protocol = 1, id = request.id }
  local ok, result = pcall(function()
    check(request.protocol == 1 and text(request.action, 64), 'Protocole du pont invalide.')
    local timestamp = now_ms()
    check(finite(request.expiresAt) and request.expiresAt > timestamp and request.expiresAt <= timestamp + 120000, 'Requête expirée ou échéance invalide.')
    consume(request.id, request.expiresAt)
    check(request.expiresAt > now_ms(), 'Requête expirée pendant sa préparation.')
    -- Remove only the exact file read. A client timing out may already have
    -- published another ID; never remove that newer request.
    if read_file(BRIDGE_DIR .. '/request.json', 65536) == raw then os.remove(BRIDGE_DIR .. '/request.json') end
    return command(request.action, request.payload)
  end)
  response.ok = ok
  if ok then response.result = result else response.error = tostring(result):sub(1, 2000) end
  local encoded, bytes = pcall(encode, response)
  if not encoded then bytes = encode({ protocol = 1, id = request.id, ok = false, error = 'Résultat non publiable ; vérifier l’état REAPER. ' .. tostring(bytes):sub(1, 1000) }) end
  pending_response, pending_since = bytes, R.time_precise(); publish_response()
end

local ledger_ok, loaded = pcall(function()
  local result = {}
  for _, name in ipairs({ 'consumed.previous.json', 'consumed.json' }) do
    local raw = read_file(BRIDGE_DIR .. '/' .. name)
    if raw then
      local values = decode(raw); check(type(values) == 'table' and values ~= null, 'Journal du pont invalide.')
      for key, value in pairs(values) do check(text(key, 128) and finite(value), 'Journal du pont invalide.'); result[key] = math.max(result[key] or 0, value) end
    end
  end
  return result
end)
check(ledger_ok and type(loaded) == 'table', 'Journal du pont illisible : relancer depuis RigStudio.'); ledger = loaded

if RIGSTUDIO_TEST then
  return { decode = decode, encode = encode, array = array, command = command, snapshot = snapshot,
    poll_midi = poll_midi, poll_request = poll_request, safe_project_path = safe_project_path, same_plugin_ident = same_plugin_ident,
    tone_state_header = tone_state_header }
end

check(type(BRIDGE_DIR) == 'string' and BRIDGE_DIR ~= '', 'Installer le pont depuis RigStudio.')
local owner = R.genGuid()
local lock_key = 'bridge:' .. BRIDGE_DIR
R.SetExtState(SECTION, lock_key, owner, false)
atomic_write(BRIDGE_DIR .. '/owner.json', encode({ protocol = 1, owner = owner }))
local fatal_warning
local last_heartbeat = 0
local heartbeat_failure_since
local function loop()
  if R.GetExtState(SECTION, lock_key) ~= owner then return end
  -- ExtState is process-local. File ownership also retires another REAPER process
  -- at its next defer boundary; the launcher separately prevents concurrent hosts.
  local ownership_ok, ownership = pcall(function()
    local raw = read_file(BRIDGE_DIR .. '/owner.json', 1024); return raw and decode(raw)
  end)
  if not ownership_ok or not ownership or ownership.owner ~= owner then return end
  local ok, reason = pcall(poll_request)
  if not ok then fatal_warning = tostring(reason) end
  local timestamp = R.time_precise()
  if timestamp - last_heartbeat >= 1 then
    local heartbeat_ok, heartbeat_reason = pcall(atomic_write, BRIDGE_DIR .. '/heartbeat.json', encode({ protocol = 1, bridgeVersion = BRIDGE_VERSION, version = R.GetAppVersion() }))
    if heartbeat_ok then last_heartbeat, heartbeat_failure_since = timestamp, nil
    else
      heartbeat_failure_since = heartbeat_failure_since or timestamp
      if timestamp - heartbeat_failure_since >= 5 then fatal_warning = tostring(heartbeat_reason) end
    end
  end
  local midi_ok, midi_reason = pcall(poll_midi)
  if not midi_ok then midi_warning = tostring(midi_reason) end
  if fatal_warning then
    -- A durable-mailbox failure must stop writes; no automatic replay on subsequent ticks.
    R.ShowConsoleMsg('RigStudio : ' .. fatal_warning .. '\n'); return
  end
  R.defer(loop)
end
loop()
