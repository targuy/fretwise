import { useEffect, useRef, useState } from 'react';
import { client } from './client';
import type { Locale, ToneResource, ValetonBleInventory, ValetonBleResourcePicked, ValetonBleResourcePreview, ValetonBleResourceUploadResult, ValetonResourceVerification } from './domain';
import { t, translateMessage } from './i18n';

interface Props {
  locale: Locale; busy: boolean; address: string; inventory: ValetonBleInventory | null;
  connected: boolean; writeBlocked: boolean;
  run: <T>(label: string, action: () => Promise<T>, complete?: (result: T) => void) => Promise<void>;
  confirm: (value: { title: string; text: string; confirmLabel: string; action: () => void }) => void;
  onSynced: (resources: ToneResource[], inventory: ValetonBleInventory) => void;
  onUncertain: () => void;
}

/** Native file bytes remain behind opaque handles. Preview, confirmation and receipt are distinct. */
export function ValetonResourceUploadPanel({ locale, busy, address, inventory, connected, writeBlocked, run, confirm, onSynced, onUncertain }: Props) {
  const [picked, setPicked] = useState<ValetonBleResourcePicked | null>(null);
  const [slot, setSlot] = useState('');
  const [name, setName] = useState('');
  const [preview, setPreview] = useState<ValetonBleResourcePreview | null>(null);
  const [backup, setBackup] = useState<ValetonBleResourcePicked | null>(null);
  const [backupConfirmed, setBackupConfirmed] = useState(false);
  const [result, setResult] = useState<ValetonBleResourceUploadResult | null>(null);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const locked = busy || pending.current;
  const currentPreview = preview?.device.id === address && preview.slot === Number(slot) && preview.name === name ? preview : null;
  const kind = picked?.source.kind;
  const slotCount = kind === 'snaptone' ? 100 : 20;
  const slotNumber = slot === '' ? undefined : Number(slot);
  const validSlot = slotNumber !== undefined && Number.isInteger(slotNumber) && slotNumber >= 1 && slotNumber <= slotCount;
  const nameLimit = kind === 'ir' ? 10 : kind === 'nam' ? 15 : 14;
  const validName = !!name && name.length <= nameLimit && /^[\x20-\x7e]+$/.test(name) && name.trim() === name && !/[\\/]/.test(name);
  const entries = kind === 'nam' ? inventory?.nams : kind === 'ir' ? inventory?.irs : inventory?.snaptones;
  const slots = Array.from({ length: slotCount }, (_, index) => {
    const number = index + 1, rawIndex = kind === 'ir' ? index : number;
    const entry = entries?.find(value => value.slot === rawIndex);
    return { slot: number, name: entry?.invalidName ? translateMessage(locale, entry.name) : entry?.name ?? '', known: !!entry, occupied: !!entry && (entry.invalidName === true || entry.empty !== true && !!entry.name.trim()) };
  });
  const selected = slots.find(value => value.slot === slotNumber);
  const destination = (number: number) => t(locale, 'Slot de fichier {p0}', { p0: number });
  const verificationText = (level: ValetonResourceVerification) => t(locale, level === 'binary'
    ? 'Contenu binaire relu et comparé.' : level === 'ack-name-slot'
      ? 'Réception confirmée, nom et slot relus. Le contenu binaire n’a pas été relu.'
      : 'Vérification de l’envoi non confirmée.');
  const resultVerification = result ? verificationText(result.verified ? result.verificationLevel === 'binary' && result.contentVerified !== true ? 'ack-name-slot' : result.verificationLevel : 'none') : '';
  const userSuppliedBackup = currentPreview?.backupProvenance === 'user-supplied-original';

  useEffect(() => { setSlot(''); setPreview(null); setBackup(null); setBackupConfirmed(false); }, [address]);
  function invalidate() { setPreview(null); setError(''); if (!writeBlocked) setResult(null); }
  function perform<T>(label: string, action: () => Promise<T>, complete: (value: T) => void) {
    if (busy || pending.current) return;
    pending.current = true; setError('');
    void run(label, async () => {
      try { return await action(); }
      catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); throw cause; }
    }, complete).finally(() => { pending.current = false; });
  }
  function choose() {
    perform('Lecture du fichier NAM / IR / SnapTone', () => client.valetonBlePickResource(), value => {
      if (value) { setPicked(value); setName(value.suggestedName); setSlot(''); setBackup(null); setBackupConfirmed(false); invalidate(); }
    });
  }
  function chooseOriginal() {
    perform('Lecture du fichier original à conserver', () => client.valetonBlePickResource(), value => {
      if (!value) return;
      if (value.source.kind !== picked?.source.kind) { setError('Le fichier original doit être du même type que la ressource remplacée.'); return; }
      setBackup(value); setBackupConfirmed(false); setPreview(null);
    });
  }
  function prepare() {
    if (!picked || !connected || !validSlot || !validName || backup && !backupConfirmed || locked || writeBlocked) return;
    setPreview(null);
    perform('Vérification du slot et des presets dépendants', () => client.valetonBlePreviewResource({ fileId: picked.fileId, address, slot: slotNumber!, name,
      ...(backup && backupConfirmed ? { backupFileId: backup.fileId, backupOriginalConfirmed: true } : {}),
    }), setPreview);
  }
  function upload() {
    const value = currentPreview;
    if (!value || !value.allowed || value.occupied && !value.backupAvailable || !connected || locked || writeBlocked) return;
    if (Date.parse(value.expiresAt) <= Date.now()) { setPreview(null); setError('L’aperçu a expiré. Vérifiez à nouveau le slot avant l’envoi.'); return; }
    const dependents = value.dependentPresets.map(preset => `${String(preset.slot + 1).padStart(3, '0')} · ${preset.name}`).join(', ');
    confirm({ title: t(locale, 'Envoyer « {p0} » dans le slot de fichier {p1} ?', { p0: value.name, p1: value.displaySlot }),
      text: [
        `${value.device.name} · ${destination(value.displaySlot)}`,
        t(locale, 'Fichier source : {p0}. Empreinte SHA-256 : {p1}.', { p0: value.source.fileName, p1: value.source.sha256 }),
        value.occupied ? t(locale, 'Ressource remplacée : {p0}. Les presets qui utilisent ce slot changeront de son.', { p0: value.occupiedName || selected?.name || '—' }) : t(locale, 'Emplacement libre : aucune ressource existante à remplacer.'),
        t(locale, 'Presets dépendants : {p0}', { p0: dependents || t(locale, 'Aucun preset dépendant relevé.') }),
        t(locale, 'Rigs de la bibliothèque liés : {p0}', { p0: value.dependentLibraryRigs?.map(rig => rig.name).join(', ') || '0' }),
        ...(value.backupSource ? [t(locale, 'Original conservé : {p0}. Empreinte SHA-256 : {p1}.', { p0: value.backupSource.fileName, p1: value.backupSource.sha256 })] : []),
        ...(value.backupRestoreName ? [t(locale, 'Nom de restauration : {p0}', { p0: value.backupRestoreName })] : []),
        ...(value.backupProvenance === 'user-supplied-original' ? [t(locale, 'Sauvegarde fournie par vous, non téléchargée depuis le pédalier. Son identité repose sur votre confirmation.')] : []),
        t(locale, 'La copie locale conserve le fichier source. Une vérification du nom ne prouve pas l’identité du contenu binaire.'),
      ].join('\n\n'),
      confirmLabel: t(locale, 'Confirmer l’envoi du fichier'),
      action: () => {
        setPreview(null); setResult(null);
        perform('Envoi du fichier au GP-150 et vérification', async () => {
          try { return await client.valetonBleUploadResource({ previewId: value.id, confirmed: true, acknowledgementOccupied: value.occupied || value.dependentPresets.length > 0 || !!value.dependentLibraryRigs?.length }); }
          catch (cause) { onUncertain(); throw cause; }
        }, receipt => {
          setResult(receipt);
          if (receipt.recoveryRequired || !receipt.ok && !receipt.restored && receipt.writeStarted !== false) onUncertain();
          if (receipt.inventory && receipt.resources) onSynced(receipt.resources, receipt.inventory);
        });
      },
    });
  }

  return <section id="valeton-resource-upload" className="valeton-ble-test" aria-labelledby="valeton-resource-upload-title">
    <h3 id="valeton-resource-upload-title">{t(locale, 'Installer un fichier NAM / IR / SnapTone')}</h3>
    <p>{t(locale, 'Choisissez un fichier local, puis un slot de fichier. Les presets qui l’utilisent seront identifiés avant toute modification.')}</p>
    <button className="secondary" data-ble-resource-action="pick" disabled={locked || writeBlocked} onClick={choose}>{t(locale, 'Choisir un fichier .nam / .namb / .wav / .clo / .vtsi')}</button>
    {!connected && <p className="info-panel">{t(locale, 'Connectez et actualisez le GP-150 avant de choisir le slot de destination.')}</p>}
    {writeBlocked && <p className="error-panel">{t(locale, 'Un résultat Bluetooth reste incertain. Tout nouvel envoi est bloqué ; conservez les fichiers de récupération.')}</p>}
    {picked && <>
      <dl className="metadata-list"><dt>{t(locale, 'Fichier source')}</dt><dd>{picked.source.fileName}</dd><dt>{t(locale, 'Type')}</dt><dd>{picked.source.kind.toUpperCase()} · {picked.source.format}</dd>
        <dt>{t(locale, 'Taille')}</dt><dd>{picked.source.byteLength.toLocaleString(locale)} {t(locale, 'octets')}</dd><dt>{'SHA-256'}</dt><dd><code>{picked.source.sha256}</code></dd></dl>
      {picked.source.conversion && <p className="info-panel">{translateMessage(locale, picked.source.conversion)}</p>}
      <div className="valeton-ble-destination"><label className="field">{t(locale, 'Slot de fichier · choix obligatoire')}<select data-ble-resource-slot value={slot} size={6} disabled={locked || !connected || writeBlocked} onChange={event => { setSlot(event.target.value); setBackup(null); setBackupConfirmed(false); invalidate(); }}>
        <option value="">{t(locale, 'Choisissez un emplacement')}</option>
        {slots.map(entry => <option key={entry.slot} value={entry.slot}>{destination(entry.slot)} · {!entry.known ? t(locale, 'État non relevé') : entry.occupied ? entry.name : t(locale, 'Emplacement libre')}</option>)}
      </select><small>{t(locale, 'Ces slots de fichiers sont distincts des emplacements de presets.')}</small></label>
      <div><label className="field">{t(locale, 'Nom du fichier sur le GP-150')}<input data-ble-resource-name value={name} disabled={locked || writeBlocked} maxLength={120} onChange={event => { setName(event.target.value); invalidate(); }}/></label>
        <p className={validName ? 'small-text muted' : 'info-panel'}>{t(locale, '1 à {p0} caractères ASCII, sans accent, slash ni espace au début ou à la fin.', { p0: nameLimit })}</p>
        <p className="small-text muted">{t(locale, 'Un slot occupé sans copie récupérable est protégé. Choisissez un emplacement libre.')}</p>
        <button className="secondary" data-ble-resource-action="preview" disabled={locked || !connected || !validSlot || !validName || !!backup && !backupConfirmed || writeBlocked} onClick={prepare}>{t(locale, 'Vérifier le slot avant envoi')}</button>
      </div></div>
      {backup && <section className="info-panel" data-ble-resource-original>
        <h4>{t(locale, 'Fichier original à conserver pour ce slot')}</h4>
        <p>{backup.source.fileName}</p><code>{backup.source.sha256}</code>
        <p>{t(locale, 'Sauvegarde fournie par vous, non téléchargée depuis le pédalier. Son identité repose sur votre confirmation.')}</p>
        <label className="checkbox-line"><input data-ble-resource-original-confirm type="checkbox" checked={backupConfirmed} disabled={locked || writeBlocked} onChange={event => { setBackupConfirmed(event.target.checked); setPreview(null); }}/>{t(locale, 'Je confirme que ce fichier correspond au contenu actuel de cet emplacement.')}</label>
        <button className="secondary" disabled={locked || writeBlocked} onClick={chooseOriginal}>{t(locale, 'Choisir un autre fichier original')}</button>
      </section>}
    </>}
    {currentPreview && <section data-ble-resource-preview className={currentPreview.allowed ? 'info-panel' : 'error-panel'}>
      <h4>{destination(currentPreview.displaySlot)} · {currentPreview.name}</h4>
      <p>{currentPreview.occupied ? t(locale, 'Ressource remplacée : {p0}. Les presets qui utilisent ce slot changeront de son.', { p0: currentPreview.occupiedName || selected?.name || '—' }) : t(locale, 'Emplacement libre : aucune ressource existante à remplacer.')}</p>
      {currentPreview.occupied && <p>{currentPreview.backupAvailable ? t(locale, 'Une copie locale de la ressource précédente est disponible pour la restauration.') : t(locale, 'Aucune copie récupérable de la ressource précédente. Remplacement interdit.')}</p>}
      {currentPreview.occupied && !currentPreview.backupAvailable && <button className="secondary" data-ble-resource-action="original" disabled={locked || writeBlocked} onClick={chooseOriginal}>{t(locale, 'Choisir le fichier original actuellement installé')}</button>}
      {currentPreview.backupSource && <p>{t(locale, 'Original conservé : {p0}. Empreinte SHA-256 : {p1}.', { p0: currentPreview.backupSource.fileName, p1: currentPreview.backupSource.sha256 })}</p>}
      {currentPreview.backupRestoreName && <p>{t(locale, 'Nom de restauration : {p0}', { p0: currentPreview.backupRestoreName })}</p>}
      {userSuppliedBackup && <p>{t(locale, 'Sauvegarde fournie par vous, non téléchargée depuis le pédalier. Son identité repose sur votre confirmation.')}</p>}
      <strong>{t(locale, 'Presets dépendants : {p0}', { p0: currentPreview.dependentPresets.length })}</strong>
      {currentPreview.dependentPresets.length ? <ul>{currentPreview.dependentPresets.map(preset => <li key={preset.slot}>{t(locale, 'Preset {p0} · index {p1}', { p0: String(preset.slot + 1).padStart(3, '0'), p1: preset.slot })} · {preset.name}</li>)}</ul> : <p>{t(locale, 'Aucun preset dépendant relevé.')}</p>}
      {!!currentPreview.dependentLibraryRigs?.length && <><strong>{t(locale, 'Rigs de la bibliothèque liés : {p0}', { p0: currentPreview.dependentLibraryRigs.length })}</strong><ul>{currentPreview.dependentLibraryRigs.map(rig => <li key={rig.id}>{rig.name} · {rig.revision}{!rig.enabled && ` · ${t(locale, 'Bypass')}`}</li>)}</ul></>}
      {currentPreview.blockedReason && <p>{translateMessage(locale, currentPreview.blockedReason)}</p>}
      {!!currentPreview.warnings.length && <ul>{currentPreview.warnings.map((warning, index) => <li key={index}>{translateMessage(locale, warning)}</li>)}</ul>}
      <p>{t(locale, 'La copie locale conserve le fichier source. Une vérification du nom ne prouve pas l’identité du contenu binaire.')}</p>
      <button className="primary" data-ble-resource-action="upload" disabled={locked || !connected || !currentPreview.allowed || currentPreview.occupied && !currentPreview.backupAvailable || writeBlocked} onClick={upload}>{t(locale, 'Envoyer ce fichier au GP-150')}</button>
    </section>}
    {error && <p className="error-panel" role="alert">{translateMessage(locale, error)}</p>}
    {result && <section data-ble-resource-result className={result.ok ? 'info-panel' : 'error-panel'} role="status">
      <h4>{result.uploaded ? t(locale, 'Fichier envoyé') : result.restored ? t(locale, 'Envoi échoué · ressource précédente restaurée') : t(locale, 'Envoi non confirmé')}</h4>
      <p>{resultVerification}</p>{translateMessage(locale, result.message) !== resultVerification && <p>{translateMessage(locale, result.message)}</p>}
      {!!result.warnings?.length && <ul>{result.warnings.map((warning, index) => <li key={index}>{translateMessage(locale, warning)}</li>)}</ul>}
      <dl>{result.sourcePath && <><dt>{t(locale, 'Copie locale du fichier source envoyé')}</dt><dd>{result.sourcePath}</dd></>}
        {result.backupPath && <><dt>{t(locale, 'Dossier de sauvegarde et de récupération')}</dt><dd>{result.backupPath}</dd></>}
        {result.reportPath && <><dt>{t(locale, 'Rapport de vérification')}</dt><dd>{result.reportPath}</dd></>}
        {result.pendingPath && <><dt>{t(locale, 'Dossier de récupération')}</dt><dd>{result.pendingPath}</dd></>}</dl>
    </section>}
  </section>;
}
