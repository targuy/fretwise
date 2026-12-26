/** Safe renderer-facing connection and access facts; never contains credentials. */
export interface Tone3000AuthStatus {
  state: 'disconnected' | 'checking' | 'connected' | 'offline' | 'reauth-required' | 'storage-error';
  clientId: string;
  configured: boolean;
  encryptionAvailable: boolean;
  expiresAt?: number;
  pending?: Tone3000DeviceGrant;
  verifiedAt?: number;
  account?: { username?: string; displayName?: string };
  canRefresh?: boolean;
  error?: string;
}
export interface Tone3000DeviceGrant {
  userCode: string;
  verificationUri: string;
  expiresAt: number;
  interval: number;
}
export interface Tone3000AccessReport {
  resource: { name: string; kind: string };
  mode: 'api' | 'public-html';
  authenticated: boolean;
  models: { id: string | number; name: string }[];
  download: 'authenticated-api' | 'public-html' | 'authentication-required';
  apiStatus?: number;
  limitation?: string;
}
export interface Tone3000SearchInput {
  query: string; format: 'nam' | 'ir'; page?: number;
  gear?: 'amp' | 'amp-cab' | 'cab';
  sort?: 'best-match' | 'trending' | 'newest' | 'oldest' | 'downloads-all-time';
}
export interface Tone3000SearchReport {
  query: string; format: 'nam' | 'ir'; source: 'api'; total: number; page: number; totalPages: number;
  results: { id: string; url: string; name: string; creator?: string; gearType?: string; modelsCount?: number; image?: string; description?: string }[];
}
