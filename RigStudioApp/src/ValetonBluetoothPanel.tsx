import { useRef, useState } from 'react';
import { client } from './client';
import type { Locale, Rig, ValetonBleInventory, ValetonBleScanResult, ValetonBleTestResult } from './domain';
import { t, translateMessage } from './i18n';

interface Props {
  locale: Locale;
  busy: boolean;
  rig: Rig;
  testIssue?: string;
  run: <T>(label: string, action: () => Promise<T>, complete?: (result: T) => void) => Promise<void>;
  guard: (action: () => void) => void;
  confirm: (value: { title: string; text: string; confirmLabel: string; action: () => void }) => void;
  onOpen: (rig: Rig) => Promise<void>;
}

/** Observations stay separate from declared installations; a test always restores the source slot. */
export function ValetonBluetoothPanel({ locale, busy, rig, testIssue, run, guard, confirm, onOpen }: Props) {
  const [scan, setScan] = useState<ValetonBleScanResult | null>(null);
  const [address, setAddress] = useState('');
  const [inventory, setInventory] = useState<ValetonBleInventory | null>(null);
  const [slot, setSlot] = useState('');
  const [result, setResult] = useState<ValetonBleTestResult | null>(null);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const locked = busy || pending.current;
  const currentInventory = inventory?.device.id === address ? inventory : null;
  const selectedPreset = currentInventory?.presets.find(preset => String(preset.slot) === slot);
  const validSlot = selectedPreset && Number.isInteger(selectedPreset.slot) && selectedPreset.slot >= 0 && selectedPreset.slot <= 199;
  const restorationUncertain = !!result && (!result.restored || result.recoveryRequired === true);

  function perform<T>(label: string, action: () => Promise<T>, complete: (value: T) => void) {
    if (pending.current || busy) return;
    pending.current = true; setError('');
    void run(label, async () => {
      try { return await action(); }
      catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); throw cause; }
    }, complete).finally(() => { pending.current = false; });
  }

  function scanDevices() {
    if (!restorationUncertain) setResult(null);
    setInventory(null); setSlot('');
    perform('Recherche Bluetooth GP-150', () => client.valetonBleScan(), value => {
      setScan(value); setAddress(value.devices.some(device => device.id === address) ? address : value.devices[0]?.id ?? '');
    });
  }
  function readInventory() {
    setInventory(null); setSlot('');
    if (!restorationUncertain) setResult(null);
    perform('Lecture des presets et fichiers GP-150', () => client.valetonBleInventory(address), value => {
      setInventory(value); setSlot(String(value.presets[0]?.slot ?? ''));
    });
  }
  function readPreset() {
    if (!validSlot || !selectedPreset) return;
    const selectedAddress = address, selectedSlot = selectedPreset.slot;
    guard(() => perform('Lecture du preset GP-150', async () => {
      const value = await client.valetonBleReadPreset(selectedAddress, selectedSlot);
      await onOpen(value.rig);
      return value;
    }, () => {}));
  }
  function testRig() {
    if (!validSlot || !selectedPreset || testIssue || locked || restorationUncertain) return;
    const selectedAddress = address, selectedSlot = selectedPreset.slot, submittedRig = structuredClone(rig);
    confirm({ title: t(locale, 'Tester puis restaurer le slot {p0} ?', { p0: selectedSlot }),
      text: t(locale, 'Appareil : {p0}. Slot : {p1} · {p2}. Rig testé : {p3}. Le preset existant sera sauvegardé sur cet ordinateur, remplacé temporairement, relu puis restauré et vérifié. Enregistrez les modifications en cours sur le GP-150. Gardez-le allumé et à portée pendant toute l’opération.', {
        p0: currentInventory!.device.name, p1: selectedSlot, p2: selectedPreset.name, p3: submittedRig.name,
      }),
      confirmLabel: t(locale, 'Sauvegarder, tester et restaurer'),
      action: () => {
        setResult(null);
        perform('Test GP-150 : sauvegarde, envoi, relecture et restauration',
          () => client.valetonBleTestRig(selectedAddress, selectedSlot, submittedRig, true), setResult);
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
        <span>{t(locale, 'Index lu')} {entry.slot}</span><div><strong>{entry.name}</strong>
          {showRigSlots && entry.rigSlot !== undefined && <small>{t(locale, 'Slot NAM utilisable dans les rigs : {p0}', { p0: entry.rigSlot })}</small>}
        </div></li>)}</ol> : <p className="muted">{t(locale, 'Aucun fichier relevé.')}</p>}
    </details>;
  };
  return <section className="valeton-bluetooth" aria-labelledby="valeton-bluetooth-title">
    <div className="page-heading"><div><span className="eyebrow">{t(locale, 'CONNEXION DIRECTE · EXPÉRIMENTAL')}</span>
      <h2 id="valeton-bluetooth-title">{t(locale, 'GP-150 Bluetooth')}</h2>
      <p>{t(locale, 'Détectez le GP-150, consultez ses presets et ses fichiers, puis testez un rig avec restauration du slot.')}</p>
    </div><button className="secondary" data-ble-action="scan" disabled={locked} onClick={scanDevices}>{t(locale, 'Rechercher le GP-150')}</button></div>
    <p className="small-text muted">{t(locale, 'Activez le Bluetooth du GP-150. Fermez les autres applications connectées au pédalier.')}</p>
    {scan && !scan.devices.length && <p className="info-panel" role="status">{t(locale, 'Aucun GP-150 détecté. Vérifiez son Bluetooth et rapprochez-le de cet ordinateur.')}</p>}
    {!!scan?.devices.length && <div className="valeton-ble-controls">
      <label className="field">{t(locale, 'Appareil détecté')}<select data-ble-device value={address} disabled={locked} onChange={event => { setAddress(event.target.value); setInventory(null); setSlot(''); if (!restorationUncertain) setResult(null); setError(''); }}>
        {scan.devices.map(device => <option key={device.id} value={device.id}>{device.name} · {device.id}</option>)}
      </select></label>
      <button className="primary" data-ble-action="inventory" disabled={locked || !address} onClick={readInventory}>{t(locale, 'Lire les presets et NAM / IR')}</button>
    </div>}
    {currentInventory && <>
      <p className="info-panel">{t(locale, 'Inventaire lu sur {p0}. Les noms relevés ne déterminent pas le rôle sonore des captures.', { p0: currentInventory.device.name })}</p>
      {currentInventory.device.firmware && <p className="small-text muted">{t(locale, 'Firmware : {p0}', { p0: currentInventory.device.firmware })}</p>}
      {!!currentInventory.warnings?.length && <ul className="info-panel">{currentInventory.warnings.map((warning, index) => <li key={index}>{translateMessage(locale, warning)}</li>)}</ul>}
      <div className="valeton-ble-inventory">
        <section className="valeton-ble-presets"><h3>{t(locale, 'Presets GP-150')} · {currentInventory.presets.length}</h3>
          <label className="field">{t(locale, 'Slot de preset · 0 à 199')}<select data-ble-slot disabled={locked} value={slot} onChange={event => { setSlot(event.target.value); if (!restorationUncertain) setResult(null); }}>
            {!currentInventory.presets.length && <option value="">{t(locale, 'Aucun preset relevé.')}</option>}
            {currentInventory.presets.map(preset => <option key={preset.slot} value={preset.slot}>{preset.slot} · {preset.name || t(locale, 'Emplacement vide')}</option>)}
          </select></label>
          <button className="secondary" data-ble-action="read" disabled={locked || !validSlot} onClick={readPreset}>{t(locale, 'Lire et ouvrir dans l’éditeur')}</button>
          <p className="small-text muted">{t(locale, 'La lecture crée une copie éditable. Enregistrez-la pour la conserver dans votre bibliothèque.')}</p>
        </section>
        <div>{resourceList(t(locale, 'Fichiers NAM'), currentInventory.nams, 'nam')}{resourceList(t(locale, 'Fichiers IR'), currentInventory.irs, 'ir')}{!!currentInventory.snaptones?.length && resourceList('SnapTone', currentInventory.snaptones, 'snaptone')}</div>
      </div>
      <section className="valeton-ble-test"><h3>{t(locale, 'Tester le rig ouvert sur le GP-150')}</h3>
        <p><strong>{rig.name}</strong> · {t(locale, 'Slot sélectionné : {p0}', { p0: selectedPreset?.slot ?? '—' })}</p>
        <p>{t(locale, 'Ce test remplace temporairement le slot sélectionné. Il conserve une sauvegarde locale et restaure le preset d’origine après relecture. Le rig testé ne reste pas installé.')}</p>
        <p className="small-text muted">{t(locale, 'Nom temporaire sur le pédalier : RSTEST. Le nom du rig dans votre bibliothèque reste inchangé.')}</p>
        {testIssue && <p className="info-panel">{translateMessage(locale, testIssue)}</p>}
        <button className="primary" data-ble-action="test" disabled={locked || !validSlot || !!testIssue || restorationUncertain} onClick={testRig}>{t(locale, 'Préparer le test avec restauration')}</button>
      </section>
    </>}
    {error && <p className="error-panel" role="alert">{translateMessage(locale, error)}</p>}
    {result && <section data-ble-result className={result.restored && result.ok ? 'info-panel' : 'error-panel'} role="status">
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
