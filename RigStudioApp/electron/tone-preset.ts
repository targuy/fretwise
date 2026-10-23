/** Bounded, independent codec for the documented TONE3000/JUCE stream layout.
 * Protocol evidence: TONE3000 PresetFile.cpp; JUCE ValueTree, Variant and streams.
 * This codec preserves embedded bytes. It never downloads or resolves model paths.
 */
import { createHash, randomUUID } from 'node:crypto';

export const MAX_TONE_PRESET_BYTES = 128 * 1024 * 1024;
const MAX_HEADER_BYTES = 64 * 1024;
const MAX_STRING_BYTES = 16 * 1024 * 1024;
const MAX_DEPTH = 64;
const MAX_NODES = 100_000;
const MAX_VALUES = 500_000;
const MAX_ITEMS = 100_000;
const PRESET_TAG = 'T3KPreset';
const HEADER_TAG = 'T3KPresetHeader';

export type ToneValue =
  | { type: 'int32' | 'double'; value: number }
  | { type: 'int64'; value: bigint }
  | { type: 'boolean'; value: boolean }
  | { type: 'string'; value: string }
  | { type: 'binary'; data: Buffer }
  | { type: 'array'; values: ToneValue[] }
  | { type: 'void' | 'undefined' }
  | { type: 'opaque'; marker: number; data: Buffer };
export interface ToneProperty { name: string; value: ToneValue }
export interface ToneTree { type: string; properties: ToneProperty[]; children: ToneTree[] }
export interface TonePresetDocument { format: 'T3KB' | 'T3KH'; header?: ToneTree; root: ToneTree; trailing: Buffer }
export interface ToneEmbeddedDigest { path: string; byteLength: number; sha256: string; kind: 'binary' | 'opaque' }
export class TonePresetError extends Error {}

function fail(reason: string): never { throw new TonePresetError(`Preset TONE3000 : ${reason}`); }
function boundedInteger(value: number, maximum: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) fail(`${label} hors limites.`);
  return value;
}
function utf8(raw: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw); }
  catch { return fail('chaîne UTF-8 invalide.'); }
}
function encodedString(value: string, maximum = MAX_STRING_BYTES): Buffer {
  if (typeof value !== 'string' || value.includes('\0')) fail('chaîne contenant un caractère nul.');
  const raw = Buffer.from(value, 'utf8');
  if (utf8(raw) !== value || raw.length > maximum) fail('chaîne trop longue ou Unicode invalide.');
  return Buffer.concat([raw, Buffer.from([0])]);
}
function compressed(value: number): Buffer {
  boundedInteger(value, 0x7fffffff, 'compteur');
  if (!value) return Buffer.from([0]);
  const bytes: number[] = [];
  for (let remaining = value; remaining; remaining = Math.floor(remaining / 256)) bytes.push(remaining % 256);
  return Buffer.from([bytes.length, ...bytes]);
}

