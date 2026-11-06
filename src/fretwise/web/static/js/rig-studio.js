/** Client-side handoff to the installed Rig Studio application. */
export const RIG_STUDIO_LIMITS = { artist: 200, title: 200, genre: 120, description: 2000 };

function cleanText(value, limit) {
  const text = Array.from(String(value || ''))
    .filter(char => {
      const point = char.codePointAt(0);
      return point !== 0xFFFD && (point < 0xD800 || point > 0xDFFF);
    }).join('').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit);
  // A UTF-16 limit can split an otherwise valid surrogate pair.
  return text.replace(/[\uD800-\uDBFF]$/, '');
}

/** Only musical context crosses the browser/application boundary. */
export function buildRigStudioUrl(action, context = {}) {
  if (!['create', 'search', 'library'].includes(action)) throw Error('Action Rig Studio invalide');
  const url = new URL(`rigstudio://fretwise/${action}`);
  if (action !== 'library') {
    for (const [key, limit] of Object.entries(RIG_STUDIO_LIMITS)) {
      const value = cleanText(context[key], limit);
      if (value) url.searchParams.set(key, value);
    }
  }
  // Percent-encoded CJK/emoji may reach the URL budget before text limits.
  // Keep song identity intact and shorten only the optional description.
  const description = Array.from(url.searchParams.get('description') || '');
  while (url.href.length > 16000 && description.length) {
    description.pop();
    url.searchParams.set('description', description.join(''));
  }
  return url.href;
}

/** Prepare native links before the click, preserving the browser's user gesture. */
export function initRigStudio({ root = document, clipboard = navigator.clipboard } = {}) {
  const links = [...root.querySelectorAll('[data-rigstudio-action]')];
  const song = root.getElementById('rigstudio-song');
  const idea = root.getElementById('rigstudio-description');
  const status = root.getElementById('rigstudio-status');
  const copy = root.getElementById('rigstudio-copy');
  let context = {};
  let identity = '';

  const currentContext = () => ({
    ...context,
    description: [context.description, idea?.value].filter(Boolean).join(' · '),
  });
  const message = value => { if (status) status.textContent = value; };
  const refresh = () => {
    for (const link of links) link.href = buildRigStudioUrl(link.dataset.rigstudioAction, currentContext());
  };
  for (const link of links) {
    link.addEventListener('click', () => {
      refresh();
      message('Ouverture demandée. Autorisez Rig Studio dans le navigateur. Si aucune fenêtre ne s’ouvre, consultez l’aide ci-dessous.');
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
  refresh();
  return {
    setContext(value = {}) {
      const nextIdentity = JSON.stringify([value.artist || '', value.title || '']);
      if (nextIdentity !== identity && idea) idea.value = '';
      identity = nextIdentity;
      context = value;
      if (song) song.textContent = [value.artist, value.title].filter(Boolean).join(' — ') || 'Tous vos rigs';
      message('');
      refresh();
    },
  };
}
