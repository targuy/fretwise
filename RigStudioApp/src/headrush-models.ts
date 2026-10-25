/** Musical guidance is distinct from observed native identities and parameter metadata. */
import type { Equipment, ModelDescription, Parameter, Setting } from './domain.js';

export const HEADRUSH_MAX_BLOCKS = 14;

/** Offer one catalogue entry per HeadRush model while retaining orphaned secondary identities. */
export function uniqueHeadRushEquipment<T extends Pick<Equipment, 'id'>>(equipment: T[]): T[] {
  const ids = new Set(equipment.map(model => model.id));
  return equipment.filter(model => !model.id.startsWith('headrush:') ||
    !model.id.endsWith(' 2') || !ids.has(model.id.slice(0, -2)));
}
export const HEADRUSH_UNAVAILABLE_MODELS: ReadonlyArray<{module:string;reason:string}> = [
  ...['ReValver Amp 2', 'C-Verb 2'].map(module => ({module,
    reason:'Identité annoncée par le Core, mais métadonnées de réglage absentes du catalogue embarqué. Aucun remplacement inventé.'})),
  ...['Amp Clone', 'Amp Clone 2', 'Pedal Clone', 'Pedal Clone 2', 'SuperClone', 'SuperClone 2', 'C-Verb'].map(module => ({module,
    reason:'Lecteur natif documenté par le catalogue, mais son format de fichier ne possède pas encore de liaison qualifiée dans RigStudio. Consultation disponible ; génération et export actifs indisponibles.'})),
];

/** Placement policy is the bundled engine's qualified policy, not a hardware limitation. */
export const HEADRUSH_PLACEMENT_POLICY = {
  maxBlocks:HEADRUSH_MAX_BLOCKS,
  chainOrder:'as-listed', routing:'serial',
  note:'Les blocs suivent exactement l’ordre de la chaîne affichée, dans les emplacements 1 à 14. Aucune famille ne possède de place imposée. Choisir musicalement la position du fuzz, de l’égaliseur et des autres effets. Choisir uniquement les identités proposées dans le catalogue, sans créer de doublon de module.',
} as const;

