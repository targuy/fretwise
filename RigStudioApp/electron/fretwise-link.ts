/** Authenticated outbound link from native RigStudio to a user-selected FretWise origin. */
import { randomUUID } from 'node:crypto';
import { lookup as resolveHost } from 'node:dns/promises';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { BlockList, isIP } from 'node:net';
import { request, type RequestOptions } from 'node:https';
import type { FretWiseLinkStatus, Rig } from '../src/domain.js';
import { readPrivateJson } from './settings.js';

interface LinkDocument {
  schema: 1;
  origin: string;
  deviceId: string;
  encryptedToken: string;
}

interface ExchangeResponse {
  accessToken: string;
  deviceId: string;
}

export interface PushRigInput {
  rigId: string;
  localRevision: number;
  filename: string;
  expectedRevision: number;
  operationId: string;
}

export interface FretWiseAssociationReceipt {
  filename: string;
  rigId: string;
  name: string;
  target: string;
  blockCount: number;
  revision: number;
  updatedAt: string;
}

export interface LinkSecureStorage {
  available(): boolean;
  encrypt(value: string): Uint8Array;
  decrypt(value: Uint8Array): string;
}

const MAX_CODE_LENGTH = 256;
const MAX_TOKEN_LENGTH = 4096;
const MAX_RESPONSE_BYTES = 32 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;
const blockedAddresses = new BlockList();
function blockSubnets(subnets: readonly string[], family: 'ipv4' | 'ipv6'): void {
  for (const subnet of subnets) {
    const [address, prefix] = subnet.split('/');
    blockedAddresses.addSubnet(address, Number(prefix), family);
  }
}
blockSubnets([
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
], 'ipv4');
blockSubnets([
  '::/128', '::1/128', '::ffff:0:0/96', '64:ff9b::/96', '64:ff9b:1::/48',
  '100::/64', '2001::/23',
  '2001:db8::/32', '2002::/16', '3fff::/20', 'fc00::/7', 'fe80::/10', 'ff00::/8',
], 'ipv6');

class FretWiseHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function publicAddress(address: string): boolean {
  const family = isIP(address);
  return family !== 0 && !blockedAddresses.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

function checkedOrigin(value: unknown): string {
  if (typeof value !== 'string' || value.length > 512 || /[\u0000-\u0020\u007f]/.test(value)) {
    throw new Error('Origine FretWise invalide.');
  }
  let parsed: URL;
  try { parsed = new URL(value); }
  catch { throw new Error('Origine FretWise invalide.'); }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (parsed.protocol !== 'https:' || !host || parsed.username || parsed.password
    || (parsed.pathname !== '/' && parsed.pathname !== '') || parsed.search || parsed.hash
    || isIP(host) || host.includes(':') || !host.includes('.')
    || /\.(?:localhost|local|internal|lan|home|test|invalid|example)$/.test(host)) {
    throw new Error('Utilisez l’origine HTTPS publique de FretWise, sans chemin ni identifiants.');
  }
  parsed.hostname = host;
  return parsed.origin;
}

function validateLinkDocument(value: Record<string, unknown>): LinkDocument | null {
  if (!Object.keys(value).length) return null;
  if (value.schema !== 1 || Object.keys(value).some(key => !['schema', 'origin', 'deviceId', 'encryptedToken'].includes(key))
    || typeof value.deviceId !== 'string' || !/^[\w.-]{1,160}$/.test(value.deviceId)
    || typeof value.encryptedToken !== 'string' || !value.encryptedToken || value.encryptedToken.length > 16384
    || Buffer.from(value.encryptedToken, 'base64').toString('base64') !== value.encryptedToken) {
    throw new Error('Configuration de liaison FretWise invalide.');
  }
  const origin = checkedOrigin(value.origin);
  return { schema: 1, origin, deviceId: value.deviceId, encryptedToken: value.encryptedToken };
}

function privateWrite(path: string, value: LinkDocument): void {
  readPrivateJson(path);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporary, 'wx', 0o600);
    writeFileSync(descriptor, JSON.stringify(value));
    fsyncSync(descriptor);
    closeSync(descriptor); descriptor = undefined;
    renameSync(temporary, path);
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

async function publicAddresses(host: string): Promise<Array<{ address: string; family: number }>> {
  const addresses = await resolveHost(host, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(answer => !publicAddress(answer.address))) {
    throw new Error('Le serveur FretWise doit résoudre uniquement vers des adresses publiques.');
  }
  return addresses;
}

async function httpsJson<T>(origin: string, path: string, body: unknown, token?: string,
  method: 'POST' | 'DELETE' = 'POST'): Promise<T> {
  const base = new URL(origin);
  const addresses = await publicAddresses(base.hostname);
  const encoded = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body), 'utf8');
  if (encoded.byteLength > 1_500_000) throw new Error('Le rig est trop volumineux pour FretWise.');
  const lookup = ((hostname: string, options: { all?: boolean }, callback: (...args: never[]) => void) => {
    if (hostname.toLowerCase() !== base.hostname.toLowerCase()) {
      callback(new Error('Hôte HTTPS inattendu.') as never);
      return;
    }
    const rows = addresses.map(row => ({ address: row.address, family: row.family }));
    if (options?.all) callback(null as never, rows as never);
    else callback(null as never, rows[0].address as never, rows[0].family as never);
  }) as NonNullable<RequestOptions['lookup']>;

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error, value?: T) => {
      if (settled) return;
      settled = true;
      if (error) reject(error); else resolve(value as T);
    };
    const requestOptions: RequestOptions = {
      protocol: 'https:', hostname: base.hostname, port: base.port || 443, path,
      method, agent: false, lookup, servername: base.hostname,
      headers: {
        'content-type': 'application/json', 'content-length': encoded.byteLength,
        accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      timeout: REQUEST_TIMEOUT_MS,
      rejectUnauthorized: true,
    };
    const req = request(requestOptions, response => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', chunk => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.byteLength;
        if (size > MAX_RESPONSE_BYTES) {
          response.destroy();
          finish(new Error('Réponse FretWise trop volumineuse.'));
          return;
        }
        chunks.push(bytes);
      });
      response.on('end', () => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) return finish(new Error('FretWise a redirigé la requête ; liaison refusée.'));
        if (status === 409) return finish(new Error('Association FretWise modifiée ailleurs. Rechargez le morceau avant de renvoyer le rig.'));
        if (status === 401 || status === 403) {
          return finish(new FretWiseHttpError(status, 'Liaison FretWise invalide ou expirée. Reconnectez RigStudio.'));
        }
        if (status < 200 || status >= 300) {
          return finish(new FretWiseHttpError(status, `FretWise a refusé la requête (${status}).`));
        }
        try {
          const text = Buffer.concat(chunks).toString('utf8');
          finish(undefined, (text ? JSON.parse(text) : undefined) as T);
        } catch { finish(new Error('Réponse FretWise invalide.')); }
      });
      response.on('error', () => finish(new Error('Réponse FretWise interrompue.')));
    });
    req.on('error', () => finish(new Error('Connexion HTTPS à FretWise impossible.')));
    req.on('timeout', () => req.destroy(new Error('Délai de connexion FretWise dépassé.')));
    req.end(encoded);
  });
}

function copyForFretWise(rig: Rig): Rig {
  const { native: _native, toneNative: _toneNative, generationTrace: _generationTrace, ...copy } = structuredClone(rig);
  copy.blocks = copy.blocks.map(block => {
    if (!block.namCalibration) return block;
    const { sourcePath: _sourcePath, ...namCalibration } = block.namCalibration;
    return { ...block, namCalibration };
  });
  return copy;
}

/** Stores a paired token encrypted by the operating system; no token leaves the main process. */
export class FretWiseLinkStore {
  constructor(private readonly path: string, private readonly secure: LinkSecureStorage) {}

  private read(): LinkDocument | null {
    return validateLinkDocument(readPrivateJson(this.path));
  }

  private token(document: LinkDocument): string {
    if (!this.secure.available()) throw new Error('Chiffrement système indisponible. Reconnectez FretWise sur cet ordinateur.');
    try {
      const value = this.secure.decrypt(Buffer.from(document.encryptedToken, 'base64'));
      if (!value || value.length > MAX_TOKEN_LENGTH) throw new Error('invalid');
      return value;
    } catch { throw new Error('Jeton FretWise illisible. Reconnectez RigStudio.'); }
  }

