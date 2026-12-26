import type { Equipment, Parameter } from './domain';
import { buildReferenceCatalog } from './reference-catalog.js';

const knob = (key: string, label: string, value: number, unit = '/10', min = 0, max = 10, step = 0.1): Parameter =>
  ({ key, label, default: value, min, max, step, unit });
const choice = (key: string, label: string, value: string, options: string[]): Parameter =>
  ({ key, label, default: value, options });
const gain = () => knob('gain', 'Gain', 4);
const level = () => knob('level', 'Level', 5);
const tone = () => knob('tone', 'Tone', 5);
const eq = () => [knob('bass', 'Bass', 5), knob('middle', 'Middle', 5), knob('treble', 'Treble', 5)];
const amp = () => [gain(), ...eq(), knob('presence', 'Presence', 5), knob('master', 'Master', 5)];
const entry = (id: string, manufacturer: string, name: string, category: string, description: string, parameters: Parameter[]): Equipment =>
  ({ id, manufacturer, name, category, description, parameters, targets: [] });

/** Musical reference controls, not undocumented device parameter mappings. */
const LEGACY_REFERENCE_CATALOG: Equipment[] = [
  entry('boss-tu3', 'BOSS', 'TU-3', 'Accordeur', 'Outil d’accordage séparé de la chaîne sonore. Conservé pour la lecture des anciens rigs, exclu de la génération IA.', [choice('mode', 'Mode', 'Chromatic', ['Chromatic', 'Guitar', 'Bass'])]),
  entry('boss-ns2', 'BOSS', 'NS-2', 'Gate', 'Réduction de bruit pour les passages silencieux. Le câblage en boucle dépend du matériel.', [knob('threshold', 'Threshold', 4), knob('decay', 'Decay', 4), choice('mode', 'Mode', 'Reduction', ['Reduction', 'Mute'])]),
  entry('mxr-dynacomp', 'MXR', 'Dyna Comp', 'Compresseur', 'Compression marquée, attaque et sustain pour country, funk et rock.', [knob('output', 'Output', 5), knob('sensitivity', 'Sensitivity', 4)]),
  entry('keeley-compressor-plus', 'Keeley', 'Compressor Plus', 'Compresseur', 'Compression parallèle avec mélange du signal direct.', [knob('sustain', 'Sustain', 4), level(), knob('blend', 'Blend', 5), tone(), choice('pickup', 'Pickup', 'Single Coil', ['Single Coil', 'Humbucker'])]),
  entry('dunlop-crybaby', 'Dunlop', 'Cry Baby GCB95', 'Wah', 'Balayage wah expressif piloté au pied.', [knob('position', 'Position pédale', 50, '%', 0, 100, 1)]),
  entry('ibanez-ts808', 'Ibanez', 'TS808 Tube Screamer', 'Overdrive', 'Overdrive médium pour pousser un ampli ou resserrer un son saturé.', [knob('overdrive', 'Overdrive', 3), tone(), level()]),
  entry('boss-bd2', 'BOSS', 'BD-2 Blues Driver', 'Overdrive', 'Overdrive dynamique pour un grain blues et des crunchs ouverts.', [level(), tone(), gain()]),
  entry('klon-centaur', 'Klon', 'Centaur', 'Overdrive', 'Référence de boost et overdrive avec contrôle des aigus.', [gain(), knob('treble', 'Treble', 5), knob('output', 'Output', 5)]),
  entry('proco-rat2', 'Pro Co', 'RAT 2', 'Distorsion', 'Distorsion granuleuse. Augmenter Filter atténue les aigus.', [knob('distortion', 'Distortion', 5), knob('filter', 'Filter', 5), knob('volume', 'Volume', 5)]),
  entry('boss-ds1', 'BOSS', 'DS-1', 'Distorsion', 'Distorsion classique avec niveau et tonalité.', [tone(), knob('level', 'Level', 5), knob('distortion', 'Distortion', 5)]),
  entry('ehx-big-muff', 'Electro-Harmonix', 'Big Muff Pi', 'Fuzz', 'Fuzz à long sustain pour leads et textures denses.', [knob('volume', 'Volume', 5), tone(), knob('sustain', 'Sustain', 5)]),
  entry('dunlop-fuzz-face', 'Dunlop', 'Fuzz Face', 'Fuzz', 'Fuzz réactive au volume de la guitare et à son placement en entrée.', [knob('volume', 'Volume', 5), knob('fuzz', 'Fuzz', 7)]),
  entry('mxr-phase90', 'MXR', 'Phase 90', 'Modulation', 'Phaser à un contrôle, du mouvement discret au balayage marqué.', [knob('speed', 'Speed', 3)]),
  entry('ehx-small-clone', 'Electro-Harmonix', 'Small Clone', 'Modulation', 'Chorus analogique avec deux profondeurs.', [knob('rate', 'Rate', 3), choice('depth', 'Depth', 'Low', ['Low', 'High'])]),
  entry('boss-ce2', 'BOSS', 'CE-2 Chorus', 'Modulation', 'Chorus doux pour élargir un son clair ou légèrement saturé.', [knob('rate', 'Rate', 3), knob('depth', 'Depth', 4)]),
  entry('boss-tr2', 'BOSS', 'TR-2 Tremolo', 'Modulation', 'Variation cyclique de volume, onde réglable.', [knob('rate', 'Rate', 3), knob('wave', 'Wave', 4), knob('depth', 'Depth', 5)]),
  entry('mxr-carboncopy', 'MXR', 'Carbon Copy', 'Delay', 'Référence de delay analogique sombre avec modulation commutable.', [knob('delay', 'Delay', 350, 'ms', 20, 600, 1), knob('regen', 'Regen', 3), knob('mix', 'Mix', 3), { key: 'mod', label: 'Modulation', default: false }]),
  entry('boss-dd3', 'BOSS', 'DD-3', 'Delay', 'Échos numériques clairs. Temps exprimé comme cible musicale en millisecondes.', [knob('time', 'Delay time', 380, 'ms', 12.5, 800, 0.5), knob('feedback', 'Feedback', 3), knob('effectLevel', 'Effect level', 3)]),
  entry('strymon-blue-sky', 'Strymon', 'blueSky', 'Réverbération', 'Référence de réverbération plate, room et spring.', [knob('decay', 'Decay', 4), knob('mix', 'Mix', 3), knob('lowDamp', 'Low damp', 5), knob('highDamp', 'High damp', 5), knob('preDelay', 'Pre-delay', 3), choice('type', 'Type', 'Plate', ['Plate', 'Room', 'Spring']), choice('mode', 'Mode', 'Normal', ['Normal', 'Mod', 'Shimmer'])]),
  entry('boss-ge7', 'BOSS', 'GE-7 Equalizer', 'Égaliseur', 'Égaliseur graphique 7 bandes pour sculpter ou booster le signal.', [100, 200, 400, 800, 1600, 3200, 6400].map(hz => knob(`hz${hz}`, hz >= 1000 ? `${hz / 1000} kHz` : `${hz} Hz`, 0, 'dB', -15, 15, 0.5)).concat([knob('level', 'Level', 0, 'dB', -15, 15, 0.5)])),
  entry('fender-twin-reverb', 'Fender', 'Twin Reverb', 'Amplificateur', 'Référence de son clair américain, ample et riche en réserve de niveau.', [knob('volume', 'Volume', 4), ...eq(), knob('reverb', 'Reverb', 2), choice('bright', 'Bright', 'Off', ['Off', 'On'])]),
  entry('vox-ac30', 'VOX', 'AC30 Top Boost', 'Amplificateur', 'Référence britannique, haut médium chantant et crunch brillant.', [knob('volume', 'Volume', 5), knob('bass', 'Bass', 5), knob('treble', 'Treble', 5), knob('cut', 'Tone cut', 4), knob('master', 'Master', 5)]),
  entry('marshall-jcm800', 'Marshall', 'JCM800 2203', 'Amplificateur', 'Référence de crunch et saturation rock britannique.', [knob('preamp', 'Pre-amp', 6), ...eq(), knob('presence', 'Presence', 5), knob('master', 'Master', 4)]),
  entry('soldano-slo100', 'Soldano', 'SLO-100', 'Amplificateur', 'Référence de saturation riche pour rythmiques et solos.', [...amp(), choice('channel', 'Channel', 'Overdrive', ['Normal', 'Overdrive'])]),
  entry('mesa-dual-rectifier', 'Mesa/Boogie', 'Dual Rectifier', 'Amplificateur', 'Référence de gros son saturé américain.', [...amp(), choice('mode', 'Mode', 'Vintage', ['Raw', 'Vintage', 'Modern'])]),
  entry('marshall-1960a', 'Marshall', '1960A 4×12', 'Baffle', 'Référence de baffle fermé 4×12. Placement micro et égalisation sont des intentions de prise de son.', [choice('microphone', 'Microphone', 'SM57', ['SM57', 'MD421', 'R121']), knob('micPosition', 'Centre → bord', 40, '%', 0, 100, 1)]),
  entry('nam-player', 'Neural Amp Modeler', 'Capture NAM', 'Capture NAM', 'Capture externe. Associer une ressource et déclarer son emplacement sur chaque appareil. Le contenu peut inclure un baffle.', [knob('inputGain', 'Gain entrée', 0, 'dB', -24, 24, 0.5), knob('outputGain', 'Gain sortie', 0, 'dB', -24, 24, 0.5)]),
  entry('ir-loader', 'Référence virtuelle', 'Chargeur IR', 'IR', 'Réponse impulsionnelle externe. Le fichier doit être chargé par l’utilisateur sur la cible.', [knob('level', 'Niveau', 0, 'dB', -24, 12, 0.5), knob('lowCut', 'Coupe-bas', 80, 'Hz', 20, 500, 1), knob('highCut', 'Coupe-haut', 8000, 'Hz', 1000, 20000, 100)]),
];

const referenceCatalogue = buildReferenceCatalog(LEGACY_REFERENCE_CATALOG);
export const REFERENCE_CATALOG = referenceCatalogue.equipment;
export const REFERENCE_MODEL_COVERAGE = referenceCatalogue.coverage;
export const REFERENCE_DERIVED_ART_KEYS = referenceCatalogue.artKeys;