class Reader {
  position = 0;
  constructor(readonly data: Buffer, readonly budget: { nodes: number; values: number }) {}
  take(length: number): Buffer {
    boundedInteger(length, this.data.length, 'longueur');
    if (length > this.data.length - this.position) fail('fichier tronqué ou longueur déclarée invalide.');
    const value = this.data.subarray(this.position, this.position + length); this.position += length;
    return value;
  }
  count(maximum: number, label: string): number {
    const size = this.take(1)[0];
    if (size > 4) fail(`${label} négatif ou encodage invalide.`);
    if (!size) return 0;
    const raw = this.take(size);
    if (raw[size - 1] === 0) fail(`${label} non canonique.`);
    let count = 0;
    for (let i = 0; i < raw.length; i++) count += raw[i] * 256 ** i;
    return boundedInteger(count, Math.min(maximum, 0x7fffffff), label);
  }
  string(maximum: number, allowEmpty = true): string {
    const end = this.data.indexOf(0, this.position);
    if (end < 0 || end - this.position > maximum) fail('chaîne non terminée ou trop longue.');
    const result = utf8(this.take(end - this.position)); this.take(1);
    if (!allowEmpty && !result) fail('identifiant vide.');
    return result;
  }
  value(depth: number): ToneValue {
    if (depth > MAX_DEPTH || ++this.budget.values > MAX_VALUES) fail('limite de valeurs ou de profondeur dépassée.');
    const length = this.count(MAX_TONE_PRESET_BYTES, 'longueur de valeur');
    if (!length) return { type: 'void' };
    const payload = new Reader(this.take(length), this.budget);
    const marker = payload.take(1)[0];
    let value: ToneValue;
    switch (marker) {
      case 1: value = { type: 'int32', value: payload.take(4).readInt32LE() }; break;
      case 2: value = { type: 'boolean', value: true }; break;
      case 3: value = { type: 'boolean', value: false }; break;
      case 4: {
        const bytes = payload.take(8), number = bytes.readDoubleLE();
        value = Number.isFinite(number) ? { type: 'double', value: number } : { type: 'opaque', marker, data: bytes };
        break;
      }
      case 5: value = { type: 'string', value: payload.string(MAX_STRING_BYTES) }; break;
      case 6: value = { type: 'int64', value: payload.take(8).readBigInt64LE() }; break;
      case 7: {
        const count = payload.count(MAX_ITEMS, 'taille du tableau');
        if (count > payload.data.length - payload.position) fail('tableau tronqué.');
        const values: ToneValue[] = [];
        for (let i = 0; i < count; i++) values.push(payload.value(depth + 1));
        value = { type: 'array', values }; break;
      }
      case 8: value = { type: 'binary', data: payload.take(length - 1) }; break;
      case 9: value = { type: 'undefined' }; break;
      default: value = { type: 'opaque', marker, data: payload.take(length - 1) };
    }
    if (payload.position !== length) fail('taille de valeur incompatible avec son type.');
    return value;
  }
  tree(depth = 0): ToneTree {
    if (depth > MAX_DEPTH || ++this.budget.nodes > MAX_NODES) fail('limite d’arborescence dépassée.');
    const type = this.string(1024, false);
    const count = this.count(MAX_ITEMS, 'nombre de propriétés');
    if (count > (this.data.length - this.position) / 2) fail('propriétés tronquées.');
    const properties: ToneProperty[] = [], names = new Set<string>();
    for (let i = 0; i < count; i++) {
      const name = this.string(1024, false);
      if (names.has(name)) fail(`propriété répétée : ${name}.`);
      names.add(name); properties.push({ name, value: this.value(depth + 1) });
    }
    const childCount = this.count(MAX_ITEMS, 'nombre de sous-arbres');
    if (childCount > (this.data.length - this.position) / 4) fail('sous-arbres tronqués.');
    const children: ToneTree[] = [];
    for (let i = 0; i < childCount; i++) children.push(this.tree(depth + 1));
    return { type, properties, children };
  }
}

class Writer {
  private chunks: Buffer[] = [];
  private length = 0;
  constructor(private readonly budget: { nodes: number; values: number }, private readonly active = new Set<object>()) {}
  add(data: Buffer): void {
    if (this.length + data.length > MAX_TONE_PRESET_BYTES) fail('fichier reconstruit trop volumineux.');
    this.chunks.push(data); this.length += data.length;
  }
  finish(): Buffer { return Buffer.concat(this.chunks, this.length); }
  value(value: ToneValue, depth: number): void {
    if (depth > MAX_DEPTH || ++this.budget.values > MAX_VALUES) fail('limite de valeurs ou de profondeur dépassée.');
    if (!value || typeof value !== 'object' || this.active.has(value)) fail('valeur cyclique ou invalide.');
    this.active.add(value);
    const payload = new Writer(this.budget, this.active);
    switch (value.type) {
      case 'void': this.add(compressed(0)); this.active.delete(value); return;
      case 'undefined': payload.add(Buffer.from([9])); break;
      case 'boolean':
        if (typeof value.value !== 'boolean') fail('booléen invalide.');
        payload.add(Buffer.from([value.value ? 2 : 3])); break;
      case 'int32': {
        if (!Number.isInteger(value.value) || value.value < -0x80000000 || value.value > 0x7fffffff) fail('entier 32 bits invalide.');
        const raw = Buffer.alloc(5); raw[0] = 1; raw.writeInt32LE(value.value, 1); payload.add(raw); break;
      }
      case 'int64': {
        if (typeof value.value !== 'bigint' || value.value < -(1n << 63n) || value.value >= 1n << 63n) fail('entier 64 bits invalide.');
        const raw = Buffer.alloc(9); raw[0] = 6; raw.writeBigInt64LE(value.value, 1); payload.add(raw); break;
      }
      case 'double': {
        if (typeof value.value !== 'number' || !Number.isFinite(value.value)) fail('nombre non fini.');
        const raw = Buffer.alloc(9); raw[0] = 4; raw.writeDoubleLE(value.value, 1); payload.add(raw); break;
      }
      case 'string': payload.add(Buffer.from([5])); payload.add(encodedString(value.value)); break;
      case 'binary':
        if (!Buffer.isBuffer(value.data)) fail('données binaires invalides.');
        payload.add(Buffer.from([8])); payload.add(value.data); break;
      case 'opaque':
        if (!Number.isInteger(value.marker) || value.marker < 0 || value.marker > 255 || !Buffer.isBuffer(value.data)) fail('valeur opaque invalide.');
        if (value.marker >= 1 && value.marker <= 9 && !(value.marker === 4 && value.data.length === 8 && !Number.isFinite(value.data.readDoubleLE()))) fail('type connu invalide dans une valeur opaque.');
        payload.add(Buffer.from([value.marker])); payload.add(value.data); break;
      case 'array':
        boundedInteger(value.values.length, MAX_ITEMS, 'taille du tableau');
        payload.add(Buffer.from([7])); payload.add(compressed(value.values.length));
        for (const child of value.values) payload.value(child, depth + 1);
        break;
      default: fail('type de valeur inconnu.');
    }
    // Keep nested arrays as references to chunks: concatenating at every depth can
    // otherwise multiply a large embedded model's peak memory usage by MAX_DEPTH.
    this.add(compressed(payload.length));
    for (const chunk of payload.chunks) this.add(chunk);
    this.active.delete(value);
  }
  tree(tree: ToneTree, depth = 0): void {
    if (depth > MAX_DEPTH || ++this.budget.nodes > MAX_NODES) fail('limite d’arborescence dépassée.');
    if (!tree || this.active.has(tree)) fail('arborescence cyclique.');
    this.active.add(tree);
    if (!tree.type) fail('type d’arbre vide.');
    this.add(encodedString(tree.type, 1024));
    boundedInteger(tree.properties.length, MAX_ITEMS, 'nombre de propriétés');
    this.add(compressed(tree.properties.length));
    const names = new Set<string>();
    for (const property of tree.properties) {
      if (!property.name || names.has(property.name)) fail('propriété vide ou répétée.');
      names.add(property.name); this.add(encodedString(property.name, 1024)); this.value(property.value, depth + 1);
    }
    boundedInteger(tree.children.length, MAX_ITEMS, 'nombre de sous-arbres');
    this.add(compressed(tree.children.length));
    for (const child of tree.children) this.tree(child, depth + 1);
    this.active.delete(tree);
  }
}

