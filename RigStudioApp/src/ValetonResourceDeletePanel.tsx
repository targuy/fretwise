import { useEffect, useRef, useState } from 'react';
import { client } from './client';
import type { Locale, ToneResource, ValetonBleInventory, ValetonBleResourceDeletePreview, ValetonBleResourceDeleteResult, ValetonBleResourcePicked } from './domain';
import { t, translateMessage } from './i18n';

interface Props {
  locale: Locale; busy: boolean; address: string; inventory: ValetonBleInventory | null;
  connected: boolean; writeBlocked: boolean;
  run: <T>(label: string, action: () => Promise<T>, complete?: (result: T) => void) => Promise<void>;
  confirm: (value: { title: string; text: string; confirmLabel: string; action: () => void }) => void;
  onSynced: (resources: ToneResource[], inventory: ValetonBleInventory) => void;
  onUncertain: () => void; onInventoryStale: () => void;
}

/** Removing a device file never removes its library record or infers ownership from a name. */
export function ValetonResourceDeletePanel({ locale, busy, address, inventory, connected, writeBlocked, run, confirm, onSynced, onUncertain, onInventoryStale }: Props) {
  const [kind, setKind] = useState<'' | 'nam' | 'ir' | 'snaptone'>('');
  const [slot, setSlot] = useState('');
  const [preview, setPreview] = useState<ValetonBleResourceDeletePreview | null>(null);
  const [backup, setBackup] = useState<ValetonBleResourcePicked | null>(null);
  const [backupConfirmed, setBackupConfirmed] = useState(false);
  const [result, setResult] = useState<ValetonBleResourceDeleteResult | null>(null);
  const [deletedTarget, setDeletedTarget] = useState<{ name: string; slot: number; kind: string } | null>(null);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const locked = busy || pending.current;
  const slotCount = kind === 'snaptone' ? 100 : 20;
  const entries = kind === 'nam' ? inventory?.nams : kind === 'ir' ? inventory?.irs : inventory?.snaptones;
  const resourceName = (name: string) => !name.trim() || name === 'Nom illisible' || name.startsWith('Nom illisible (slot ') ? t(locale, 'Nom illisible') : name;
  const slots = Array.from({ length: kind ? slotCount : 0 }, (_, index) => {
    const number = index + 1, rawIndex = kind === 'ir' ? index : number;
    const entry = entries?.find(value => value.slot === rawIndex);
    return { slot: number, name: entry ? resourceName(entry.name) : '', known: !!entry,
      occupied: !!entry && (entry.invalidName === true || entry.empty !== true) };
  });
  const selected = slots.find(value => String(value.slot) === slot);
  const currentPreview = preview?.device.id === address && preview.kind === kind && String(preview.slot) === slot ? preview : null;
  const userBackup = currentPreview?.backupProvenance === 'user-supplied-original';
  const location = (number: number) => t(locale, 'Slot de fichier {p0}', { p0: number });
  const verifiedDeletion = !!result?.deleted && result.verified && result.verificationLevel === 'empty-slot';

  useEffect(() => { setSlot(''); setPreview(null); setBackup(null); setBackupConfirmed(false); }, [address]);
  // Any fresh observation supersedes the preview. A new preview must bind the latest device state.
  useEffect(() => { setPreview(null); }, [inventory?.observedAt]);
  function invalidate() { setPreview(null); setError(''); if (!writeBlocked) { setResult(null); setDeletedTarget(null); } }
  function resetOriginal() { setBackup(null); setBackupConfirmed(false); invalidate(); }
  function perform<T>(label: string, action: () => Promise<T>, complete: (value: T) => void) {
    if (busy || pending.current) return;
    pending.current = true; setError('');
    void run(label, async () => {
      try { return await action(); }
      catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); throw cause; }
    }, complete).finally(() => { pending.current = false; });
  }
  function chooseOriginal() {
    perform('Lecture du fichier original à conserver', () => client.valetonBlePickResource(), value => {
      if (!value) return;
      if (value.source.kind !== kind) { setError('Le fichier original doit être du même type que la ressource remplacée.'); return; }
      setBackup(value); setBackupConfirmed(false); setPreview(null);
    });
  }
  function prepare() {
    if (!kind || !connected || !selected?.occupied || backup && !backupConfirmed || locked || writeBlocked) return;
    setPreview(null);
    perform('Vérification avant suppression du fichier GP-150', () => client.valetonBleDeleteResourcePreview({ address, kind, slot: selected.slot,
      ...(backup && backupConfirmed ? { backupFileId: backup.fileId, backupOriginalConfirmed: true } : {}),
    }), setPreview);
  }
  function remove() {
    const value = currentPreview;
    if (!value?.allowed || !value.occupied || !value.backupAvailable || !connected || locked || writeBlocked) return;
    if (Date.parse(value.expiresAt) <= Date.now()) { setPreview(null); setError('L’aperçu a expiré. Vérifiez à nouveau le slot avant l’envoi.'); return; }
    const used = value.dependentPresets.length > 0 || !!value.dependentLibraryRigs?.length;
    confirm({ title: t(locale, 'Supprimer « {p0} » du GP-150 ?', { p0: resourceName(value.name) }),
      text: [
        `${value.device.name} · ${value.kind.toUpperCase()} · ${location(value.displaySlot)} · ${resourceName(value.name)}`,
        t(locale, 'Cette suppression libère uniquement ce slot du GP-150. Les fiches de la bibliothèque et les fichiers des autres appareils sont conservés.'),
        ...(used ? [t(locale, 'Ce fichier est utilisé. Les presets et rigs liés peuvent changer de son ou perdre leur capture, même si le bloc est actuellement en bypass.')] : []),
        t(locale, 'Presets dépendants : {p0}', { p0: value.dependentPresets.map(preset => `${String(preset.slot + 1).padStart(3, '0')} · ${preset.name}`).join(', ') || '0' }),
        t(locale, 'Rigs de la bibliothèque liés : {p0}', { p0: value.dependentLibraryRigs?.map(rig => rig.name).join(', ') || '0' }),
        ...(value.backupSource ? [t(locale, 'Original conservé : {p0}. Empreinte SHA-256 : {p1}.', { p0: value.backupSource.fileName, p1: value.backupSource.sha256 })] : value.backupSha256 ? [`SHA-256 : ${value.backupSha256}`] : []),
        ...(value.backupRestoreName ? [t(locale, 'Nom de restauration : {p0}', { p0: value.backupRestoreName })] : []),
        ...(value.backupProvenance === 'user-supplied-original' ? [t(locale, 'Sauvegarde fournie par vous, non téléchargée depuis le pédalier. Son identité repose sur votre confirmation.')] : []),
        t(locale, 'Une copie récupérable est conservée avant suppression. Le slot sera relu pour vérifier qu’il est vide.'),
      ].join('\n\n'),
      confirmLabel: t(locale, 'Sauvegarder puis supprimer du GP-150'),
      action: () => {
        setPreview(null); setResult(null); setDeletedTarget({ name: resourceName(value.name), slot: value.displaySlot, kind: value.kind.toUpperCase() });
        perform('Suppression du fichier GP-150 et relecture du slot', async () => {
          try { return await client.valetonBleDeleteResourceApply({ previewId: value.id, confirmed: true, acknowledgementUsed: used }); }
          catch (cause) { onUncertain(); throw cause; }
        }, receipt => {
          setResult(receipt);
          if (receipt.recoveryRequired || !receipt.ok && !receipt.restored && receipt.writeStarted !== false) onUncertain();
          if (receipt.inventory && receipt.resources) onSynced(receipt.resources, receipt.inventory);
          else if (receipt.writeStarted !== false) onInventoryStale();
        });
      },
    });
  }

  return <section id="valeton-resource-delete" className="valeton-ble-test" aria-labelledby="valeton-resource-delete-title">
    <h3 id="valeton-resource-delete-title">{t(locale, 'Supprimer un fichier du GP-150')}</h3>
    <p>{t(locale, 'Choisissez le type et le slot du fichier à retirer. La sauvegarde et les dépendances seront vérifiées avant confirmation.')}</p>
    <p className="small-text muted">{t(locale, 'Cette suppression libère uniquement ce slot du GP-150. Les fiches de la bibliothèque et les fichiers des autres appareils sont conservés.')}</p>
    {!connected && <p className="info-panel">{t(locale, 'Connectez et actualisez le GP-150 avant de choisir le slot de destination.')}</p>}
    {writeBlocked && <p className="error-panel">{t(locale, 'Un résultat Bluetooth reste incertain. Tout nouvel envoi est bloqué ; conservez les fichiers de récupération.')}</p>}
    <div className="valeton-ble-destination"><label className="field">{t(locale, 'Type de fichier à supprimer')}<select data-ble-delete-kind value={kind} disabled={locked || writeBlocked} onChange={event => { setKind(event.target.value as typeof kind); setSlot(''); resetOriginal(); }}>
      <option value="">{t(locale, 'Choisissez un type de fichier')}</option><option value="nam">{'NAM'}</option><option value="ir">{'IR'}</option><option value="snaptone">{'SnapTone'}</option>
    </select></label>
    <label className="field">{t(locale, 'Slot de fichier · choix obligatoire')}<select data-ble-delete-slot value={slot} size={6} disabled={locked || !kind || !connected || writeBlocked} onChange={event => { setSlot(event.target.value); resetOriginal(); }}>
      <option value="">{t(locale, 'Choisissez un emplacement')}</option>
      {slots.map(entry => <option key={entry.slot} value={entry.slot} disabled={!entry.occupied}>{location(entry.slot)} · {!entry.known ? t(locale, 'État non relevé') : entry.occupied ? entry.name : t(locale, 'Emplacement libre')}</option>)}
    </select></label></div>
    {selected && <p data-ble-delete-selected><strong>{location(selected.slot)}</strong> · {selected.occupied ? selected.name : t(locale, 'Emplacement libre')}</p>}
    <button className="secondary" data-ble-delete-action="preview" disabled={locked || !connected || !selected?.occupied || !!backup && !backupConfirmed || writeBlocked} onClick={prepare}>{t(locale, 'Vérifier la suppression et la sauvegarde')}</button>
    {selected?.occupied && !backup && <button className="secondary" data-ble-delete-action="original" disabled={locked || writeBlocked} onClick={chooseOriginal}>{t(locale, 'Choisir le fichier original actuellement installé')}</button>}
    {backup && <section className="info-panel" data-ble-delete-original><h4>{t(locale, 'Fichier original à conserver pour ce slot')}</h4><p>{backup.source.fileName}</p><code>{backup.source.sha256}</code>
      <p>{t(locale, 'Sauvegarde fournie par vous, non téléchargée depuis le pédalier. Son identité repose sur votre confirmation.')}</p>
      <label className="checkbox-line"><input data-ble-delete-original-confirm type="checkbox" checked={backupConfirmed} disabled={locked || writeBlocked} onChange={event => { setBackupConfirmed(event.target.checked); setPreview(null); }}/>{t(locale, 'Je confirme que ce fichier correspond au contenu actuel de cet emplacement.')}</label>
      <button className="secondary" disabled={locked || writeBlocked} onClick={chooseOriginal}>{t(locale, 'Choisir un autre fichier original')}</button>
    </section>}
    {currentPreview && <section data-ble-delete-preview className={currentPreview.allowed ? 'info-panel' : 'error-panel'}>
      <h4>{location(currentPreview.displaySlot)} · {resourceName(currentPreview.name)}</h4>
      <p>{currentPreview.backupAvailable ? t(locale, 'Une copie locale de la ressource précédente est disponible pour la restauration.') : t(locale, 'Aucune copie récupérable du fichier. Suppression interdite.')}</p>
      {currentPreview.backupSource && <p>{t(locale, 'Original conservé : {p0}. Empreinte SHA-256 : {p1}.', { p0: currentPreview.backupSource.fileName, p1: currentPreview.backupSource.sha256 })}</p>}
      {!currentPreview.backupSource && currentPreview.backupSha256 && <p>{'SHA-256'} · <code>{currentPreview.backupSha256}</code></p>}
      {currentPreview.backupRestoreName && <p>{t(locale, 'Nom de restauration : {p0}', { p0: currentPreview.backupRestoreName })}</p>}
      {userBackup && <p>{t(locale, 'Sauvegarde fournie par vous, non téléchargée depuis le pédalier. Son identité repose sur votre confirmation.')}</p>}
      {currentPreview.presetsScanned !== undefined && <p>{t(locale, 'Presets examinés : {p0}, blocs en bypass inclus.', { p0: currentPreview.presetsScanned })}</p>}
      {(currentPreview.dependentPresets.length > 0 || !!currentPreview.dependentLibraryRigs?.length) && <p className="error-panel">{t(locale, 'Ce fichier est utilisé. Les presets et rigs liés peuvent changer de son ou perdre leur capture, même si le bloc est actuellement en bypass.')}</p>}
      <strong>{t(locale, 'Presets dépendants : {p0}', { p0: currentPreview.dependentPresets.length })}</strong>
      {currentPreview.dependentPresets.length ? <ul>{currentPreview.dependentPresets.map(preset => <li key={preset.slot}>{t(locale, 'Preset {p0} · index {p1}', { p0: String(preset.slot + 1).padStart(3, '0'), p1: preset.slot })} · {preset.name}{preset.enabled === false && ` · ${t(locale, 'Bypass')}`}</li>)}</ul> : <p>{t(locale, 'Aucun preset dépendant relevé.')}</p>}
      {!!currentPreview.dependentLibraryRigs?.length && <><strong>{t(locale, 'Rigs de la bibliothèque liés : {p0}', { p0: currentPreview.dependentLibraryRigs.length })}</strong><ul>{currentPreview.dependentLibraryRigs.map(rig => <li key={rig.id}>{rig.name} · {rig.revision}{!rig.enabled && ` · ${t(locale, 'Bypass')}`}</li>)}</ul></>}
      {currentPreview.blockedReason && <p>{translateMessage(locale, currentPreview.blockedReason)}</p>}
      {!!currentPreview.warnings.length && <ul>{currentPreview.warnings.map((warning, index) => <li key={index}>{translateMessage(locale, warning)}</li>)}</ul>}
      <button className="secondary danger" data-ble-delete-action="apply" disabled={locked || !connected || !currentPreview.allowed || !currentPreview.occupied || !currentPreview.backupAvailable || writeBlocked} onClick={remove}>{t(locale, 'Supprimer ce fichier du GP-150')}</button>
    </section>}
    {error && <p className="error-panel" role="alert">{translateMessage(locale, error)}</p>}
    {result && <section data-ble-delete-result className={result.ok && verifiedDeletion ? 'info-panel' : 'error-panel'} role="status">
      <h4>{verifiedDeletion ? t(locale, 'Fichier supprimé · slot vide vérifié') : result.restored ? t(locale, 'Suppression échouée · fichier restauré') : t(locale, 'Suppression non confirmée')}</h4>
      {deletedTarget && <p>{deletedTarget.kind} · {location(deletedTarget.slot)} · {deletedTarget.name}</p>}
      {verifiedDeletion && <p>{t(locale, 'L’emplacement a été relu vide. Cette vérification ne constitue pas une relecture du fichier binaire.')}</p>}
      {result.restored && <p>{t(locale, 'Le fichier précédent a été restauré depuis la copie conservée.')}</p>}
      <p>{translateMessage(locale, result.message)}</p>
      {!!result.warnings?.length && <ul>{result.warnings.map((warning, index) => <li key={index}>{translateMessage(locale, warning)}</li>)}</ul>}
      <dl>{result.sourcePath && <><dt>{t(locale, 'Fichier original conservé')}</dt><dd>{result.sourcePath}</dd></>}
        {result.backupPath && <><dt>{t(locale, 'Dossier de sauvegarde et de récupération')}</dt><dd>{result.backupPath}</dd></>}
        {result.reportPath && <><dt>{t(locale, 'Rapport de vérification')}</dt><dd>{result.reportPath}</dd></>}
        {result.pendingPath && <><dt>{t(locale, 'Dossier de récupération')}</dt><dd>{result.pendingPath}</dd></>}</dl>
    </section>}
  </section>;
}
