import { useEffect, useRef, useState } from 'react';
import type { Locale } from './domain';
import type { Tone3000AuthStatus } from './tone3000-domain';
import { client } from './client';
import { tone3000SessionPresentation } from './tone3000-session-workflow';
import { t, translateMessage } from './i18n';

/** The catalogue reports the same verified account as Settings; it never starts a login. */
export function Tone3000ConnectionStatus({ locale, refreshKey }: { locale: Locale; refreshKey: string }) {
  const [status, setStatus] = useState<Tone3000AuthStatus>();
  const [working, setWorking] = useState(false);
  const current = useRef(0);
  const running = useRef(false);
  const presentation = tone3000SessionPresentation(status);
  useEffect(() => {
    let active = true;
    let reading = false;
    async function refresh() {
      if (reading || !active) return;
      const request = ++current.current;
      reading = true;
      try {
        const value = await client.tone3000Status();
        if (active && request === current.current) setStatus(value);
      } catch {
        if (active && request === current.current) setStatus(previous => ({
          clientId: '', configured: false, encryptionAvailable: false, ...previous,
          state: 'offline', error: 'Connexion TONE3000 indisponible. Session conservée ; réessayez.',
        }));
      } finally { reading = false; }
    }
    const focus = () => { void refresh(); };
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState !== 'hidden') void refresh(); }, 60_000);
    window.addEventListener('focus', focus);
    window.addEventListener('online', focus);
    return () => { active = false; current.current++; window.clearInterval(timer); window.removeEventListener('focus', focus); window.removeEventListener('online', focus); };
  }, [refreshKey]);
  return <div className="tone3000-account-status" data-tone3000-catalogue-state={status?.state ?? 'checking'}>
    <div><strong className={presentation.connected ? 'credential-ready' : 'needs-review'}>{t(locale, presentation.label)}</strong>
      {(status?.account?.displayName || status?.account?.username) && <span>{t(locale, 'Compte : {p0}', {
        p0: status.account.displayName || status.account.username!,
      })}</span>}
      {status?.error && <span>{translateMessage(locale, status.error)}</span>}
    </div>
    {presentation.canVerify && <button className="text-button" data-tone3000-catalogue-verify disabled={working}
      onClick={async () => {
        if (running.current) return;
        const request = ++current.current; running.current = true; setWorking(true);
        try { const value = await client.tone3000Verify(); if (request === current.current) setStatus(value); }
        catch {
          if (request === current.current) setStatus(previous => ({
            clientId: '', configured: false, encryptionAvailable: false, ...previous,
            state: 'offline', error: 'Connexion TONE3000 indisponible. Session conservée ; réessayez.',
          }));
        }
        finally { running.current = false; setWorking(false); }
      }}>{t(locale, 'Actualiser la connexion')}</button>}
  </div>;
}
