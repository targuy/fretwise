import { useState } from 'react';
import type { Equipment, Locale } from './domain';
import { GENERIC_ART_CHOICES, genericArtKey } from './generic-art';
import { GenericPictogram } from './GenericPictogram';
import { t } from './i18n';

/** Illustration selection changes presentation only, never equipment or settings. */
export function GenericArtPicker({ equipment, selected, locale, onChange }: {
  equipment: Equipment; selected?: string; locale: Locale; onChange: (key?: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const choices = GENERIC_ART_CHOICES.filter(item => `${item.key} ${item.label}`.toLowerCase().includes(query.toLowerCase().trim()));
  return <details className="generic-art-picker" onToggle={event => setExpanded(event.currentTarget.open)}><summary>{t(locale, 'Illustration du bloc')}</summary>
    {expanded && <>
    <p>{t(locale, 'Choix visuel uniquement : le modèle et ses réglages restent identiques.')}</p>
    <div className="toolbar"><input aria-label={t(locale, 'Rechercher une illustration')} placeholder={t(locale, 'Rechercher une illustration')} value={query} onChange={event => setQuery(event.target.value)}/>
      <button className="secondary" onClick={() => onChange(undefined)}>{t(locale, 'Illustration automatique')}</button></div>
    <div className="generic-art-grid">{choices.map(item => <button type="button" key={item.key} data-generic-art-choice={item.key} aria-pressed={genericArtKey(equipment, selected) === item.key} onClick={() => onChange(item.key)} title={item.label}>
      <GenericPictogram equipment={equipment} genericArtKey={item.key}/><span>{item.label}</span>
    </button>)}</div></>}
  </details>;
}
