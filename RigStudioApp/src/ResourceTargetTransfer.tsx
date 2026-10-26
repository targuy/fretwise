import { useEffect, useRef, useState } from 'react';
import type { Locale } from './domain';
import type { ResourceTargetPreview, ResourceTargetReceipt, ResourceTransferTarget } from './resource-transfer-domain';
import { t, translateMessage } from './i18n';
import './resource-target-transfer.css';

export interface ResourceTargetTransferProps {
  locale: Locale;
  resourceId: string;
  resourceName: string;
  kind: string;
  initialTarget?: ResourceTransferTarget;
  allowedTargets?: ResourceTransferTarget[];
  disabled?: boolean;
  preview: (target: ResourceTransferTarget, resourceId: string, name: string) => Promise<ResourceTargetPreview>;
  apply: (target: ResourceTransferTarget, previewId: string) => Promise<ResourceTargetReceipt>;
  recover?: (target: ResourceTransferTarget, resourceId: string) => Promise<ResourceTargetReceipt>;
  onTransferred?: (receipt: ResourceTargetReceipt) => void;
  onBusyChange?: (busy: boolean) => void;
}

const TARGETS: ResourceTransferTarget[] = ['headrush', 'tone3000'];

function suggestedName(value: string): string {
  return value.replace(/\.nam$/i, '').replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '-').trim().slice(0, 160);
}

