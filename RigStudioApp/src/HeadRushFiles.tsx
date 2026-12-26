import { useEffect, useState } from 'react';
import type { Equipment, HeadRushFileListing, Locale, ToneResource } from './domain';
import { t } from './i18n';
import { resourceUsableForBlock } from './resource-policy';

export interface HeadRushFilesProps {
  listing: HeadRushFileListing;
  equipment: Equipment;
  resources: ToneResource[];
  locale: Locale;
  busy: boolean;
  insertIssue?: string;
  onBack: () => void;
  onAdd: (resource: ToneResource) => void;
}

/** Flat read-only file observations; adding a resource requires its existing confirmed binding. */
export function HeadRushFiles({ listing, equipment, resources, locale, busy, insertIssue,
  onBack, onAdd }: HeadRushFilesProps) {
  const [query, setQuery] = useState('');
  useEffect(() => { setQuery(''); }, [listing.equipmentId, listing.selector, listing.root]);
  const needle = query.trim().toLocaleLowerCase(locale);
  const files = listing.entries.filter(entry => entry.kind === 'file' &&
    `${entry.name} ${entry.path}`.toLocaleLowerCase(locale).includes(needle));
  const time = new Date(listing.observedAt);
  const date = Number.isNaN(time.getTime()) ? listing.observedAt : time.toLocaleString(locale);
  const associationMessage = t(locale, 'Associez ce fichier dans NAM & IR pour l’ajouter au rig.');
  const resourcesByPath = new Map<string, ToneResource>();
  for (const resource of resources) {
    if (!resourceUsableForBlock(resource, equipment, { requireInstalled: true })) continue;
    for (const binding of resource.bindings) if (binding.target === 'headrush' && binding.confirmed &&
      binding.fileName && !resourcesByPath.has(binding.fileName)) resourcesByPath.set(binding.fileName, resource);
  }
  return <section className="headrush-file-browser" aria-label={t(locale, 'Fichiers HeadRush')}>
    <div className="page-heading">
      <div><h2>{equipment.name}</h2><p>{listing.root}</p></div>
      <button className="secondary" disabled={busy} onClick={onBack}>{t(locale, 'Retour aux équipements')}</button>
    </div>
    <p className="muted small-text">{t(locale, 'Noms observés sur HeadRush le {date}. Contenu audio non lu.', { date })}</p>
    <div className="catalog-tools">
      <label className="field"><span>{t(locale, 'Chercher un fichier HeadRush')}</span>
        <input aria-label={t(locale, 'Chercher un fichier HeadRush')} value={query}
          placeholder={t(locale, 'Nom ou chemin du fichier…')}
          onChange={event => setQuery(event.target.value)}/>
      </label>
      <span className="count-tag">{t(locale, 'Fichiers affichés : {count}', { count: files.length })}</span>
    </div>
    <div className="headrush-file-list">
      {files.map(entry => {
        const resource = resourcesByPath.get(entry.path);
        const reason = resource ? insertIssue ? t(locale, insertIssue) : undefined : associationMessage;
        return <article className="headrush-file-row" key={entry.path} data-path={entry.path}>
          <div><strong>{entry.name}</strong><p className="small-text muted">{entry.path}</p>
            {reason && <p className="small-text muted">{reason}</p>}
          </div>
          <button className="secondary" disabled={busy || !!insertIssue || !resource} title={reason}
            onClick={() => { if (resource && !busy && !insertIssue) onAdd(resource); }}>{t(locale, 'Ajouter au rig')}</button>
        </article>;
      })}
    </div>
    {!files.length && <div className="empty-state"><p>{t(locale, needle
      ? 'Aucun fichier ne correspond à cette recherche.' : 'Aucun fichier dans cette collection.')}</p></div>}
  </section>;
}