/** Primitive properties only; binary/unknown fields require explicit inspection. */
export function getToneProperty(tree: ToneTree, name: string): string | number | boolean | bigint | undefined {
  const found = tree.properties.find(property => property.name === name)?.value;
  return found && 'value' in found ? found.value : undefined;
}

/** Keep the existing wire type; never reinterpret an opaque or embedded property. */
export function setToneProperty(tree: ToneTree, name: string, value: string | number | boolean | bigint): void {
  if (!name) fail('nom de propriété vide.');
  const found = tree.properties.find(property => property.name === name);
  let next: ToneValue;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail(`valeur non finie pour ${name}.`);
    const type = found?.value.type ?? (Number.isInteger(value) ? 'int32' : 'double');
    if (type !== 'int32' && type !== 'double') fail(`type incompatible pour ${name}.`);
    if (type === 'int32' && (!Number.isInteger(value) || value < -0x80000000 || value > 0x7fffffff)) fail(`entier invalide pour ${name}.`);
    next = { type, value };
  } else if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'bigint') {
    const type = typeof value === 'bigint' ? 'int64' : typeof value;
    if (found && found.value.type !== type) fail(`type incompatible pour ${name}.`);
    if (typeof value === 'string') { encodedString(value); next = { type: 'string', value }; }
    else if (typeof value === 'boolean') next = { type: 'boolean', value };
    else {
      if (value < -(1n << 63n) || value >= 1n << 63n) fail(`entier 64 bits invalide pour ${name}.`);
      next = { type: 'int64', value };
    }
  } else return fail(`type incompatible pour ${name}.`);
  if (found) found.value = next;
  else tree.properties.push({ name, value: next });
}

function verifyFraming(document: TonePresetDocument): void {
  if (document.root.type !== PRESET_TAG) fail('racine T3KPreset absente.');
  if (document.format === 'T3KH') {
    if (document.header?.type !== HEADER_TAG) fail('en-tête T3KPresetHeader absent.');
    for (const name of ['id', 'name']) {
      const left = getToneProperty(document.header, name), right = getToneProperty(document.root, name);
      if (typeof left !== 'string' || typeof right !== 'string' || left !== right) fail(`en-tête et corps incohérents pour ${name}.`);
    }
  } else if (document.format !== 'T3KB' || document.header !== undefined) fail('version du conteneur invalide.');
}