/** Transfer one retained NAM. A receipt records a verified destination, not audio qualification. */
export function ResourceTargetTransfer({
  locale, resourceId, resourceName, kind, initialTarget = 'headrush', allowedTargets = TARGETS,
  disabled = false, preview: createPreview, apply, recover, onTransferred, onBusyChange,
}: ResourceTargetTransferProps) {
  const targets = TARGETS.filter(value => allowedTargets.includes(value));
  const firstTarget = targets.includes(initialTarget) ? initialTarget : targets[0] ?? 'headrush';
  const [target, setTarget] = useState<ResourceTransferTarget>(firstTarget);
  const [name, setName] = useState(() => suggestedName(resourceName));
  const [preview, setPreview] = useState<ResourceTargetPreview>();
  const [receipt, setReceipt] = useState<ResourceTargetReceipt>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'' | 'preview' | 'apply' | 'recover'>('');
  const [now, setNow] = useState(Date.now);
  const sequence = useRef(0);
  const pending = useRef(false);
  const locked = disabled || !!busy;
  const permitted = kind === 'nam' && targets.includes(target);
  const validName = name.length > 0 && name.length <= 160 && name === name.trim() &&
    !/[<>:"/\\|?*\x00-\x1f\x7f]/.test(name);
  const expires = preview ? Date.parse(preview.expiresAt) : NaN;
  const expired = !!preview && (!Number.isFinite(expires) || expires <= now);
  const currentPreview = preview?.target === target && preview.name === name && !expired ? preview : undefined;

  useEffect(() => {
    sequence.current++;
    setTarget(firstTarget); setName(suggestedName(resourceName)); setPreview(undefined);
    setReceipt(undefined); setError('');
    return () => { sequence.current++; };
    // Resource identity owns the form. A library refresh must preserve an edited destination name.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resourceId]);
  useEffect(() => {
    if (!targets.includes(target)) { sequence.current++; setTarget(firstTarget); setPreview(undefined); }
  }, [firstTarget, target, targets.join(',')]);
  useEffect(() => {
    if (!preview) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [preview]);

  function invalidate() {
    sequence.current++; setPreview(undefined); setReceipt(undefined); setError('');
  }
  async function prepare() {
    if (pending.current || locked || !permitted || !validName) return;
    pending.current = true;
    onBusyChange?.(true);
    const current = ++sequence.current;
    setBusy('preview'); setError(''); setPreview(undefined); setReceipt(undefined);
    try {
      const result = await createPreview(target, resourceId, name);
      if (current === sequence.current) { setNow(Date.now()); setPreview(result); }
    } catch (cause) {
      if (current === sequence.current) setError(cause instanceof Error ? cause.message : 'Vérification de la destination impossible.');
    } finally {
      pending.current = false; setBusy(''); onBusyChange?.(false);
    }
  }
  async function send() {
    if (pending.current || locked || !permitted || !currentPreview) return;
    if (Date.parse(currentPreview.expiresAt) <= Date.now()) { setNow(Date.now()); return; }
    const value = currentPreview;
    pending.current = true;
    onBusyChange?.(true);
    const current = ++sequence.current;
    // A preview is consumed before the request. A failed/ambiguous operation is never replayed.
    setPreview(undefined); setReceipt(undefined); setError(''); setBusy('apply');
    try {
      const result = await apply(target, value.id);
      onTransferred?.(result);
      if (current === sequence.current) setReceipt(result);
    } catch (cause) {
      if (current === sequence.current) setError(cause instanceof Error ? cause.message : 'Envoi non confirmé. Vérifiez la destination avant de réessayer.');
    } finally {
      pending.current = false; setBusy(''); onBusyChange?.(false);
    }
  }
  async function recoverInterrupted() {
    if (pending.current || locked || !permitted || target !== 'headrush' || !recover) return;
    pending.current = true; onBusyChange?.(true);
    const current = ++sequence.current;
    setPreview(undefined); setReceipt(undefined); setError(''); setBusy('recover');
    try {
      const result = await recover(target, resourceId);
      onTransferred?.(result);
      if (current === sequence.current) setReceipt(result);
    } catch (cause) {
      if (current === sequence.current) setError(cause instanceof Error ? cause.message : 'Vérification de la destination impossible.');
    } finally {
      pending.current = false; setBusy(''); onBusyChange?.(false);
    }
  }

  const destinationLabel = target === 'headrush' ? 'HeadRush · Wi-Fi' : 'TONE3000 · logiciel local';
  return <section className="resource-target-transfer" data-resource-transfer aria-label={t(locale, 'Installer ce NAM')}>
    <header><span className="eyebrow">{t(locale, 'DESTINATION DU NAM')}</span><h3>{t(locale, 'Installer ce NAM')}</h3></header>
    {!permitted && <p className="info-panel">{t(locale, 'Sélectionnez un fichier NAM conservé dans la bibliothèque pour le transférer.')}</p>}
    <div className="resource-target-transfer-fields">
      <label className="field">{t(locale, 'Envoyer vers')}
        <select data-resource-transfer-target value={target} disabled={locked || !targets.length}
          onChange={event => { invalidate(); setTarget(event.target.value as ResourceTransferTarget); }}>
          {targets.includes('headrush') && <option value="headrush">{t(locale, 'HeadRush · Wi-Fi')}</option>}
          {targets.includes('tone3000') && <option value="tone3000">{t(locale, 'TONE3000 · logiciel local')}</option>}
        </select>
      </label>
      <label className="field">{t(locale, 'Nom du NAM à destination')}
        <input data-resource-transfer-name value={name} maxLength={160} disabled={locked || !permitted}
          onChange={event => { invalidate(); setName(event.target.value); }}/>
      </label>
    </div>
    <p className="resource-target-transfer-help">{t(locale, target === 'headrush'
      ? 'Le HeadRush récupère le fichier en Wi-Fi. Son chemin vérifié sera associé à cette ressource.'
      : 'Vérifiez le dossier et les éléments pris en charge par le logiciel TONE3000 avant la copie.')}</p>
    {!validName && permitted && <p className="info-panel">{t(locale, 'Saisissez un nom sans caractère réservé ni espace au début ou à la fin.')}</p>}
    <button className="secondary" data-resource-transfer-preview disabled={locked || !permitted || !validName}
      onClick={() => void prepare()}>{busy === 'preview' ? t(locale, 'Vérification de la destination…') : t(locale, 'Vérifier la destination')}</button>
    {preview && <section className="resource-target-transfer-preview info-panel" data-resource-transfer-preview-result>
      <h4>{t(locale, 'Destination vérifiée')}</h4>
      <p>{preview.deviceName ?? t(locale, destinationLabel)}</p>
      <code>{preview.path}</code>
      {!!preview.details?.length && <ul>{preview.details.map((detail, index) => <li key={index}>{translateMessage(locale, detail)}</li>)}</ul>}
      {!!preview.warnings?.length && <ul className="resource-target-transfer-warnings">{preview.warnings.map((warning, index) => <li key={index}>{translateMessage(locale, warning)}</li>)}</ul>}
      {expired && <p role="status">{t(locale, 'La vérification a expiré. Vérifiez à nouveau la destination.')}</p>}
      <button className="primary" data-resource-transfer-apply disabled={locked || !permitted || !currentPreview}
        onClick={() => void send()}>{t(locale, target === 'headrush' ? 'Envoyer ce NAM au HeadRush' : 'Copier vers le logiciel TONE3000')}</button>
    </section>}
    {busy === 'apply' && <p className="info-panel" data-resource-transfer-progress role="status">{t(locale, 'Envoi et vérification du fichier…')}</p>}
    {busy === 'recover' && <p className="info-panel" data-resource-transfer-progress role="status">{t(locale, 'Vérification de la destination…')}</p>}
    {error && <p className="error-panel" data-resource-transfer-error role="alert">{translateMessage(locale, error)}</p>}
    {error && target === 'headrush' && recover && <div className="resource-target-transfer-recovery">
      <p className="resource-target-transfer-help">{t(locale, 'Cette vérification recherche le fichier déjà envoyé, sans le renvoyer.')}</p>
      <button className="secondary" data-resource-transfer-recover disabled={locked || !permitted}
        onClick={() => void recoverInterrupted()}>{t(locale, 'Vérifier un envoi interrompu')}</button>
    </div>}
    {receipt && <section className="resource-target-transfer-receipt info-panel" data-resource-transfer-receipt role="status">
      <h4>{t(locale, 'Transfert terminé')}</h4><p>{translateMessage(locale, receipt.message)}</p>
      <code>{receipt.path}</code>
      {!!receipt.details?.length && <ul>{receipt.details.map((detail, index) => <li key={index}>{translateMessage(locale, detail)}</li>)}</ul>}
      {!!receipt.warnings?.length && <ul className="resource-target-transfer-warnings">{receipt.warnings.map((warning, index) => <li key={index}>{translateMessage(locale, warning)}</li>)}</ul>}
    </section>}
  </section>;
}