  status(): FretWiseLinkStatus {
    const document = this.read();
    return {
      connected: Boolean(document), origin: document?.origin ?? '', deviceId: document?.deviceId ?? '',
      secureStorageAvailable: this.secure.available(),
    };
  }

  async connect(originValue: unknown, codeValue: unknown): Promise<FretWiseLinkStatus> {
    const origin = checkedOrigin(originValue);
    if (this.read()) throw new Error('Déconnectez d’abord l’instance FretWise actuelle.');
    if (!this.secure.available()) throw new Error('Chiffrement système indisponible. Liaison FretWise non enregistrée.');
    if (typeof codeValue !== 'string' || !codeValue.trim() || codeValue.length > MAX_CODE_LENGTH
      || /[\u0000-\u001f\u007f]/.test(codeValue)) throw new Error('Code de liaison FretWise invalide.');
    const exchanged = await httpsJson<ExchangeResponse>(origin, '/api/rigstudio/native/exchange', { code: codeValue.trim() });
    if (!exchanged || typeof exchanged.accessToken !== 'string' || !exchanged.accessToken
      || exchanged.accessToken.length > MAX_TOKEN_LENGTH || typeof exchanged.deviceId !== 'string'
      || !/^[\w.-]{1,160}$/.test(exchanged.deviceId)) throw new Error('Réponse de liaison FretWise invalide.');
    let encrypted: Uint8Array;
    try { encrypted = this.secure.encrypt(exchanged.accessToken); }
    catch { throw new Error('Chiffrement du jeton FretWise impossible.'); }
    if (!encrypted.byteLength || encrypted.byteLength > 12288) throw new Error('Chiffrement du jeton FretWise impossible.');
    privateWrite(this.path, { schema: 1, origin, deviceId: exchanged.deviceId,
      encryptedToken: Buffer.from(encrypted).toString('base64') });
    return this.status();
  }

  async disconnect(): Promise<FretWiseLinkStatus> {
    const document = this.read();
    if (!document) return this.status();
    try {
      await httpsJson<unknown>(document.origin, '/api/rigstudio/native/device', undefined, this.token(document), 'DELETE');
    } catch (error) {
      // A device revoked from FretWise is already disconnected remotely.
      if (!(error instanceof FretWiseHttpError) || ![401, 403].includes(error.status)) throw error;
    }
    if (existsSync(this.path)) unlinkSync(this.path);
    return this.status();
  }

  async push(input: PushRigInput, rig: Rig): Promise<FretWiseAssociationReceipt> {
    const document = this.read();
    if (!document) throw new Error('Connectez d’abord RigStudio à FretWise dans les paramètres.');
    if (input.rigId !== rig.id || !Number.isSafeInteger(input.localRevision) || input.localRevision !== rig.revision
      || typeof input.filename !== 'string' || !input.filename || input.filename.length > 255
      || /[\\/\u0000-\u001f\u007f]/.test(input.filename) || input.filename === '.' || input.filename === '..'
      || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.operationId)) {
      throw new Error('Association FretWise invalide.');
    }
    const token = this.token(document);
    const receipt = await httpsJson<FretWiseAssociationReceipt>(document.origin, '/api/rigstudio/native/association', {
      filename: input.filename, rig: copyForFretWise(rig), expectedRevision: input.expectedRevision,
      operationId: input.operationId,
    }, token);
    if (!receipt || receipt.filename !== input.filename || receipt.rigId !== rig.id
      || typeof receipt.name !== 'string' || typeof receipt.target !== 'string'
      || !Number.isSafeInteger(receipt.blockCount) || receipt.blockCount < 0
      || !Number.isSafeInteger(receipt.revision) || receipt.revision < 0
      || typeof receipt.updatedAt !== 'string' || !Number.isFinite(Date.parse(receipt.updatedAt))) {
      throw new Error('FretWise a enregistré un reçu d’association invalide. Actualisez le morceau.');
    }
    return receipt;
  }
}
