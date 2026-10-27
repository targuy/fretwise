import { useEffect, useRef, useState } from 'react';
import { client } from './client';
import type { Locale, Rig, ToneResource, ValetonBleInventory, ValetonBleScanResult, ValetonBleTestResult, ValetonBleSaveResult } from './domain';
import { t, translateMessage } from './i18n';
import { ValetonResourceUploadPanel } from './ValetonResourceUploadPanel';
import { ValetonResourceDeletePanel } from './ValetonResourceDeletePanel';

interface Props {
  locale: Locale;
  busy: boolean;
  rig: Rig;
  testIssue?: string;
  initialInventory?: ValetonBleInventory;
  section?: 'all' | 'connection' | 'content' | 'transfer';
  onSynced: (resources: ToneResource[], inventory: ValetonBleInventory) => void;
  run: <T>(label: string, action: () => Promise<T>, complete?: (result: T) => void) => Promise<void>;
  guard: (action: () => void) => void;
  confirm: (value: { title: string; text: string; confirmLabel: string; action: () => void }) => void;
  onOpen: (rig: Rig) => Promise<void>;
}

/** A persisted inventory is useful offline, but only a fresh device read enables transfers. */
export function ValetonBluetoothPanel({ locale, busy, rig, testIssue, initialInventory, section = 'all', onSynced, run, guard, confirm, onOpen }: Props) {
  const [scan, setScan] = useState<ValetonBleScanResult | null>(null);
  const [address, setAddress] = useState('');
  const [inventory, setInventory] = useState<ValetonBleInventory | null>(null);
  const [freshInventory, setFreshInventory] = useState(false);
  const [slot, setSlot] = useState('');
  const [result, setResult] = useState<ValetonBleTestResult | null>(null);
  const [saveResult, setSaveResult] = useState<ValetonBleSaveResult | null>(null);
  const [nameDraft, setNameDraft] = useState<{ rigId: string; sourceName: string; value: string } | null>(null);
  const [error, setError] = useState('');
  const [resourceWriteUncertain, setResourceWriteUncertain] = useState(false);
  const pending = useRef(false);
  const locked = busy || pending.current;
  const currentInventory = inventory?.device.id === address ? inventory : null;
  const selectedPreset = currentInventory?.presets.find(preset => String(preset.slot) === slot);
  const validSlot = selectedPreset && Number.isInteger(selectedPreset.slot) && selectedPreset.slot >= 0 && selectedPreset.slot <= 199;
  const restorationUncertain = resourceWriteUncertain || !!result && (!result.restored || result.recoveryRequired === true) ||
    !!saveResult && (saveResult.recoveryRequired === true || (!(saveResult.saved && saveResult.verified) && !saveResult.restored));
  const saveName = nameDraft?.rigId === rig.id && nameDraft.sourceName === rig.name ? nameDraft.value : rig.name;
  const validName = /^[\x20-\x7e]{1,8}$/.test(saveName) && saveName.trim() === saveName && !!saveName.trim();
  const presetLocation = (index: number) => t(locale, 'Preset {p0} · index {p1}', { p0: String(index + 1).padStart(3, '0'), p1: index });
  const selectedLocation = selectedPreset ? presetLocation(selectedPreset.slot) : t(locale, 'Choisissez un emplacement');
  const showConnection = section === 'all' || section === 'connection';
  const showContent = section === 'all' || section === 'content';
  const showTransfer = section === 'all' || section === 'transfer';
  useEffect(() => {
    if (initialInventory && !inventory && !scan && !pending.current) {
      setInventory(initialInventory); setAddress(initialInventory.device.id);
      setScan({ devices: [initialInventory.device] }); setFreshInventory(false); setSlot('');
    }
  }, [initialInventory, inventory, scan]);

  function clearCompletedResults() {
    if (!restorationUncertain) { setResult(null); setSaveResult(null); }
  }
  function syncWriteInventory(value: Pick<ValetonBleTestResult, 'inventory' | 'resources'>) {
    if (value.inventory && value.resources) {
      setInventory(value.inventory); onSynced(value.resources, value.inventory);
    }
  }

  function perform<T>(label: string, action: () => Promise<T>, complete: (value: T) => void) {
    if (pending.current || busy) return;
    pending.current = true; setError('');
    void run(label, async () => {
      try { return await action(); }
      catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); throw cause; }
    }, complete).finally(() => { pending.current = false; });
  }

  function scanDevices() {
    clearCompletedResults();
    setInventory(null); setSlot(''); setFreshInventory(false);
    perform('Recherche Bluetooth GP-150', () => client.valetonBleScan(), value => {
      setScan(value); setAddress(value.devices.some(device => device.id === address) ? address : value.devices[0]?.id ?? '');
    });
  }
  function readInventory() {
    setSlot(''); setFreshInventory(false);
    clearCompletedResults();
    perform('Lecture des presets et fichiers GP-150', () => client.valetonBleInventory(address), value => {
      const { resources, sync, ...snapshot } = value;
      setInventory(snapshot); setFreshInventory(true); setSlot('');
      onSynced(resources, snapshot);
    });
  }
  function readPreset() {
    if (!freshInventory || !validSlot || !selectedPreset) return;
    const selectedAddress = address, selectedSlot = selectedPreset.slot;
    guard(() => perform('Lecture du preset GP-150', async () => {
      const value = await client.valetonBleReadPreset(selectedAddress, selectedSlot);
      syncWriteInventory(value);
      await onOpen(value.rig);
      return value;
    }, () => {}));
  }
  function testRig() {
    if (!freshInventory || !validSlot || !selectedPreset || testIssue || locked || restorationUncertain) return;
    const selectedAddress = address, selectedSlot = selectedPreset.slot, submittedRig = structuredClone(rig);
    confirm({ title: t(locale, 'Tester puis restaurer le slot {p0} ?', { p0: presetLocation(selectedSlot) }),
      text: t(locale, 'Appareil : {p0}. Slot : {p1} · {p2}. Rig testé : {p3}. Le preset existant sera sauvegardé sur cet ordinateur, remplacé temporairement, relu puis restauré et vérifié. Enregistrez les modifications en cours sur le GP-150. Gardez-le allumé et à portée pendant toute l’opération.', {
        p0: currentInventory!.device.name, p1: presetLocation(selectedSlot), p2: selectedPreset.name, p3: submittedRig.name,
      }),
      confirmLabel: t(locale, 'Sauvegarder, tester et restaurer'),
      action: () => {
        setResult(null); setSaveResult(null);
        perform('Test GP-150 : sauvegarde, envoi, relecture et restauration',
          () => client.valetonBleTestRig(selectedAddress, selectedSlot, submittedRig, true), value => { setResult(value); syncWriteInventory(value); });
      },
    });
  }
  function saveToDevice() {
    if (!freshInventory || !validSlot || !selectedPreset || !validName || testIssue || locked || restorationUncertain) return;
    const selectedAddress = address, selectedSlot = selectedPreset.slot, submittedRig = structuredClone(rig), submittedName = saveName;
    confirm({ title: t(locale, 'Enregistrer « {p0} » dans le slot {p1} ?', { p0: submittedName, p1: presetLocation(selectedSlot) }),
      text: t(locale, 'Appareil : {p0}. Slot : {p1}. Preset remplacé : {p2}. Nouveau preset : {p3}. Le preset remplacé et les modifications en cours seront conservés sur cet ordinateur. Ces modifications ne seront pas enregistrées sur le pédalier ; le chargement du nouveau rig les remplacera. Après vérification, le nouveau rig restera enregistré et sélectionné sur le GP-150. Gardez-le allumé et à portée.', {
        p0: currentInventory!.device.name, p1: presetLocation(selectedSlot), p2: selectedPreset.name || t(locale, 'Emplacement vide'), p3: submittedName,
      }),
      confirmLabel: t(locale, 'Sauvegarder l’ancien preset et enregistrer'),
      action: () => {
        setResult(null); setSaveResult(null);
        perform('Enregistrement GP-150 : sauvegarde, envoi et vérification',
          () => client.valetonBleSaveRig(selectedAddress, selectedSlot, submittedRig, submittedName, true), value => {
            setSaveResult(value);
            syncWriteInventory(value);
            if (value.saved && value.verified) {
              setInventory(previous => previous?.device.id === selectedAddress ? { ...previous,
                presets: previous.presets.map(preset => preset.slot === value.slot ? { ...preset, name: value.name, empty: false } : preset),
              } : previous);
              setSlot(String(value.slot));
            }
          });
      },
    });
  }
  const resourceList = (title: string, entries: ValetonBleInventory['nams'], kind: 'nam' | 'ir' | 'snaptone') => {
    const showRigSlots = kind === 'nam';
    const named = entries.filter(entry => !entry.empty && entry.name.trim() &&
      !(kind !== 'ir' && entry.slot === 0 && entry.name.trim().toLowerCase() === 'none'));
    return <details className="valeton-ble-list" data-ble-inventory-kind={kind} open>
      <summary>{title} · {named.length}</summary>
      <p className="small-text muted">{t(locale, 'Index lu : numéro renvoyé par le pédalier, sans conversion automatique en emplacement de rig.')}</p>
      {named.length ? <ol>{named.map(entry => <li key={entry.slot} data-ble-index={entry.slot}>
        <span>{t(locale, 'Index lu')} {entry.slot}</span><div><strong>{entry.invalidName ? translateMessage(locale, entry.name) : entry.name}</strong>
          {showRigSlots && entry.rigSlot !== undefined && <small>{t(locale, 'Slot NAM utilisable dans les rigs : {p0}', { p0: entry.rigSlot })}</small>}
        </div></li>)}</ol> : <p className="muted">{t(locale, 'Aucun fichier relevé.')}</p>}
    </details>;
  };
  return <section id="valeton-bluetooth" className="valeton-bluetooth" aria-labelledby="valeton-bluetooth-title">
    <div hidden={!showConnection}>
    <div className="page-heading"><div><span className="eyebrow">{t(locale, 'CONNEXION DIRECTE · EXPÉRIMENTAL')}</span>
      <h2 id="valeton-bluetooth-title">{t(locale, 'GP-150 Bluetooth')}</h2>
      <p>{t(locale, 'Détectez le GP-150, consultez ses presets et fichiers, puis enregistrez votre rig ou lancez un test temporaire.')}</p>
    </div><button className="secondary" data-ble-action="scan" disabled={locked} onClick={scanDevices}>{t(locale, 'Rechercher le GP-150')}</button></div>
    <p className="small-text muted">{t(locale, 'Activez le Bluetooth du GP-150. Fermez les autres applications connectées au pédalier.')}</p>
    {scan && !scan.devices.length && <p className="info-panel" role="status">{t(locale, 'Aucun GP-150 détecté. Vérifiez son Bluetooth et rapprochez-le de cet ordinateur.')}</p>}
    {!!scan?.devices.length && <div className="valeton-ble-controls">
      <label className="field">{t(locale, 'Appareil détecté')}<select data-ble-device value={address} disabled={locked} onChange={event => { setAddress(event.target.value); setInventory(null); setSlot(''); setFreshInventory(false); clearCompletedResults(); setError(''); }}>
        {scan.devices.map(device => <option key={device.id} value={device.id}>{device.name} · {device.id}</option>)}
      </select></label>
      <button className="primary" data-ble-action="inventory" disabled={locked || !address} onClick={readInventory}>{t(locale, 'Connecter et actualiser les presets et fichiers')}</button>
    </div>}
    </div>
    {!currentInventory && !showConnection && <p className="info-panel">{t(locale, 'Connecter et actualiser les presets et fichiers')}</p>}
    {currentInventory && <>
      <p className="info-panel">{t(locale, 'Inventaire lu sur {p0}. Les noms relevés ne déterminent pas le rôle sonore des captures.', { p0: currentInventory.device.name })}</p>
      {!freshInventory && <p className="info-panel" data-ble-offline>{t(locale, 'Dernier inventaire mémorisé. Reconnectez le GP-150 avant toute lecture ou tout envoi.')}</p>}
      {currentInventory.observedAt && <p className="small-text muted">{t(locale, 'Dernier relevé : {p0}', { p0: new Date(currentInventory.observedAt).toLocaleString(locale) })}</p>}
      {currentInventory.device.firmware && <p className="small-text muted">{t(locale, 'Firmware : {p0}', { p0: currentInventory.device.firmware })}</p>}
      {!!currentInventory.warnings?.length && <ul className="info-panel">{currentInventory.warnings.map((warning, index) => <li key={index}>{translateMessage(locale, warning)}</li>)}</ul>}
      <section className="valeton-ble-test" data-ble-save-panel hidden={!showContent && !showTransfer}><h3>{t(locale, showTransfer ? 'Enregistrer sur le GP-150' : 'Lire et ouvrir dans l’éditeur')}</h3>
        <div hidden={!showTransfer}>
          <p><strong>{rig.name}</strong> · {selectedLocation}</p>
          <p>{t(locale, 'Le nouveau preset restera enregistré et sélectionné sur le pédalier. Le preset remplacé sera conservé dans une sauvegarde locale.')}</p>
        </div>
        <div className="valeton-ble-destination" style={!showTransfer ? { gridTemplateColumns: '1fr' } : undefined}><div className="valeton-ble-presets">
          <label className="field">{t(locale, showTransfer ? 'Emplacement à remplacer · choix obligatoire' : 'Choisissez un emplacement')}<select data-ble-slot size={7} disabled={locked || !freshInventory} value={slot} onChange={event => { setSlot(event.target.value); clearCompletedResults(); }}>
            <option value="">{t(locale, 'Choisissez un emplacement')}</option>
            {currentInventory.presets.map(preset => <option key={preset.slot} value={preset.slot}>{presetLocation(preset.slot)} · {preset.name || t(locale, 'Emplacement vide')}</option>)}
          </select></label>
          <p className="small-text muted">{t(locale, 'Le preset 001 du pédalier correspond à l’index 0. Aucun emplacement n’est choisi automatiquement.')}</p>
          {selectedPreset && <p data-ble-selected-preset><strong>{selectedLocation}</strong> · {selectedPreset.name || t(locale, 'Emplacement vide')}</p>}
        </div><div hidden={!showTransfer}>
        <label className="field">{t(locale, 'Nom du preset sur le GP-150')}<input data-ble-save-name value={saveName} disabled={locked} maxLength={120}
          aria-invalid={!validName} aria-describedby="valeton-ble-name-help" onChange={event => setNameDraft({ rigId: rig.id, sourceName: rig.name, value: event.target.value })}/></label>
        <p id="valeton-ble-name-help" className={validName ? 'small-text muted' : 'info-panel'}>{t(locale, 'Choisissez 1 à 8 caractères ASCII, sans accent ni espace au début ou à la fin. Le nom de la bibliothèque reste inchangé.')}</p>
        {testIssue && <p className="info-panel">{translateMessage(locale, testIssue)}</p>}
        <button className="primary" data-ble-action="save" disabled={locked || !freshInventory || !validSlot || !validName || !!testIssue || restorationUncertain} onClick={saveToDevice}>{t(locale, 'Enregistrer sur le GP-150')}</button>
        </div></div>
        <button className="secondary" data-ble-action="read" disabled={locked || !freshInventory || !validSlot} onClick={readPreset}>{t(locale, 'Lire et ouvrir dans l’éditeur')}</button>
        <p className="small-text muted">{t(locale, 'La lecture crée une copie éditable. Enregistrez-la pour la conserver dans votre bibliothèque.')}</p>
      </section>
      <section className="valeton-ble-test" hidden={!showTransfer}><h3>{t(locale, 'Tester temporairement puis restaurer')}</h3>
        <p><strong>{rig.name}</strong> · {selectedLocation}</p>
        <p>{t(locale, 'Ce test remplace temporairement le slot sélectionné. Il conserve une sauvegarde locale et restaure le preset d’origine après relecture. Le rig testé ne reste pas installé.')}</p>
        <p className="small-text muted">{t(locale, 'Nom temporaire sur le pédalier : RSTEST. Le nom du rig dans votre bibliothèque reste inchangé.')}</p>
        {testIssue && <p className="info-panel">{translateMessage(locale, testIssue)}</p>}
        <button className="secondary" data-ble-action="test" disabled={locked || !freshInventory || !validSlot || !!testIssue || restorationUncertain} onClick={testRig}>{t(locale, 'Préparer le test avec restauration')}</button>
      </section>
      <div hidden={!showContent}><div className="valeton-ble-inventory">{resourceList(t(locale, 'Fichiers NAM'), currentInventory.nams, 'nam')}{resourceList(t(locale, 'Fichiers IR'), currentInventory.irs, 'ir')}{!!currentInventory.snaptones?.length && resourceList('SnapTone', currentInventory.snaptones, 'snaptone')}</div></div>
    </>}
    <div hidden={!showContent}>
    <ValetonResourceUploadPanel locale={locale} busy={locked} address={address} inventory={currentInventory}
      connected={freshInventory} writeBlocked={restorationUncertain} run={run} confirm={confirm}
      onUncertain={() => setResourceWriteUncertain(true)} onSynced={(resources, snapshot) => { setInventory(snapshot); onSynced(resources, snapshot); }}/>
    <ValetonResourceDeletePanel locale={locale} busy={locked} address={address} inventory={currentInventory}
      connected={freshInventory} writeBlocked={restorationUncertain} run={run} confirm={confirm}
      onUncertain={() => setResourceWriteUncertain(true)} onInventoryStale={() => setFreshInventory(false)}
      onSynced={(resources, snapshot) => { setInventory(snapshot); onSynced(resources, snapshot); }}/>
    </div>
    {error && <p className="error-panel" role="alert">{translateMessage(locale, error)}</p>}
    {saveResult && <section data-ble-save-result hidden={!showTransfer && !restorationUncertain} className={saveResult.ok ? 'info-panel' : 'error-panel'} role="status">
      <h3>{saveResult.saved && saveResult.verified ? t(locale, 'Preset enregistré · mémoire vérifiée') : saveResult.restored ? t(locale, 'Enregistrement échoué · preset d’origine restauré') : t(locale, 'Enregistrement non confirmé')}</h3>
      {saveResult.saved && saveResult.verified && <p>{t(locale, '« {p0} » reste enregistré et sélectionné dans le slot {p1}.', { p0: saveResult.name, p1: presetLocation(saveResult.slot) })}</p>}
      {saveResult.selectedEditBufferMatchesStored === false && <p>{t(locale, 'Le preset enregistré correspond exactement au rig envoyé. Après chargement, les données du preset courant diffèrent de cette copie. Cet écart est conservé dans le rapport ; son effet sur le son n’a pas été vérifié.')}</p>}
      {saveResult.restored && <p>{t(locale, 'Le preset d’origine a été restauré et relu. Le nouveau rig n’est pas resté enregistré.')}</p>}
      {saveResult.restoredSelectionEditBufferMatchesStored === false && <p>{t(locale, 'La version enregistrée du preset d’origine est restaurée. Les données du preset courant diffèrent après chargement ; le rapport conserve cet écart.')}</p>}
      {saveResult.initialModified && <p>{t(locale, 'Les modifications précédentes sont conservées sur cet ordinateur. Elles n’ont pas été enregistrées sur le pédalier.')}</p>}
      {saveResult.recoveryRequired && <p>{t(locale, 'La vérification ou la finalisation du compte rendu exige un contrôle. Les enregistrements et tests restent bloqués. Conservez les fichiers de récupération.')}</p>}
      {!saveResult.restored && !(saveResult.saved && saveResult.verified) && <p>{t(locale, 'Ne relancez pas l’envoi. Vérifiez le pédalier et conservez la sauvegarde ci-dessous pour restaurer le slot.')}</p>}
      <p>{translateMessage(locale, saveResult.message)}</p>
      {!!saveResult.warnings?.length && <ul>{saveResult.warnings.map((warning, index) => <li key={index}>{translateMessage(locale, warning)}</li>)}</ul>}
      <dl><dt>{t(locale, 'Sauvegarde du preset d’origine')}</dt><dd>{saveResult.backupPath || t(locale, 'Non disponible')}</dd>
        {saveResult.initialModified && saveResult.initialPath && <><dt>{t(locale, 'Copie des modifications précédentes')}</dt><dd>{saveResult.initialPath}</dd></>}
        {saveResult.selectedEditBufferPath && <><dt>{t(locale, 'Copie du preset courant après chargement')}</dt><dd>{saveResult.selectedEditBufferPath}</dd></>}
        {saveResult.restoredSelectionEditBufferPath && <><dt>{t(locale, 'Copie du preset courant après restauration')}</dt><dd>{saveResult.restoredSelectionEditBufferPath}</dd></>}
        {saveResult.reportPath && <><dt>{t(locale, 'Rapport de vérification')}</dt><dd>{saveResult.reportPath}</dd></>}
        {saveResult.pendingPath && <><dt>{t(locale, 'Dossier de récupération')}</dt><dd>{saveResult.pendingPath}</dd></>}
      </dl>
    </section>}
    {result && <section data-ble-result hidden={!showTransfer && !restorationUncertain} className={result.restored && result.ok ? 'info-panel' : 'error-panel'} role="status">
      <h3>{result.restored ? t(locale, 'Restauration vérifiée') : t(locale, 'Restauration non confirmée')}</h3>
      <p>{result.verified ? t(locale, 'Le rig envoyé correspond à la relecture.') : t(locale, 'La conformité du rig envoyé n’a pas été confirmée.')}</p>
      {!result.restored && <p>{t(locale, 'Ne relancez pas l’envoi. Vérifiez le pédalier et conservez la sauvegarde ci-dessous pour restaurer le slot.')}</p>}
      {result.restored && result.recoveryRequired && <p>{t(locale, 'Le preset a été restauré, mais la finalisation du compte rendu a échoué. Les nouveaux tests restent bloqués. Conservez la sauvegarde et le dossier de récupération.')}</p>}
      <p>{translateMessage(locale, result.message)}</p>
      {!!result.warnings?.length && <ul>{result.warnings.map((warning, index) => <li key={index}>{translateMessage(locale, warning)}</li>)}</ul>}
      <dl><dt>{t(locale, 'Sauvegarde du preset d’origine')}</dt><dd>{result.backupPath || t(locale, 'Non disponible')}</dd>
        {result.reportPath && <><dt>{t(locale, 'Rapport de vérification')}</dt><dd>{result.reportPath}</dd></>}
        {result.pendingPath && <><dt>{t(locale, 'Dossier de récupération')}</dt><dd>{result.pendingPath}</dd></>}
      </dl>
    </section>}
  </section>;
}