export const HEADRUSH_FAMILY_DESCRIPTIONS: Record<string,string> = {
  Amp:'Amplificateur : construit le grain, la saturation et la réponse à l’attaque. Choisir explicitement le modèle ; compléter par un baffle ou une IR pour une sortie directe.',
  Cab:'Baffle ou réponse impulsionnelle : filtre le spectre après l’ampli. Le modèle de baffle, le micro et sa position participent au timbre ; éviter un second baffle après une capture qui en contient déjà un.',
  Clone:'Lecteur de capture : reproduit un matériel capturé dans un fichier. Le rôle ampli, baffle ou ensemble dépend de la capture déclarée ; le nom du bloc ne permet pas de le deviner.',
  Compressor:'Compression : réduit les écarts de niveau et peut prolonger le sustain. Régler l’attaque pour conserver ou adoucir le médiator, puis compenser le volume.',
  Eq:'Égalisation : équilibre graves, médiums et aigus. Avant la saturation, elle modifie aussi le grain ; après, elle ajuste surtout le timbre final.',
  Reverb:'Réverbération : ajoute un espace autour du son. Choisir la pièce ou l’algorithme, puis doser durée et mélange pour conserver la lisibilité.',
  Delay:'Délai : crée des répétitions. Temps, retour et mélange déterminent le rythme, la densité et la place du son dans l’espace.',
  Dynamics:'Dynamique et enveloppe : agit sur l’évolution du niveau ou le maintien du son. La fonction précise dépend du module choisi.',
  Utility:'Contrôle du signal : réduit le bruit ou gère son passage. Ajuster le seuil pour ne pas couper les fins de notes utiles.',
  Overdrive:'Overdrive ou boost : pousse la saturation et l’attaque. À faible gain, peut resserrer un ampli déjà saturé ; à gain plus élevé, apporte son propre grain.',
  Distortion:'Distorsion, fuzz ou dégradation numérique : transforme fortement le signal. Adapter le gain et la tonalité pour maîtriser compression et harmoniques.',
  Filter:'Filtre ou wah : sculpte une zone de fréquences, parfois selon le jeu ou une pédale. Position et résonance déterminent l’intensité de l’effet.',
  Chorus:'Chorus et désaccordage : épaissit le son par des copies légèrement décalées. Vitesse, profondeur et mélange contrôlent l’animation.',
  Phaser:'Modulation de phase, flanger ou modulation apparentée : anime le spectre. Le module précis détermine le mouvement ; vérifier sa place avant ou après saturation.',
  Vib:'Vibrato, trémolo ou mouvement stéréo : module hauteur, volume ou position. Régler vitesse et profondeur selon le rythme recherché.',
  Pitch:'Transposition et harmonisation : ajoute ou déplace des hauteurs. Choisir explicitement l’intervalle ou le mode ; vérifier le suivi des accords et des attaques à l’écoute.',
  Rhythmic:'Effet rythmique : découpe ou réorganise le signal dans le temps. Synchronisation et motif doivent suivre la pulsation du morceau.',
  Synth:'Synthèse : transforme le signal en texture de synthétiseur ou d’instrument électrique. Vérifier le suivi des notes et doser le son traité.',
  Vocal:'Traitement vocal : harmonisation, correction ou texture dédiée à la voix. Choisir le module selon la source et les intervalles recherchés.',
  'FX-Loop':'Boucle externe : insère du matériel physique dans la chaîne. Vérifier câblage et niveaux ; aucun appareil externe n’est simulé par ce bloc.',
  Unreleased:'Module présent dans le catalogue natif, classé non publié par le fabricant. Fonctionnement et usage musical non qualifiés dans RigStudio.',
};

const CATALOG_SOURCE = 'HeadRush Core 5.2.0.2a405ee · catalogue natif embarqué';
/** Distinct native controls, not an asserted equivalence to a historical pedal. */
export const HEADRUSH_EFFECT_DESCRIPTIONS:Record<string,string> = {
  'Tri Fuzz':'Fuzz native Tri Fuzz : Volume, Sustain et Tone. Sustain dose la saturation et le maintien ; Tone règle la couleur. Point de départ pour une fuzz soutenue, à qualifier à l’écoute. Aucun réglage nommé Fuzz, Distortion ou Cutoff sur ce modèle ; aucune équivalence FZ-1 documentée ici.',
  'Round Fuzz':'Fuzz native Round Fuzz : Volume et Fuzz, sans commande de tonalité dédiée. Fuzz dose la saturation ; équilibrer le niveau avec Volume. Comparer la réponse au jeu et au volume de la guitare à l’écoute. Aucun modèle historique précis n’est affirmé.',
  'Oct Fuzz':'Fuzz native Oct Fuzz : Volume et Drive. Le contrôle Drive est affiché « Fuzz » dans l’éditeur HeadRush ; la clé native reste Drive. Le nom indique une fuzz octave : comparer cette texture à l’écoute, sans en faire le remplacement automatique d’une fuzz sans octave.',
};
const OFFICIAL_MODELS = 'https://www.headrushfx.com/products/pedalboard/index.html';
// Only these exact equivalences were checked against the manufacturer's published list.
const DOCUMENTED_AMPS:Record<string,string> = {
  '69 Plexiglas 100W':'Marshall Super Lead Plexi 100W',
  '68 Plexiglas 50W':'Marshall Super Lead Plexi 50W',
  '82 Lead 800 100W':'Marshall JCM800 (Normal)',
  '82 Lead 800 50W':'Marshall JCM800 50W',
};

