/** Safe renderer-facing connection and access facts; never contains credentials. */
export interface Tone3000AuthStatus {
  clientId: string;
  configured: boolean;
  encryptionAvailable: boolean;
  expiresAt?: number;
  pending?: Tone3000DeviceGrant;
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
