import type { AdaptationVariant, Equipment, Locale, Rig, Target, ToneResource } from './domain';
import { TARGET_LABELS } from './domain';
import { nativeBlockName, nativeResourceLocation, visibleBlockParameters, editableRigIssues } from './adaptation-view';
import { resourceRole } from './resource-policy';
import { RESOURCE_ROLE_LABELS } from './resource-workflow';
import { t, translateMessage } from './i18n';
import { DevicePictogram } from './DevicePictogram';

export const VARIANT_LABELS: Record<AdaptationVariant, string> = {
  internal: 'Modèles internes', nam: 'Captures NAM', source: 'Preset source TONE3000',
};

interface ComparisonProps {
  locale: Locale; target: Target; rigs: Rig[]; current: Rig; equipment: Equipment[]; resources: ToneResource[];
  unavailable: {variant: AdaptationVariant; error: string}[];
  onSelect: (rig: Rig) => void; onPreferred: (rig: Rig) => void; busy: boolean;
}

/** Each comparison shows executable models and saved edits, never generic nicknames alone. */
export function AdaptationComparison({ locale, target, rigs, current, equipment, resources, unavailable, onSelect, onPreferred, busy }: ComparisonProps) {
  const variants: AdaptationVariant[] = target === 'tone3000' ? ['source'] : ['internal', 'nam'];
  return <div className="variant-comparison" aria-label={t(locale, 'Comparer les versions pour {p0}', {p0: TARGET_LABELS[target]})}>
    <p className="small-text muted">{t(locale, 'Comparez les chaînes et leurs réglages, puis ouvrez la version à modifier. L’écoute reste à réaliser sur votre équipement.')}</p>
    <div className="variant-grid">
      {variants.map(variant => {
        const versions = rigs.filter(value => value.adaptation?.variant === variant).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
        const saved = versions.find(value => value.id === current.id) ?? versions.find(value => value.adaptation?.preferred) ?? versions[0];
        const value = saved?.id === current.id ? current : saved;
        const failure = unavailable.find(item => item.variant === variant);
        const issues = value ? editableRigIssues(value, equipment, resources) : [];
        return <section className={`variant-card ${value?.id === current.id ? 'current' : ''}`} key={variant} data-variant={variant}>
          <header><div><span className="eyebrow">{TARGET_LABELS[target]}</span><h3>{t(locale, VARIANT_LABELS[variant])}</h3></div>{value?.adaptation?.preferred && <span className="preferred-badge">★ {t(locale, 'Préférée')}</span>}</header>
          <p className="variant-purpose">{t(locale, variant === 'internal' ? 'Ampli, baffle et effets du catalogue de l’appareil.' : variant === 'nam' ? 'Captures installées pertinentes et effets internes complémentaires.' : 'Captures et chaîne de la source, avec réglages éditables.')}</p>
          {failure && <p className="error-panel" role="status">{t(locale, 'Dernière génération indisponible')} : {translateMessage(locale, failure.error)}</p>}
          {value ? <>
            <strong className="variant-name">{value.name}</strong>
            <small>{t(locale, 'Révision {p0}', {p0:value.revision})} · {value.blocks.filter(block=>block.enabled).length} {t(locale, 'actifs')}</small>
            <ol className="variant-chain">{value.blocks.map(block => {
              const gear = equipment.find(item=>item.id===block.equipmentId);
              const resource = resources.find(item=>item.id===block.resourceId);
              const location = nativeResourceLocation(resource, target);
              return <li key={block.id} className={block.enabled ? '' : 'bypassed'}>
                <span className={`led ${block.enabled ? 'on' : ''}`}/><DevicePictogram equipment={gear} settings={block.settings} enabled={block.enabled} genericArtKey={block.genericArtKey}/><div><strong>{nativeBlockName(block, gear)}</strong>
                  {block.name !== nativeBlockName(block,gear) && <small>{block.name}</small>}
                  {resource && <span className="capture-line">{resource.name}<small>{t(locale, RESOURCE_ROLE_LABELS[resourceRole(resource)])}</small></span>}
                  {location && <code className="resource-location">{target === 'valeton' ? t(locale, 'Slot de capture {p0}', {p0:resource!.bindings.find(binding=>binding.target===target&&binding.confirmed)?.slot ?? '?'}) : location}</code>}
                  <small>{t(locale, block.enabled ? 'Actif' : 'Bypass')}</small>
                  <details><summary>{t(locale, 'Réglages du bloc')}</summary><dl className="compact-settings">{visibleBlockParameters(block,gear).filter(parameter=>Object.hasOwn(block.settings,parameter.key)).map(parameter=><div key={parameter.key}><dt>{t(locale,parameter.label)}</dt><dd>{typeof block.settings[parameter.key] === 'boolean' ? t(locale, block.settings[parameter.key] ? 'Activé' : 'Désactivé') : String(block.settings[parameter.key])} {parameter.unit}</dd></div>)}</dl></details>
                </div>
              </li>;
            })}</ol>
            {!!issues.length && <ul className="variant-issues">{issues.map(issue=><li key={issue}>{t(locale,issue)}</li>)}</ul>}
            <div className="variant-actions"><button className={value.id===current.id ? 'secondary' : 'primary'} disabled={busy || value.id===current.id} onClick={()=>onSelect(value)}>{t(locale,value.id===current.id ? 'Version ouverte dans l’éditeur' : 'Ouvrir et modifier')}</button><button className="text-button" disabled={busy || !!value.adaptation?.preferred} onClick={()=>onPreferred(value)}>★ {t(locale,value.adaptation?.preferred ? 'Version préférée' : 'Définir comme préférée')}</button></div>
            {versions.length>1 && <label className="field variant-history">{t(locale, 'Autres adaptations conservées')}<select value={value.id} onChange={event=>{const selected=versions.find(item=>item.id===event.target.value);if(selected)onSelect(selected);}}>{versions.map(version=><option key={version.id} value={version.id}>{version.name} · {new Date(version.createdAt).toLocaleString(locale)}</option>)}</select></label>}
          </> : <div className="variant-empty">{t(locale,'Aucune version créée. Lancez l’adaptation pour comparer les possibilités.')}</div>}
        </section>;
      })}
    </div>
  </div>;
}

/** Export summarizes the exact edited document, including its active and bypassed blocks. */
export function RigExportSummary({ rig, equipment, resources, locale }: {rig:Rig;equipment:Equipment[];resources:ToneResource[];locale:Locale}) {
  const target=rig.adaptation?.target;
  return <section className="export-rig-summary" aria-label={t(locale,'Version à exporter')}><strong>{t(locale,'Version à exporter')} : {rig.name}</strong>
    <p>{target ? `${TARGET_LABELS[target]} · ${rig.adaptation?.variant ? t(locale,VARIANT_LABELS[rig.adaptation.variant]) : t(locale,'Preset importé')}` : t(locale,'Conception générique')} · {t(locale,'Révision {p0}',{p0:rig.revision})}</p>
    <ol>{rig.blocks.map(block=>{const gear=equipment.find(item=>item.id===block.equipmentId),resource=resources.find(item=>item.id===block.resourceId);return <li key={block.id}><DevicePictogram equipment={gear} settings={block.settings} enabled={block.enabled} genericArtKey={block.genericArtKey}/><strong>{nativeBlockName(block,gear)}</strong> · {t(locale,block.enabled?'Actif':'Bypass')}{resource && <><br/><span>{resource.name}</span><small className="resource-location">{nativeResourceLocation(resource,target??'reference')}</small></>}</li>;})}</ol>
  </section>;
}