function ampOrientation(value:string):string {
  if (/^(66 Flip Bass|69 Blue Line (Bass|Scoop)|83 400R|17 Trace Elliot Elf|72 Basic 100 Bass|04 Hangar 18 LH1000)$/.test(value)) return 'Orientation basse : rechercher assise, attaque et articulation du grave ; le baffle reste déterminant.';
  if (/\bClean\b|J-120H|Black Duo|Black Lux|Black SR|Black Shimmer/.test(value)) return 'Point de départ pour un son clair et articulé ; augmenter le gain seulement si une légère rupture est recherchée.';
  if (/Plexiglas|Plexi|J45|BluesMaker/.test(value)) return 'Point de départ pour un crunch rock dynamique : doser la saturation avec le gain et l’attaque, puis équilibrer médiums et présence.';
  if (/Lead 800|ACM 900/.test(value)) return 'Point de départ pour une rythmique rock mordante ou un solo saturé ; ajuster le gain pour garder la séparation des accords.';
  if (/AC30|AC Hi Boost|MS-30/.test(value)) return 'Point de départ pour un clair brillant ou un crunch ouvert ; surveiller les aigus avec le micro et le baffle choisis.';
  if (/Tweed|Deluxe|Black Mini|Black Prince|Bluesmaker|Classic 30|Delta Blues/.test(value)) return 'Point de départ pour un clair qui se salit progressivement et un crunch blues ; ajuster le grave lorsque la saturation augmente.';
  if (/\bCrunch\b|Rhythm|\bDrive\b/.test(value)) return 'Variante orientée crunch ou rythmique selon son libellé : rechercher une saturation lisible avant d’augmenter le sustain.';
  if (/Lead|Modern|6505|5150|Triple XXX|Treadplate|Flathill|Demon|EPB|Angel PB|RB-01B Red/.test(value)) return 'Point de départ pour une saturation soutenue ; contrôler le grave avant l’ampli et le niveau de sortie pour comparer les modèles.';
  return 'Comparer cette variante à volume égal. Le libellé identifie le modèle ; choisir gain, égalisation et baffle selon le son demandé, sans présumer d’un réglage universel.';
}

function cabOrientation(value:string):string {
  const match=/(?:^|\s)([1248])x?(8|10|12|15)(?:\s|$)/i.exec(value);
  const geometry=match ? `Configuration indiquée : ${match[1]} haut-parleur(s) de ${match[2]} pouces. ` : '';
  const enclosure=/Open Back/i.test(value) ? 'Dos ouvert indiqué dans le nom ; comparer sa diffusion avec un modèle fermé. '
    : /Closed Back/i.test(value) ? 'Dos fermé indiqué dans le nom ; comparer son grave avec un modèle ouvert. ' : '';
  return geometry+enclosure+'Le micro et le filtrage modifient la couleur autant que le baffle. Les suffixes de prise restent ceux du fabricant ; aucun haut-parleur réel supplémentaire n’est supposé.';
}

