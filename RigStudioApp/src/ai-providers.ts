/** Public description of every AI service RigStudio can talk to. No key, no network access. */
import type { AIProviderId, AppSettings } from './domain';

export type AIProviderGroup = 'cloud' | 'local' | 'other';
export interface AIProviderInfo {
  id: AIProviderId;
  /** Brand name, never translated. */
  name: string;
  mark: string;
  group: AIProviderGroup;
  /** One plain sentence for somebody who has never used this service. */
  detail: string;
  needsKey: boolean;
  /** The service can consult the web itself during a design. */
  webSearch: boolean;
  /** Where the user creates a key, or downloads the application. */
  helpUrl?: string;
  /** Present when the address belongs to the user (their own computer or server). */
  defaultUrl?: string;
}

export const AI_PROVIDERS: readonly AIProviderInfo[] = [
  { id: 'anthropic', name: 'Claude (Anthropic)', mark: 'C', group: 'cloud', needsKey: true, webSearch: true, helpUrl: 'https://platform.claude.com/settings/keys', detail: 'Les modèles Claude, facturés à l’usage sur votre compte Anthropic.' },
  { id: 'openai', name: 'OpenAI', mark: 'O', group: 'cloud', needsKey: true, webSearch: true, helpUrl: 'https://platform.openai.com/api-keys', detail: 'Les modèles GPT, facturés à l’usage sur votre compte OpenAI.' },
  { id: 'gemini', name: 'Google Gemini', mark: 'G', group: 'cloud', needsKey: true, webSearch: true, helpUrl: 'https://aistudio.google.com/apikey', detail: 'Les modèles Gemini, avec une clé créée dans Google AI Studio.' },
  { id: 'xai', name: 'Grok (xAI)', mark: 'X', group: 'cloud', needsKey: true, webSearch: true, helpUrl: 'https://console.x.ai', detail: 'Les modèles Grok, facturés à l’usage sur votre compte xAI.' },
  { id: 'mistral', name: 'Mistral', mark: 'M', group: 'cloud', needsKey: true, webSearch: false, helpUrl: 'https://console.mistral.ai/api-keys', detail: 'Les modèles de l’éditeur français Mistral AI.' },
  { id: 'deepseek', name: 'DeepSeek', mark: 'D', group: 'cloud', needsKey: true, webSearch: false, helpUrl: 'https://platform.deepseek.com/api_keys', detail: 'Les modèles DeepSeek, facturés à l’usage sur votre compte.' },
  { id: 'groq', name: 'Groq', mark: 'Q', group: 'cloud', needsKey: true, webSearch: false, helpUrl: 'https://console.groq.com/keys', detail: 'Des modèles ouverts hébergés par Groq. À ne pas confondre avec Grok.' },
  { id: 'openrouter', name: 'OpenRouter', mark: 'R', group: 'cloud', needsKey: true, webSearch: true, helpUrl: 'https://openrouter.ai/keys', detail: 'Un seul compte pour essayer les modèles de nombreux éditeurs.' },
  { id: 'ollama', name: 'Ollama', mark: 'OL', group: 'local', needsKey: false, webSearch: false, helpUrl: 'https://ollama.com/download', defaultUrl: 'http://localhost:11434', detail: 'Gratuit : l’IA tourne sur votre ordinateur, sans compte.' },
  { id: 'lmstudio', name: 'LM Studio', mark: 'LM', group: 'local', needsKey: false, webSearch: false, helpUrl: 'https://lmstudio.ai', defaultUrl: 'http://localhost:1234', detail: 'Gratuit : l’IA tourne sur votre ordinateur, avec une application simple.' },
  { id: 'custom', name: 'OpenAI-compatible', mark: '+', group: 'other', needsKey: false, webSearch: false, defaultUrl: 'http://localhost:8080/v1', detail: 'Tout autre service ou serveur compatible avec l’API OpenAI.' },
];
export const AI_PROVIDER_IDS: readonly AIProviderId[] = AI_PROVIDERS.map(provider => provider.id);

export const isAIProvider = (value: unknown): value is AIProviderId => AI_PROVIDER_IDS.includes(value as AIProviderId);
export function providerInfo(id: AIProviderId): AIProviderInfo {
  return AI_PROVIDERS.find(provider => provider.id === id)!;
}
/** Brand name of a stored provider identifier; archived designs may name an unknown one. */
export const providerName = (id: string): string => isAIProvider(id) ? providerInfo(id).name : id;

/** Model identifiers as the services write them: `qwen/qwen3@q4_k_m`, `gemma4:latest`. */
export const MODEL_ID = /^[a-zA-Z0-9~][a-zA-Z0-9._:/@+~-]{0,127}$/;

export function modelOf(ai: AppSettings['ai'], provider: AIProviderId): string {
  if (provider === 'openai') return ai.openaiModel;
  if (provider === 'anthropic') return ai.anthropicModel;
  return ai.models?.[provider] ?? '';
}
export function withModel(ai: AppSettings['ai'], provider: AIProviderId, model: string): AppSettings['ai'] {
  if (provider === 'openai') return { ...ai, openaiModel: model };
  if (provider === 'anthropic') return { ...ai, anthropicModel: model };
  return { ...ai, models: { ...ai.models, [provider]: model } };
}
export function baseUrlOf(ai: AppSettings['ai'], provider: AIProviderId): string {
  return ai.baseUrls?.[provider] || providerInfo(provider).defaultUrl || '';
}

/** Addresses reachable only from the user's own network: plain HTTP is acceptable there. */
function isPrivateHost(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (name === 'localhost' || name === '::1' || name.endsWith('.localhost') || name.endsWith('.local') || name.endsWith('.lan')) return true;
  if (/^[a-z0-9-]+$/.test(name) && !/^\d+$/.test(name)) return true;
  const parts = name.split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 127 || parts[0] === 10 || parts[0] === 192 && parts[1] === 168 || parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31;
}
/**
 * Accepts what people type (`localhost:11434`, a trailing slash, a copied `/v1`)
 * and returns one canonical address. A key or a prompt never travels in clear text
 * outside the local network.
 */
export function normalizeBaseUrl(provider: AIProviderId, value: string): string {
  const typed = value.trim();
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `http://${typed}`); }
  catch { throw new Error('Adresse du serveur IA invalide. Exemple : http://localhost:11434'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.href.length > 300) {
    throw new Error('Adresse du serveur IA invalide. Exemple : http://localhost:11434');
  }
  if (url.protocol === 'http:' && !isPrivateHost(url.hostname)) throw new Error('Un serveur IA hors de votre réseau local exige une adresse https.');
  let path = url.pathname.replace(/\/+$/, '');
  if (provider === 'ollama' || provider === 'lmstudio') path = path.replace(/\/(?:api(?:\/v\d+)?|v1)$/, '');
  if (provider === 'custom') path = path.replace(/\/(?:chat\/completions|models)$/, '');
  return `${url.origin}${path}`;
}

/** Why the automatic mode cannot start yet; undefined when it can. */
export type AIBlocker = 'none-selected' | 'key-missing' | 'model-missing';
export function aiBlocker(ai: AppSettings['ai'], hasKey: (provider: AIProviderId) => boolean): AIBlocker | undefined {
  if (ai.provider === 'manual') return 'none-selected';
  if (providerInfo(ai.provider).needsKey && !hasKey(ai.provider)) return 'key-missing';
  return modelOf(ai, ai.provider).trim() ? undefined : 'model-missing';
}
