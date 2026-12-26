import { useEffect, useState } from 'react';
import type { Locale, Rig, ToneResource } from './domain';
import { TARGET_LABELS } from './domain';
import { t } from './i18n';
import { inferDesignTarget } from './rig-workflow';
import { VARIANT_LABELS } from './AdaptationComparison';

export interface LibrarySelection { rigIds: string[]; resourceIds: string[] }

/** Local library management. Device files and bundled catalogues are never deletion targets. */
export function LibraryManager({ locale, rigs, resources, busy, onDelete, onOpen }: {
  locale: Locale; rigs: Rig[]; resources: ToneResource[]; busy: boolean;
  onDelete: (selection: LibrarySelection) => void; onOpen: (rig: Rig) => void;
}) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<'all' | 'rigs' | 'resources'>('all');
  const [rigIds, setRigIds] = useState<string[]>([]);
  const [resourceIds, setResourceIds] = useState<string[]>([]);
  const users = (id: string, selected = rigIds) => rigs.filter(rig => !selected.includes(rig.id) && rig.blocks.some(block => block.resourceId === id));
  useEffect(() => {
    setRigIds(previous => previous.filter(id => rigs.some(rig => rig.id === id)));
    setResourceIds(previous => previous.filter(id => resources.some(resource => resource.id === id)));
  }, [rigs, resources]);
  const matches = (text: string) => text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const shownRigs = kind === 'resources' ? [] : rigs.filter(rig => matches(`${rig.name} ${rig.description} ${rig.tags.join(' ')}`));
  const shownResources = kind === 'rigs' ? [] : resources.filter(resource => matches(`${resource.name} ${resource.kind} ${resource.description}`));
  const eligibleResourceIds = resourceIds.filter(id => users(id).length === 0);
  const count = rigIds.length + eligibleResourceIds.length;
  function selectRigs(next: string[]) {
    setRigIds(next);
    setResourceIds(previous => previous.filter(id => users(id, next).length === 0));
  }
  function selectVisible() {
    const next = [...new Set([...rigIds, ...shownRigs.map(rig => rig.id)])];
    setRigIds(next);
    setResourceIds(previous => [...new Set([...previous, ...shownResources.filter(resource => !users(resource.id, next).length).map(resource => resource.id)])]);
  }
  return <section className="page-content library-manager">
    <div className="page-heading"><div><h1>{t(locale, 'Gérer la bibliothèque')}</h1><p>{t(locale, 'Supprimez les rigs et les références NAM / IR dont vous n’avez plus besoin.')}</p></div></div>
    <p className="notice-box">{t(locale, 'La suppression concerne uniquement la bibliothèque locale. Les fichiers audio, les exports, les appareils et les catalogues intégrés restent intacts.')}</p>
    <div className="library-toolbar">
      <label className="field">{t(locale, 'Rechercher')}<input type="search" value={query} onChange={event => setQuery(event.target.value)}/></label>
      <label className="field">{t(locale, 'Afficher')}<select value={kind} onChange={event => setKind(event.target.value as typeof kind)}><option value="all">{t(locale, 'Tous')}</option><option value="rigs">{t(locale, 'Mes rigs')}</option><option value="resources">{t(locale, 'NAM & IR')}</option></select></label>
      <button className="secondary" disabled={busy} onClick={selectVisible}>{t(locale, 'Sélectionner les éléments visibles')}</button>
      <button className="secondary" disabled={busy || !count} onClick={() => { setRigIds([]); setResourceIds([]); }}>{t(locale, 'Effacer la sélection')}</button>
      <button className="secondary danger" disabled={busy || !count} onClick={() => onDelete({ rigIds, resourceIds: eligibleResourceIds })}>{t(locale, 'Supprimer la sélection ({p0})', { p0: count })}</button>
    </div>
    <p aria-live="polite">{t(locale, '{p0} rigs et {p1} références sélectionnés', { p0: rigIds.length, p1: eligibleResourceIds.length })}</p>
    {!!shownRigs.length && <section><h2>{t(locale, 'Mes rigs')}</h2><div className="library-management-list">{shownRigs.map(rig => <div className="library-management-row" key={rig.id}>
      <input type="checkbox" aria-label={rig.name} disabled={busy} checked={rigIds.includes(rig.id)} onChange={event => selectRigs(event.target.checked ? [...rigIds, rig.id] : rigIds.filter(id => id !== rig.id))}/>
      <div><strong>{rig.name}</strong><small>{rig.adaptation ? `${t(locale, TARGET_LABELS[rig.adaptation.target])} · ${rig.adaptation.sourceName}` : inferDesignTarget(rig) === 'reference' ? t(locale, 'Conception générique') : t(locale, 'Preset importé')}</small>{rig.adaptation?.variant && <small>{t(locale, VARIANT_LABELS[rig.adaptation.variant])}</small>}<small>{rig.blocks.length} {t(locale, 'blocs')}</small></div>
      <button className="secondary" disabled={busy} onClick={() => onOpen(rig)}>{t(locale, 'Ouvrir')}</button>
    </div>)}</div></section>}
    {!!shownResources.length && <section><h2>{t(locale, 'NAM & IR')}</h2><div className="library-management-list">{shownResources.map(resource => {
      const referencedBy = users(resource.id);
      return <div className="library-management-row" key={resource.id}>
        <input type="checkbox" aria-label={resource.name} disabled={busy || !!referencedBy.length} checked={eligibleResourceIds.includes(resource.id)} onChange={event => setResourceIds(event.target.checked ? [...resourceIds, resource.id] : resourceIds.filter(id => id !== resource.id))}/>
        <div><strong>{resource.name}</strong><small>{resource.kind.toUpperCase()} · {resource.bindings.map(binding => t(locale, TARGET_LABELS[binding.target])).join(', ') || t(locale, 'Aucun emplacement déclaré')}</small>
          {!!referencedBy.length && <small className="library-dependency">{t(locale, 'Utilisé par : {p0}. Sélectionnez aussi ces rigs ou retirez leur référence avant suppression.', { p0: referencedBy.map(rig => rig.name).join(', ') })}</small>}
        </div>
      </div>;
    })}</div></section>}
    {!shownRigs.length && !shownResources.length && <p>{t(locale, 'Aucun élément trouvé.')}</p>}
  </section>;
}
