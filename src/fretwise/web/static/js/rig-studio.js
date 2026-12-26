/** Client-side handoff and account pairing for the installed Rig Studio app. */
export const RIG_STUDIO_LIMITS = {
  artist: 200,
  title: 200,
  genre: 120,
  description: 2000,
};
const FILENAME_LIMIT = 255;

function cleanText(value, limit) {
  const text = Array.from(String(value || ''))
    .filter(char => {
      const point = char.codePointAt(0);
      return point !== 0xFFFD && (point < 0xD800 || point > 0xDFFF);
    }).join('').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit);
  // A UTF-16 limit can split an otherwise valid surrogate pair.
  return text.replace(/[\uD800-\uDBFF]$/, '');
}

function checkedFilename(value) {
  const filename = cleanText(value, FILENAME_LIMIT);
  if (!filename || filename === '.' || filename === '..' || /[\\/]/.test(filename)) return '';
  return filename;
}

function checkedOrigin(value) {
  const currentOrigin = globalThis.location?.origin;
  const base = value || currentOrigin;
  if (!base) return '';
  const url = new URL(base, currentOrigin);
  if ((currentOrigin && url.origin !== currentOrigin) || !['https:', 'http:'].includes(url.protocol)) {
    throw Error('Origine FretWise invalide. Rechargez la page depuis votre serveur habituel.');
  }
  return url.origin;
}

/** Only allowlisted musical context crosses the browser/application boundary. */
export function buildRigStudioUrl(action, context = {}) {
  if (!['create', 'search', 'library'].includes(action)) throw Error('Action Rig Studio invalide');
  const url = new URL(`rigstudio://fretwise/${action}`);
  // An explicit empty origin means "nothing to call back": send the song alone.
  const origin = context.origin === '' ? '' : checkedOrigin(context.origin);
  if (origin) url.searchParams.set('origin', origin);
  const filename = checkedFilename(context.filename);
  if (filename) {
    url.searchParams.set('filename', filename);
    const revision = Number(context.expectedRevision);
    url.searchParams.set('revision', String(Number.isSafeInteger(revision) && revision >= 0 ? revision : 0));
  }
  if (action !== 'library') {
    for (const [key, limit] of Object.entries(RIG_STUDIO_LIMITS)) {
      if (key === 'filename') continue;
      const value = cleanText(context[key], limit);
      if (value) url.searchParams.set(key, value);
    }
  }
  // Percent-encoded CJK/emoji may reach the URL budget before text limits.
  // Keep song identity and server address intact; shorten only optional description.
  const description = Array.from(url.searchParams.get('description') || '');
  while (url.href.length > 16000 && description.length) {
    description.pop();
    url.searchParams.set('description', description.join(''));
  }
  if (url.href.length > 16000) throw Error('Contexte Rig Studio trop long.');
  return url.href;
}

function apiError(status, detail) {
  if (status === 401) return 'Connectez-vous à FretWise pour associer Rig Studio.';
  if (status === 403) return 'Votre compte ne peut pas gérer cette association.';
  if (status === 404) return 'Appairage indisponible sur ce serveur. Vérifiez sa configuration et sa version.';
  if (status === 409) return 'État d’association modifié ailleurs. Actualisez puis réessayez.';
  if (status === 429) return 'Trop de demandes. Attendez avant de créer un autre code.';
  if (status === 503) return 'Appairage non configuré sur le serveur FretWise.';
  const message = cleanText(detail, 240);
  return message ? `FretWise (${status}) : ${message}` : `FretWise indisponible (HTTP ${status}).`;
}

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
  });
  let body = null;
  try { body = await response.json(); } catch { /* empty or non-JSON response */ }
  if (!response.ok) throw Error(apiError(response.status, body?.detail || body?.error));
  return body;
}

function readableDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? '' : date.toLocaleString();
}

/**
 * True when the server leaves rigs, AI setup and devices to Rig Studio (installed
 * FretWise application). Set by the server on <html>, so it is known at once.
 */
export function rigToolsDisabled(root = document) {
  return root.documentElement?.dataset?.rigTools === 'off';
}

/** Song identity alone: the installed FretWise has no address Rig Studio could call back. */
export function songOnlyContext({ artist, title, genre, description } = {}) {
  return { artist, title, genre, description, origin: '', filename: '' };
}