function modeOrientation(module:string,value:string):string {
  if (['Drop Tune','Up Tune','Wham','Harm','Chord Wham','Pitch Delay','Feedback'].includes(module)) return 'Intervalle ou mouvement de hauteur indiqué par le libellé natif. Choisir ce mode explicitement ; doser le signal traité et vérifier le suivi à l’écoute.';
  if (module.includes('Reverb') || module==='Party Verb') {
    if (/Plate/i.test(value)) return 'Réverbération de type plaque : point de départ pour un halo dense autour d’une note ou d’un solo ; doser la durée et le mélange.';
    if (/Room|Studio|Club|Garage|Chamber|Reflection/i.test(value)) return 'Espace ou réflexions de proximité : point de départ pour donner de la présence sans éloigner excessivement la source.';
    if (/Hall|Church|Cathedral|Arena|Theater/i.test(value)) return 'Espace ample : point de départ pour une réverbération étendue ; limiter durée et mélange si les accords deviennent flous.';
    return 'Algorithme de réverbération ou texture indiqué par le fabricant. Comparer durée, modulation et mélange ; le nom seul ne décrit pas tous ses traitements.';
  }
  if (module==='AIR Filter'||module==='Tron Filter') return 'Pente ou type de filtre indiqué par le libellé natif ; régler fréquence et résonance selon la zone du spectre à garder.';
  if (module==='Palace OD') return value==='Boost' ? 'Mode boost : utiliser le niveau pour pousser l’étage suivant et comparer le grain à volume égal.' : value==='OD' ? 'Mode overdrive : rechercher une saturation progressive puis ajuster la tonalité.' : 'Mode distorsion : rechercher une saturation plus marquée puis équilibrer la tonalité et le niveau.';
  if (module==='Acoust Sim') return 'Voix de simulation acoustique indiquée par le libellé. Ce traitement ne remplace pas une guitare acoustique réelle ; ajuster le résultat selon les micros de départ.';
  if (module==='8-Bit Crush') return 'Mode de dégradation numérique identifié par le fabricant. Les lettres ne sont pas interprétées comme des formes d’onde sans documentation ; comparer le résultat à l’écoute.';
  if (module==='Vibe Phaser') return value==='Vibrato' ? 'Mode vibrato : variation de hauteur ; doser vitesse et profondeur.' : 'Mode chorus : mélange animé du son traité avec le son direct ; doser vitesse et profondeur.';
  if (module==='Auto Swell') return 'Vitesse d’apparition du son indiquée par le mode ; ajuster le jeu et l’enveloppe pour conserver le rythme.';
  return 'Variante native de l’effet : choisir ce mode avant de régler vitesse, tonalité et mélange. Son nom ne constitue pas un preset complet.';
}

/** All supplied option labels stay byte-for-byte native; guidance never changes protocol values. */
export function headrushModelDescriptions(module:string, parameters:Parameter[]):Equipment['modelDescriptions'] {
  const family=module.replace(/ 2$/,'');
  const result:NonNullable<Equipment['modelDescriptions']>={};
  for(const p of parameters) {
    if(!['Type','Type2','CabType','CabType2','MicType','MicType2','Mode'].includes(p.key)) continue;
    const choices=p.options ?? p.booleanLabels;
    if(!choices?.length) continue;
    result[p.key]=Object.fromEntries(choices.map(value=>{
      let description:string, confidence:ModelDescription['confidence']='inferred', source=CATALOG_SOURCE;
      if((family==='Amp'||family==='ReValver Amp')&&p.key.startsWith('Type')) {
        const documented=family==='Amp' ? DOCUMENTED_AMPS[value] : undefined;
        description=(documented ? `Équivalence publiée par HeadRush : ${documented}. ` : '')+ampOrientation(value)+' Orientation musicale indicative, à qualifier à l’écoute.';
        if(documented) source=OFFICIAL_MODELS;
      } else if(p.key.startsWith('CabType')) description=cabOrientation(value);
      else if(p.key.startsWith('MicType')) {
        const type=/^Dyn /.test(value) ? 'Micro dynamique indiqué par le catalogue.' : /^Cond /.test(value) ? 'Micro à condensateur indiqué par le catalogue.' : /^Ribbon /.test(value) ? 'Micro à ruban indiqué par le catalogue.' : 'Variante de microphone indiquée par le catalogue.';
        description=type+' Comparer le timbre à position et niveau identiques. Les suffixes de prise ou de filtrage restent natifs ; leur signification n’est pas inventée.';
        confidence='native-label';
      } else description=modeOrientation(family,value);
      return [value,{description,source,confidence}];
    }));
  }
  return Object.keys(result).length ? result : undefined;
}

/** A missing controlling value remains unknown; hidden controls are never defaulted. */
export function headrushParameterIsVisible(parameter:Parameter, settings:Record<string,Setting>):boolean {
  return !parameter.visibleWhen || parameter.visibleWhen.values.includes(settings[parameter.visibleWhen.key]);
}
