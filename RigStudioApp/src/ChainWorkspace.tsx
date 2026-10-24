import type { ReactNode } from 'react';
import type { Block, Equipment, Locale, Rig, Target, ToneResource } from './domain';
import { TARGET_LABELS } from './domain';
import { nativeBlockName, nativeResourceLocation } from './adaptation-view';
import { VARIANT_LABELS } from './AdaptationComparison';
import { resourceRole } from './resource-policy';
import { RESOURCE_ROLE_LABELS } from './resource-workflow';
import { t } from './i18n';
import { chainWorkspace } from './chain-workspace';
import { canMoveBlock } from './chain-order';

export function ChainWorkspace({ current, library, target, targets, selectedId, activeBlock, equipment, resources, locale, dirty,
  onTarget, onSelect, onMove, onAdd, canAdd, art }: {
  current: Rig; library: Rig[]; target: Target; targets: Target[]; selectedId?: string; activeBlock: string | null;
  equipment: Equipment[]; resources: ToneResource[]; locale: Locale; dirty: boolean;
  onTarget: (target: Target) => void; onSelect: (rig: Rig, blockId?: string) => void; onAdd: () => void;
  onMove: (rig: Rig, blockId: string, delta: number) => void;
  canAdd: boolean; art: (block: Block, gear?: Equipment) => ReactNode;
}) {
  const { generic, hardware, candidates } = chainWorkspace(current, library, target, selectedId);
  function row(value: Rig | undefined, kind: 'generic' | 'hardware') {
    const editing = value?.id === current.id;
    return <section className={`chain-row ${editing ? 'editing' : ''}`} data-chain-kind={kind} data-rig-id={value?.id}>
      <header className="chain-row-heading">
        <div><span className="eyebrow">{t(locale, kind === 'generic' ? 'Conception générique' : 'Version matériel')}</span>
          <strong>{kind === 'generic' ? value?.name ?? t(locale, 'Conception d’origine indisponible') : TARGET_LABELS[target]}</strong>
          {value?.adaptation && <small>{t(locale, 'Adaptation de')} {value.adaptation.sourceName} · {t(locale, 'Révision {p0}', {p0:value.adaptation.sourceRevision})}</small>}
          {value && <small>{editing ? t(locale, 'Version ouverte dans l’éditeur') : t(locale, 'Cliquez sur un bloc pour modifier cette version')}{editing && dirty ? ` · ${t(locale, 'Modifications non enregistrées')}` : ''}</small>}
        </div>
        {kind === 'hardware' && <div className="chain-row-controls">
          <label className="field">{t(locale, 'Équipement cible')}<select aria-label={t(locale, 'Équipement de la chaîne affichée')} value={target} disabled={!targets.length} onChange={event => onTarget(event.target.value as Target)}>{targets.map(id => <option key={id} value={id}>{TARGET_LABELS[id]}</option>)}</select></label>
          {!!candidates.length && <label className="field">{t(locale, 'Version matériel')}<select aria-label={t(locale, 'Variante de la chaîne affichée')} value={hardware?.id ?? ''} onChange={event => { const next = candidates.find(item => item.id === event.target.value); if (next) onSelect(next); }}>{candidates.map(item => <option key={item.id} value={item.id}>{t(locale, item.adaptation?.variant ? VARIANT_LABELS[item.adaptation.variant] : 'Preset importé')} · {item.name}</option>)}</select></label>}
        </div>}
      </header>
      {value ? <div className={`signal-chain ${editing ? 'active-signal-chain' : ''}`}>
        <span className="signal-end"><span className="jack-dot"/>{t(locale, 'IN')}</span>
        {value.blocks.map((block, index) => {
          const gear = equipment.find(item => item.id === block.equipmentId);
          const resource = resources.find(item => item.id === block.resourceId);
          return <div className="chain-piece" key={block.id}><button className={`block-card ${editing && activeBlock === block.id ? 'selected' : ''} ${block.enabled ? '' : 'bypassed'}`} onClick={() => onSelect(value, block.id)}>
            <div className="block-top"><span>{String(index + 1).padStart(2, '0')}</span><span className={`led ${block.enabled ? 'on' : ''}`}/></div>
            {art(block, gear)}<strong title={nativeBlockName(block, gear)}>{nativeBlockName(block, gear)}</strong>
            {block.name !== nativeBlockName(block, gear) && <small>{block.name}</small>}
            {resource && <span className="block-capture"><b>{resource.name}</b><small>{t(locale, RESOURCE_ROLE_LABELS[resourceRole(resource)])}</small><code>{nativeResourceLocation(resource, kind === 'generic' ? 'reference' : target)}</code></span>}
          </button><div className="chain-move-controls">
            <button type="button" className="icon-button" disabled={!canMoveBlock(value,block.id,-1)} title={t(locale,'Déplacer avant')} aria-label={`${t(locale,'Déplacer avant')} : ${block.name}`} onClick={()=>onMove(value,block.id,-1)}>←</button>
            <button type="button" className="icon-button" disabled={!canMoveBlock(value,block.id,1)} title={t(locale,'Déplacer après')} aria-label={`${t(locale,'Déplacer après')} : ${block.name}`} onClick={()=>onMove(value,block.id,1)}>→</button>
          </div><span className="connector"/></div>;
        })}
        {editing && <button className="add-block" disabled={!canAdd} onClick={onAdd}><span aria-hidden="true">＋</span>{t(locale, 'Ajouter un effet')}</button>}
        <span className="signal-end">{t(locale, 'OUT')}<span className="jack-dot"/></span>
      </div> : <p className="chain-empty">{t(locale, kind === 'generic' ? 'Ce preset importé ne possède pas de conception générique associée.' : 'Aucune version créée. Lancez l’adaptation pour comparer les possibilités.')}{kind === 'hardware' && <a href="#rig-adaptation">{t(locale, 'Adapter à cet appareil')}</a>}</p>}
    </section>;
  }
  return <div className="chain-workspace">{row(generic, 'generic')}{row(hardware, 'hardware')}</div>;
}
