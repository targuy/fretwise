import { useEffect,useState } from 'react';
import type { Locale,Rig } from './domain';
import type { RigExportRecord } from './export-history';
import { client } from './client';
import { t } from './i18n';

export function ExportHistoryPanel({rig,locale,refreshKey=0}:{rig:Rig;locale:Locale;refreshKey?:number}) {
  const [records,setRecords]=useState<RigExportRecord[]>([]),[error,setError]=useState('');
  useEffect(()=>{let active=true;setRecords([]);setError('');
    if(!client.isDemo())void client.exportHistory(rig.id).then(value=>{if(active)setRecords(value);},error=>{if(active)setError(error instanceof Error?error.message:String(error));});
    return ()=>{active=false;};
  },[rig.id,refreshKey]);
  return <details className="export-history" data-testid="export-history">
    <summary>{t(locale,'Historique des exports')} · {records.length}</summary>
    {error&&<p role="alert">{error}</p>}
    {!records.length&&!error&&<p className="muted">{t(locale,'Aucun export enregistré pour cette version.')}</p>}
    {records.map(record=><details key={record.id} className="info-panel">
      <summary>{record.exportName} · {record.target} · {new Date(record.createdAt).toLocaleString(locale)} · {t(locale,'Révision')} {record.rigRevision}</summary>
      <p>{record.mode==='device'?t(locale,'Transfert confirmé sur appareil'):t(locale,'Fichier créé')}{record.presetSlot!==undefined?` · ${t(locale,'Slot de preset')} ${record.presetSlot}`:''}</p>
      {record.filePath&&<p className="small-text">{record.filePath}</p>}
      <p className="small-text muted">{t(locale,'Chaîne enregistrée au moment de cet export. Les modifications suivantes ne changent pas cet historique.')}</p>
      <ol>{record.chain.map((block,index)=><li key={index}>
        <strong>{block.modelName}</strong> · {t(locale,block.enabled?'Actif':'Bypass')}
        {block.resource&&<p>{block.resource.name} · {block.resource.role} · {block.resource.binding?.fileName??block.resource.binding?.slot}</p>}
        <p className="small-text">{Object.entries(block.settings).map(([key,value])=>`${key}: ${String(value)}`).join(' · ')||t(locale,'Réglages conservés depuis la source')}</p>
      </li>)}</ol>
    </details>)}
  </details>;
}
