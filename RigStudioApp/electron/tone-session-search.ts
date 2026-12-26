/** Verify the saved account and recover a single rejected access token without opening a browser. */
import type { Tone3000Auth } from './tone3000-auth.js';
import { searchTone3000, Tone3000SearchError, type Tone3000SearchInput, type Tone3000SearchReport } from './tone3000-search.js';

type Session = Pick<Tone3000Auth, 'ensureConnected' | 'accessToken' | 'status'>;

async function requireSession(auth: Session, force = false): Promise<void> {
  const status = await auth.ensureConnected({ force });
  if (status.state === 'connected') return;
  if (status.error) throw new Error(status.error);
  if (status.state === 'disconnected' || status.state === 'reauth-required') {
    throw new Tone3000SearchError('authentication-required');
  }
  throw new Error('Vérification TONE3000 indisponible. Votre session enregistrée est conservée.');
}

/** At most one read-only search replay, after an explicit 401 and a successful refresh. */
export async function searchWithToneSession(
  auth: Session,
  input: Tone3000SearchInput,
  search: typeof searchTone3000 = searchTone3000,
): Promise<Tone3000SearchReport> {
  await requireSession(auth);
  try { return await search(input, { accessToken: () => auth.accessToken() }); }
  catch (error) {
    if (!(error instanceof Tone3000SearchError) || error.code !== 'authentication-refused') throw error;
    const renewed = await auth.accessToken({ forceRefresh: true });
    if (!renewed) {
      const current = auth.status();
      throw new Error(current.error ?? 'Session TONE3000 expirée ou refusée. Reconnectez votre compte.');
    }
    await requireSession(auth, true);
    return search(input, { accessToken: () => auth.accessToken() });
  }
}
