/** Opt-in native preset load proof: installed factory source, isolated silent host and app-owned copies. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { ReaperService } from '../electron/reaper.js';
import { createToneRigInReaper } from '../electron/tone-reaper.js';
import { ToneSourceVault } from '../electron/tone-source-vault.js';
import { decodeTonePresetRig, tonePresetEquipment } from '../electron/tone-native.js';
import { parseTonePreset, type ToneTree } from '../electron/tone-preset.js';
import { toneControls, toneSettingToWire } from '../electron/tone-equipment.js';
import { validateRig } from '../electron/store.js';

const directory = resolve('artifacts/reaper-release-live');
await mkdir(directory, { recursive: true });
const evidence: Record<string, unknown> = { audioListeningQualified: false, physicalMidiQualified: false };
try {
  const factory = 'C:/ProgramData/TONE3000/Presets/Factory';
  const path = join(factory, (await readdir(factory)).find(name => name.endsWith('.t3kpreset'))!);
  const bytes = await readFile(path), hash = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
  const vault = new ToneSourceVault(join(directory, 'tone-sources'));
  const source = await vault.retain(bytes, basename(path));
  const rig = validateRig({ ...decodeTonePresetRig(bytes), toneNative: source }, tonePresetEquipment(), []);
  rig.name = 'TONE3000 preset integration QA';
  rig.blocks[0].settings.inputLevel = -6;
  const expected = Number(toneSettingToWire(toneControls('tone3000:master').find(control => control.key === 'inputLevel')!, -6));
  const host = new ReaperService(directory, { templatePath: resolve('resources/reaper/bridge.lua') });
  let status = await host.launch();
  for (let attempt = 0; !status.connected && attempt < 60; attempt++) {
    await new Promise(done => setTimeout(done, 1000)); status = await host.status();
  }
  assert.ok(status.connected, status.detail);
  const loaded = await createToneRigInReaper(host, vault, rig, join(process.env.APPDATA!, 'TONE3000', 'Presets'));
  assert.equal(loaded.monitoring, false);
  const tone = loaded.effects.find(effect => /TONE3000/.test(effect.name))!;
  assert.ok(Math.abs(tone.parameters.find(parameter => parameter.name === 'inputLevel')!.value - expected) < 0.0001);
  const saved = await host.save();
  assert.equal(saved.snapshot?.dirty, false);
  const project = await readFile(saved.snapshot!.projectPath, 'utf8'), lines = project.split(/\r?\n/);
  const start = lines.findIndex(line => /<VST /.test(line) && /TONE3000/.test(line));
  assert.ok(start >= 0);
  const end = lines.findIndex((line, index) => index > start && line.trim() === '>');
  const encoded = lines.slice(start + 1, end).map(line => line.trim()).filter(line => /^[A-Za-z0-9+/=]{16,}$/.test(line)).join('');
  const persisted = Buffer.from(encoded, 'base64');
  assert.ok(persisted.includes(Buffer.from('TONE3000State')));
  const models: Buffer[] = [];
  function visit(tree: ToneTree): void {
    for (const property of tree.properties) if (property.value.type === 'binary' && property.value.data.length > 1024) models.push(property.value.data);
    for (const child of tree.children) visit(child);
  }
  visit(parseTonePreset(bytes).root);
  assert.ok(models.length > 0, 'Installed source must contain actual embedded models');
  for (const model of models) assert.ok(persisted.includes(model), 'Native RPP must contain the original embedded model bytes');
  await host.command({ action: 'setParam', payload: { guid: tone.guid, ident: tone.parameters.find(parameter => parameter.name === 'inputLevel')!.ident, value: 0.5 } });
  const reopened = await host.open(loaded.projectId);
  assert.ok(Math.abs(reopened.snapshot!.effects.find(effect => effect.guid === tone.guid)!.parameters.find(parameter => parameter.name === 'inputLevel')!.value - expected) < 0.0001);
  assert.equal(hash(await readFile(path)), hash(bytes));
  Object.assign(evidence, { ok: true, hostVersion: loaded.version, sourcePath: path, sourceSha256: hash(bytes),
    inputLevelDb: -6, loadedProject: loaded, savedProject: saved.snapshot!.projectPath, reopened: true,
    embeddedModelsPersisted: models.map(model => ({ bytes: model.length, sha256: hash(model) })) });
} catch (error) { evidence.ok = false; evidence.error = error instanceof Error ? error.stack : String(error); process.exitCode = 1; }
await writeFile(join(directory, 'tone-preset-qualification.json'), JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({ ok: evidence.ok, error: evidence.error, directory, embeddedModelsPersisted: evidence.embeddedModelsPersisted }));
