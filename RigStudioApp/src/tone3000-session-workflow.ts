import type { Tone3000AuthStatus } from './tone3000-domain';

/** A stored credential never qualifies as an API-verified connection or requires a new login. */
export function tone3000SessionPresentation(status?: Tone3000AuthStatus): {
  label: string; connected: boolean; canConnect: boolean; canVerify: boolean;
} {
  const state = status?.state ?? 'checking';
  const labels: Record<Tone3000AuthStatus['state'], string> = {
    disconnected: 'Compte TONE3000 non connecté',
    checking: 'Vérification de la connexion TONE3000…',
    connected: 'Compte TONE3000 connecté',
    offline: 'TONE3000 indisponible — session conservée',
    'reauth-required': 'Nouvelle autorisation TONE3000 nécessaire',
    'storage-error': 'Connexion TONE3000 locale illisible',
  };
  return {
    label: labels[state], connected: state === 'connected',
    canConnect: state === 'disconnected' || state === 'reauth-required',
    canVerify: !!status && ['connected', 'offline', 'checking'].includes(state),
  };
}
