/** Steps of an automatic design and the sentences that explain them. */
import type { AIProgress, Locale } from './domain';
import { t } from './i18n';

export type Pedal = 'prepare' | 'ask' | 'check' | 'save';
export const PEDALS: readonly Pedal[] = ['prepare', 'ask', 'check', 'save'];
/** Reading an answer and asking for a correction both belong to the control step. */
export const pedalOf = (stage: AIProgress['stage']): Pedal => stage === 'read' || stage === 'fix' ? 'check' : stage;

export function pedalLabel(locale: Locale, pedal: Pedal): string {
  if (pedal === 'prepare') return t(locale, 'Préparer');
  if (pedal === 'ask') return t(locale, 'Imaginer');
  return pedal === 'check' ? t(locale, 'Vérifier') : t(locale, 'Rig prêt');
}

/** What is happening now, in the words of a guitarist. */
export function progressText(locale: Locale, progress: AIProgress): { title: string; detail: string } {
  const p0 = progress.model;
  if (progress.cancelling) return { title: t(locale, 'Arrêt en cours'), detail: t(locale, 'RigStudio interrompt la demande. Votre rig ouvert reste tel quel.') };
  switch (progress.stage) {
    case 'prepare': return { title: t(locale, 'Préparation de votre demande'), detail: t(locale, 'RigStudio réunit votre description, le matériel disponible et vos captures.') };
    case 'ask': {
      const title = progress.fixes ? t(locale, 'L’IA corrige sa proposition') : progress.target === 'reference' ? t(locale, 'L’IA imagine votre son')
        : t(locale, 'L’IA adapte votre son');
      if (progress.thinking) return { title, detail: t(locale, '{p0} réfléchit avant d’écrire sa réponse.', { p0 }) };
      if (progress.received) return { title, detail: t(locale, '{p0} écrit la chaîne et ses réglages : {p1} caractères reçus.', { p0, p1: progress.received.toLocaleString(locale) }) };
      if (progress.fixes) return { title, detail: t(locale, 'Quelques points ne convenaient pas. {p0} reprend seulement ceux-là.', { p0 }) };
      if (progress.local) return { title, detail: t(locale, '{p0} se charge sur votre ordinateur, puis lit la demande. La première fois est la plus longue.', { p0 }) };
      return { title, detail: progress.webSearch ? t(locale, '{p0} cherche des références sur le web, puis choisit les équipements et leurs réglages.', { p0 })
        : t(locale, '{p0} choisit les équipements, leur ordre et leurs réglages.', { p0 }) };
    }
    case 'read': return { title: t(locale, 'Lecture de la réponse'), detail: t(locale, 'La proposition est arrivée. RigStudio la transforme en chaîne d’effets.') };
    case 'check': return { title: t(locale, 'Vérification du rig'), detail: t(locale, 'Chaque appareil, chaque réglage et chaque capture sont contrôlés avant de vous être proposés.') };
    case 'fix': return { title: t(locale, 'Points à corriger trouvés'), detail: t(locale, 'RigStudio explique à l’IA ce qui ne convient pas, sans repartir de zéro.') };
    default: return { title: t(locale, 'Votre rig est prêt'), detail: t(locale, 'Dernière mise en place dans l’atelier.') };
  }
}

export function elapsedText(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** The exact findings are written for the model; the user reads what they mean for the chain. */
export function problemTexts(locale: Locale, problems: readonly string[]): string[] {
  const texts = problems.map(problem => {
    const block = /^blocks\[(\d+)\]/.exec(problem);
    if (!block) return t(locale, 'La réponse est incomplète ou mal présentée.');
    const p0 = Number(block[1]) + 1, unknown = /Paramètre inconnu : (.+?) pour (.+?)\. /.exec(`${problem} `);
    if (unknown) return t(locale, 'Élément {p0} de la chaîne : {p1} n’a pas de réglage « {p2} ».', { p0, p1: unknown[2], p2: unknown[1] });
    if (problem.includes('absent du catalogue')) return t(locale, 'Élément {p0} de la chaîne : cet équipement n’existe pas dans RigStudio.', { p0 });
    return t(locale, 'Élément {p0} de la chaîne : un choix ou un réglage est à revoir.', { p0 });
  });
  return [...new Set(texts)].slice(0, 3);
}
