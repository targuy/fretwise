import type { Bootstrap, Locale, Target } from './domain';
import { TARGET_LABELS } from './domain';
import { t, translateMessage } from './i18n';
import { deviceResources } from './resource-workflow';
import './hardware-workspace.css';

export type HardwarePanel = Target | 'reaper';
export type HardwareSection = 'content' | 'connection' | 'transfer';

/** Compact destinations; detailed workspaces remain mounted in App. */
export function HardwareOverview({ data, locale, selected, onSelect }: {
  data: Bootstrap;
  locale: Locale;
  selected: HardwarePanel;
  onSelect: (panel: HardwarePanel, section: HardwareSection) => void;
}) {
  const panels: HardwarePanel[] = [...data.settings.ownedDevices, 'reaper'];
  return <div className="hardware-overview">
    {panels.map(id => {
      const capability = data.capabilities.find(item => item.id === id);
      const inventory = id === 'valeton' ? data.valetonInventory : undefined;
      const files = id === 'reaper' ? undefined : deviceResources(data.resources, id);
      return <article key={id} className={`hardware-card ${selected === id ? 'selected' : ''}`} data-hardware-card={id}>
        <div className="hardware-card-heading"><span className="hardware-symbol" aria-hidden="true"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{id === 'tone3000' ? <><path d="M4 7h5m4 0h7M4 17h10m4 0h2"/><circle cx="11" cy="7" r="2"/><circle cx="16" cy="17" r="2"/></> : id === 'reaper' ? <><rect x="3" y="3" width="18" height="13" rx="2"/><path d="M12 16v5m-5 0h10"/></> : <><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 10h10M8 15h.01M16 15h.01"/></>}</svg></span><div><span className="eyebrow">{t(locale, id === 'reaper' || id === 'tone3000' ? 'Logiciel' : 'Appareil')}</span><h2>{id === 'reaper' ? 'REAPER' : id === 'headrush' ? 'HeadRush Core' : t(locale, TARGET_LABELS[id])}</h2></div></div>
        <p className="hardware-status">{inventory ? t(locale, 'Inventaire Bluetooth mémorisé') : id === 'reaper' ? t(locale, 'Studio PC · connexion locale') : translateMessage(locale, capability?.status ?? 'Non vérifié')}</p>
        <p>{t(locale, id === 'headrush' ? 'Rigs, captures NAM, IR et connexion au Core.' : id === 'valeton' ? 'Presets par slot, NAM, IR et SnapTone.' : id === 'tone3000' ? 'Presets sources, réglages et captures incorporées.' : 'Projets PC, chaîne FX, paramètres et scènes MIDI.')}</p>
        <div className="hardware-counts">
          {inventory ? <><span>{inventory.presets.length} {t(locale, 'presets')}</span><span>{inventory.nams.length} NAM</span><span>{inventory.irs.length} IR</span><span>{inventory.snaptones.length} SnapTone</span></> : id === 'reaper' ? <span>{t(locale, 'Bibliothèque PC dans Mes rigs')}</span> : <><span>{t(locale, '{p0} installations confirmées', { p0: files?.confirmed.length ?? 0 })}</span><span>{t(locale, 'À vérifier ·')} {files?.unconfirmed.length ?? 0}</span></>}
        </div>
        <div className="hardware-card-actions"><button className="primary" data-device-panel={id} aria-pressed={selected === id} onClick={() => onSelect(id, 'content')}>{t(locale, 'Gérer le contenu')}</button><button className="secondary" data-device-connection={id} onClick={() => onSelect(id, 'connection')}>{t(locale, id === 'tone3000' ? 'Configuration' : 'Connexion')}</button></div>
      </article>;
    })}
  </div>;
}