export function parseTonePreset(bytes: Uint8Array): TonePresetDocument {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 16 || bytes.byteLength > MAX_TONE_PRESET_BYTES) fail('taille de fichier hors limites.');
  const reader = new Reader(Buffer.from(bytes), { nodes: 0, values: 0 });
  const format = reader.take(4).toString('ascii');
  if (format !== 'T3KH' && format !== 'T3KB') fail('signature T3KH/T3KB absente.');
  let header: ToneTree | undefined;
  if (format === 'T3KH') {
    const size = reader.take(4).readInt32LE();
    if (size <= 0 || size > MAX_HEADER_BYTES) fail('taille d’en-tête invalide.');
    const headerReader = new Reader(reader.take(size), reader.budget);
    header = headerReader.tree();
    if (headerReader.position !== size) fail('données inattendues dans l’en-tête.');
  }
  const root = reader.tree();
  const document: TonePresetDocument = { format, header, root, trailing: reader.take(reader.data.length - reader.position) };
  verifyFraming(document);
  return document;
}

export function encodeTonePreset(document: TonePresetDocument): Buffer {
  verifyFraming(document);
  const budget = { nodes: 0, values: 0 }, output = new Writer(budget);
  output.add(Buffer.from(document.format, 'ascii'));
  if (document.header) {
    const header = new Writer(budget); header.tree(document.header);
    const bytes = header.finish();
    if (!bytes.length || bytes.length > MAX_HEADER_BYTES) fail('en-tête trop volumineux.');
    const length = Buffer.alloc(4); length.writeInt32LE(bytes.length); output.add(length); output.add(bytes);
  }
  output.tree(document.root);
  if (!Buffer.isBuffer(document.trailing)) fail('fin de fichier opaque invalide.');
  output.add(document.trailing);
  return output.finish();
}

export function cloneTonePreset(document: TonePresetDocument): TonePresetDocument {
  return parseTonePreset(encodeTonePreset(document));
}

/** New candidate identity; file saving and collision avoidance belong to the main process. */
export function createTonePresetCandidate(source: Uint8Array, options: { name: string; id?: string }): Buffer {
  if (typeof options.name !== 'string' || !options.name.trim() || options.name !== options.name.trim() || Buffer.byteLength(options.name) > 256 || /[\x00-\x1f\x7f]/.test(options.name)) fail('nom de preset invalide.');
  const document = parseTonePreset(source), id = options.id ?? randomUUID().replaceAll('-', '');
  if (!/^[a-f\d]{32}$/i.test(id) || id === getToneProperty(document.root, 'id')) fail('nouvel identifiant de preset requis (32 caractères hexadécimaux).');
  for (const tree of [document.root, ...(document.header ? [document.header] : [])]) {
    setToneProperty(tree, 'name', options.name); setToneProperty(tree, 'id', id);
  }
  return encodeTonePreset(document);
}

/** Evidence-only hashes, with no decompression or interpretation of embedded models. */
export function toneEmbeddedDigests(document: TonePresetDocument): ToneEmbeddedDigest[] {
  const result: ToneEmbeddedDigest[] = [];
  const active = new Set<object>(); let nodes = 0, values = 0, totalBytes = 0;
  function value(item: ToneValue, path: string, depth: number): void {
    if (depth > MAX_DEPTH || ++values > MAX_VALUES || active.has(item)) fail('valeurs cycliques ou trop nombreuses.');
    active.add(item);
    if (item.type === 'binary' || item.type === 'opaque') {
      if (!Buffer.isBuffer(item.data) || (totalBytes += item.data.length) > MAX_TONE_PRESET_BYTES) fail('données embarquées trop volumineuses.');
    }
    if (item.type === 'binary' || item.type === 'opaque') result.push({ path, byteLength: item.data.length,
      sha256: createHash('sha256').update(item.data).digest('hex'), kind: item.type });
    else if (item.type === 'array') item.values.forEach((child, index) => value(child, `${path}[${index}]`, depth + 1));
    active.delete(item);
  }
  function tree(node: ToneTree, path: string, depth = 0): void {
    if (depth > MAX_DEPTH || ++nodes > MAX_NODES || active.has(node)) fail('arborescence cyclique ou trop grande.');
    active.add(node);
    node.properties.forEach(property => value(property.value, `${path}.${property.name}`, depth + 1));
    node.children.forEach((child, index) => tree(child, `${path}/${child.type}[${index}]`, depth + 1));
    active.delete(node);
  }
  if (document.header) tree(document.header, 'header');
  tree(document.root, 'root');
  return result;
}