/** Prepare native links and account association controls. */
export function initRigStudio({ root = document, clipboard = navigator.clipboard } = {}) {
  const links = [...root.querySelectorAll('[data-rigstudio-action]')];
  const panel = root.getElementById('rig-panel');
  const song = root.getElementById('rigstudio-song');
  const idea = root.getElementById('rigstudio-description');
  const status = root.getElementById('rigstudio-status');
  const copy = root.getElementById('rigstudio-copy');
  const pairButton = root.getElementById('rigstudio-pair');
  const pairStatus = root.getElementById('rigstudio-pair-status');
  const pairCodeWrap = root.getElementById('rigstudio-pair-code-wrap');
  const pairCode = root.getElementById('rigstudio-pair-code');
  const pairExpiry = root.getElementById('rigstudio-pair-expiry');
  const copyPairCode = root.getElementById('rigstudio-copy-pair-code');
  const associationStatus = root.getElementById('rigstudio-association-status');
  const devicesStatus = root.getElementById('rigstudio-devices-status');
  const devicesList = root.getElementById('rigstudio-devices-list');
  const standalone = rigToolsDisabled(root);
  let context = {};
  let identity = '';
  let association = null;
  let associationReady = true;
  let stateEpoch = 0;

  const currentContext = () => {
    const description = [context.description, idea?.value].filter(Boolean).join(' · ');
    if (standalone) return songOnlyContext({ ...context, description });
    return {
      ...context,
      origin: location.origin,
      expectedRevision: Number.isSafeInteger(association?.revision) ? association.revision : 0,
      description,
    };
  };
  const message = value => { if (status) status.textContent = value; };
  const pairMessage = value => { if (pairStatus) pairStatus.textContent = value; };
  const refresh = () => {
    for (const link of links) {
      try {
        link.href = buildRigStudioUrl(link.dataset.rigstudioAction, currentContext());
        if (context.filename && !associationReady) link.setAttribute('aria-disabled', 'true');
        else link.removeAttribute('aria-disabled');
      } catch (error) {
        link.href = 'rigstudio://fretwise/library';
        link.setAttribute('aria-disabled', 'true');
        message(error instanceof Error ? error.message : 'Impossible de préparer le lien Rig Studio.');
      }
    }
  };

  async function refreshAssociation(filename, epoch) {
    if (!associationStatus) return;
    if (!filename) {
      association = null;
      associationReady = true;
      associationStatus.textContent = 'Sélectionnez un morceau pour voir son association.';
      refresh();
      return;
    }
    associationStatus.textContent = 'Recherche du rig associé…';
    try {
      const query = new URLSearchParams({ filename });
      const body = await requestJson(`/api/rigstudio/association?${query}`);
      if (epoch !== stateEpoch) return;
      association = body?.association && Number.isSafeInteger(body.association.revision)
        ? body.association : null;
      associationReady = true;
      if (!association) {
        associationStatus.textContent = 'Aucun rig Rig Studio n’est encore associé à ce morceau.';
      } else {
        const details = [
          `« ${cleanText(association.name, 120) || 'Rig sans nom'} »`,
          cleanText(association.target, 80),
          Number.isSafeInteger(association.blockCount) ? `${association.blockCount} blocs` : '',
          `révision ${association.revision}`,
          readableDate(association.updatedAt),
        ].filter(Boolean);
        associationStatus.textContent = `Rig associé : ${details.join(' · ')}.`;
      }
      refresh();
    } catch (error) {
      if (epoch !== stateEpoch) return;
      association = null;
      associationReady = true;
      associationStatus.textContent = error instanceof Error ? error.message : 'Lecture de l’association impossible.';
      refresh();
    }
  }

  function renderDevices(body, epoch) {
    if (!devicesList || epoch !== stateEpoch) return;
    devicesList.replaceChildren();
    const devices = Array.isArray(body?.devices) ? body.devices : [];
    if (!devices.length) {
      if (devicesStatus) devicesStatus.textContent = 'Aucun appareil associé.';
      return;
    }
    const activeCount = devices.filter(device => !device.revokedAt).length;
    if (devicesStatus) devicesStatus.textContent = `${activeCount} appareil${activeCount === 1 ? '' : 's'} actif${activeCount === 1 ? '' : 's'}.`;
    for (const device of devices) {
      if (!device || typeof device.deviceId !== 'string' || !device.deviceId) continue;
      const item = root.createElement('li');
      const name = root.createElement('span');
      const deviceName = cleanText(device.name, 100) || 'Rig Studio';
      const created = readableDate(device.createdAt);
      name.textContent = `${deviceName}${created ? ` — associé le ${created}` : ''}${device.revokedAt ? ' — révoqué' : ''}`;
      item.append(name);
      if (!device.revokedAt) {
        const revoke = root.createElement('button');
        revoke.type = 'button';
        revoke.className = 'tx-btn';
        revoke.textContent = 'Révoquer';
        revoke.addEventListener('click', async () => {
          if (!confirm(`Révoquer l’accès de « ${deviceName} » à FretWise ?`)) return;
          revoke.disabled = true;
          try {
            const deviceId = encodeURIComponent(device.deviceId);
            const result = await requestJson(`/api/rigstudio/devices/${deviceId}`, { method: 'DELETE' });
            if (result?.revoked !== true) throw Error('Le serveur n’a pas confirmé la révocation.');
            if (epoch === stateEpoch) await refreshState();
          } catch (error) {
            if (devicesStatus) devicesStatus.textContent = error instanceof Error ? error.message : 'Révocation impossible.';
            revoke.disabled = false;
          }
        });
        item.append(revoke);
      }
      devicesList.append(item);
    }
  }

  async function refreshState() {
    const epoch = ++stateEpoch;
    const filename = checkedFilename(context.filename);
    if (devicesStatus) devicesStatus.textContent = 'Actualisation des appareils…';
    const tasks = [
      requestJson('/api/rigstudio/devices').then(body => renderDevices(body, epoch)).catch(error => {
        if (epoch === stateEpoch && devicesStatus) devicesStatus.textContent = error instanceof Error ? error.message : 'Liste des appareils indisponible.';
      }),
      refreshAssociation(filename, epoch),
    ];
    await Promise.allSettled(tasks);
  }

  for (const link of links) {
    link.addEventListener('click', event => {
      refresh();
      if (link.getAttribute('aria-disabled') === 'true') {
        event.preventDefault();
        return;
      }
      message(standalone ? 'Ouverture de Rig Studio…' : 'Ouverture demandée. Autorisez Rig Studio dans le navigateur. Si aucune fenêtre ne s’ouvre, consultez l’aide ci-dessous.');
    });
  }
  idea?.addEventListener('input', () => { refresh(); message(''); });
  copy?.addEventListener('click', async () => {
    const data = currentContext();
    const text = [data.artist, data.title, data.genre, data.description].filter(Boolean).join(' — ');
    try {
      await clipboard.writeText(text || 'Créer un rig dans Rig Studio');
      message('Contexte copié. Collez-le dans « Décrivez le son recherché » dans Rig Studio.');
    } catch {
      message('Copie indisponible. Sélectionnez le titre et le son recherché pour les copier manuellement.');
    }
  });

  pairButton?.addEventListener('click', async () => {
    pairButton.disabled = true;
    pairMessage('Création du code à usage unique…');
    if (pairCodeWrap) pairCodeWrap.hidden = true;
    try {
      const body = await requestJson('/api/rigstudio/pairing-codes', { method: 'POST', body: '{}' });
      if (typeof body?.code !== 'string' || !body.code.trim()) throw Error('Le serveur n’a pas renvoyé de code valide.');
      if (pairCode) pairCode.textContent = body.code;
      if (pairExpiry) {
        const expiry = readableDate(body.expiresAt);
        pairExpiry.textContent = expiry ? `Ce code expire le ${expiry}. Il ne sera pas inclus dans le lien Rig Studio.`
          : 'Ce code est à usage unique. Il ne sera pas inclus dans le lien Rig Studio.';
      }
      if (pairCodeWrap) pairCodeWrap.hidden = false;
      pairMessage('Dans Rig Studio, choisissez Associer à FretWise et saisissez ce code.');
      await refreshState();
    } catch (error) {
      pairMessage(error instanceof Error ? error.message : 'Création du code impossible.');
    } finally {
      pairButton.disabled = false;
    }
  });

  copyPairCode?.addEventListener('click', async () => {
    const value = pairCode?.textContent || '';
    if (!value) return;
    try {
      await clipboard.writeText(value);
      pairMessage('Code copié. Saisissez-le dans Rig Studio sur cet ordinateur.');
    } catch {
      pairMessage('Copie indisponible. Sélectionnez le code pour le copier manuellement.');
    }
  });

  refresh();
  if (!standalone) {
    window.setInterval(() => {
      if (!document.hidden && panel?.style.display !== 'none') void refreshState();
    }, 30000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && panel?.style.display !== 'none') void refreshState();
    });
  }
  return {
    standalone,
    setContext(value = {}) {
      const nextIdentity = JSON.stringify([value.filename || '', value.artist || '', value.title || '']);
      if (nextIdentity !== identity && idea) idea.value = '';
      identity = nextIdentity;
      context = { ...value, filename: standalone ? '' : checkedFilename(value.filename) };
      association = null;
      associationReady = !context.filename;
      if (song) song.textContent = [value.artist, value.title].filter(Boolean).join(' — ') || 'Tous vos rigs';
      message('');
      refresh();
      if (!standalone) void refreshState();
    },
  };
}
