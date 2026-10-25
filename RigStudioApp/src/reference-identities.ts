/** A documented musical reference, never an assertion of identical DSP or audio. */
export interface ReferenceIdentity {
  manufacturer: string;
  name: string;
  legacyId?: string;
  /** Explicit identity preserves a documented native revision or channel. */
  identity?: string;
  source: string;
}

const HEADRUSH_SOURCE = 'https://www.headrushfx.com/products/pedalboard/index.html';
const documented = (
  manufacturer: string, name: string, legacyId?: string, identity?: string,
): ReferenceIdentity => ({ manufacturer, name, source: HEADRUSH_SOURCE,
  ...(legacyId ? { legacyId } : {}), ...(identity ? { identity } : {}) });

/**
 * Exact native labels checked against HeadRush's published “Based on” list, 2026-10-25.
 * Keys are effect-module names or Amp.Type labels, with native spelling preserved.
 * Artwork is deliberately not evidence. Unlisted or ambiguous equivalents stay separate.
 * In particular the published generic Rat, MXR Distortion and Cry Baby labels cannot
 * establish a RAT 2, M104 Distortion+ or GCB95 revision. Native OCD V2 stays distinct
 * even though the manufacturer's page names OCD for both native revisions.
 */
export const HEADRUSH_REFERENCE_IDENTITIES: Record<string, ReferenceIdentity> = {
  '69 Plexiglas 100W': documented('Marshall', 'Super Lead Plexi 100W'),
  '68 Plexiglas 50W': documented('Marshall', 'Super Lead Plexi 50W'),
  '82 Lead 800 100W': documented('Marshall', 'JCM800 (Normal)', 'marshall-jcm800'),
  '82 Lead 800 50W': documented('Marshall', 'JCM800 50W'),
  'White Boost': documented('Xotic', 'RC Booster'),
  'Green JRC-OD': documented('Ibanez', 'TS808', 'ibanez-ts808'),
  'DC Distort': documented('Avid', 'Custom Distortion (Eleven Rack)'),
  'Black Op': documented('Pro Co', 'Rat'),
  'Tri Fuzz': documented('Electro-Harmonix', 'Big Muff Pi', 'ehx-big-muff'),
  '8-Bit Crush': documented('OTO', 'Biscuit'),
  'Anxiety OD': documented('Fulltone', 'OCD'),
  'Anxiety OD V2': documented('Fulltone', 'OCD — Anxiety OD V2', undefined,
    'Fulltone OCD HeadRush Anxiety OD V2'),
  'D1 Dist': documented('BOSS', 'DS-1', 'boss-ds1'),
  'K Drive': documented('Klon', 'Centaur', 'klon-centaur'),
  'MX Dist': documented('MXR', 'Distortion'),
  'Round Fuzz': documented('Dunlop', 'Fuzz Face', 'dunlop-fuzz-face'),
  'Glorious Drive': documented('JHS', 'Morning Glory'),
  'B Dist 7000': documented('Darkglass', 'Microtubes B7K Ultra V2 Bass Preamp'),
  'Oct Fuzz': documented('Dunlop', 'JH-OC1 Octavio'),
  'D250 Drive': documented('DOD', 'Overdrive Preamp 250'),
  'S1 Drive': documented('BOSS', 'SD-1 Super Overdrive'),
  'Gray Comp': documented('Ross', 'Compressor'),
  'DynIII Comp': documented('Avid', 'Dynamic III Comp'),
  'Graphic EQ': documented('Avid', 'Custom Graphic EQ (Eleven Rack)'),
  'Para EQ': documented('Avid', 'Custom Parametric EQ (Eleven Rack)'),
  'Bass EQ': documented('Avid', 'Custom EQ (Eleven Rack)'),
  Gate: documented('Rocktron', 'Hush The Pedal'),
  'Auto Swell': documented('DigiTech', 'Crescendo'),
  Hold: documented('Electro-Harmonix', 'Freeze'),
  'Ten Freq EQ': documented('MXR', 'M108 Ten Band EQ'),
  'Multi Chorus': documented('Avid', 'AIR Multichorus'),
  Chorus: documented('BOSS', 'CE-1 (Chorus Mode)'),
  Flanger: documented('TC Electronic', 'Thunderstorm'),
  Vibrato: documented('BOSS', 'CE-1 (Vibrato Mode)'),
  'AIR Filter': documented('Pro Tools', 'AIR Filter'),
  'AIR Flanger': documented('Pro Tools', 'AIR Flanger'),
  'AIR Vibrato': documented('Pro Tools', 'AIR Vibrato'),
  'Orange Phaser': documented('MXR', 'Phase 90', 'mxr-phase90'),
  'Tron Phaser': documented('Mu-Tron', 'Phasor II'),
  'Stone Phaser': documented('Electro-Harmonix', 'Small Stone'),
  Rotary: documented('Avid', 'Rotary Module'),
  Tremolo: documented('BOSS', 'TR-2', 'boss-tr2'),
  Octaves: documented('BOSS', 'OC-2'),
  'Tron Filter': documented('Mu-Tron', 'III Envelope Filter'),
  'Ring Mod': documented('Moog', 'Ring Modulator'),
  'Drop Tune': documented('DigiTech', 'Drop'),
  'Acoust Sim': documented('BOSS', 'Acoustic Simulator'),
  'Env Filter': documented('DOD', 'FX25 Envelope Filter'),
  'AIR Reverb': documented('Pro Tools', 'AIR Reverb'),
  'Eleven Reverb': documented('Avid', 'Reverb One (Eleven Rack)'),
  'Spring Reverb': documented('Fender', 'Spring Reverb'),
  'Tape Echo': documented('Maestro', 'Echoplex EP-3'),
  'BBD Delay': documented('Electro-Harmonix', 'Deluxe Memory Man'),
  'Dyn Delay': documented('Pro Tools', 'AIR Dynamic Delay'),
  'AIR Delay': documented('Pro Tools', 'AIR Delay'),
  'Reverse Delay': documented('BOSS', 'DD-5'),
  'Pitch Delay': documented('BOSS', 'PS-3'),
  Volume: documented('Ernie Ball', 'Volume Pedal'),
  'More Wah': documented('Morley', 'Wah'),
  Wham: documented('DigiTech', 'Whammy (Classic)'),
  Harm: documented('DigiTech', 'Whammy (Harmony)'),
  'Chord Wham': documented('DigiTech', 'Whammy (Polyphonic)'),
  'Time Warp': documented('DigiTech', 'Space Station (Warp Mode)'),
  'White Bass Wah': documented('Dunlop', 'Cry Baby 105Q Bass Wah'),
};

/** Exact Valeton origin strings whose physical reference is already a legacy entry. */
export const VALETON_LEGACY_IDENTITIES: Record<string, string> = {
  'Ibanez TS808': 'ibanez-ts808',
  'Boss BD-2': 'boss-bd2',
  'Klon Centaur': 'klon-centaur',
  'EH Big Muff Pi': 'ehx-big-muff',
  'MXR Phase 90': 'mxr-phase90',
};

/**
 * Spelling aliases justified by the two published references, not sonic guesses.
 * Revision, channel and model suffixes remain meaningful and are never stripped.
 */
export const PHYSICAL_REFERENCE_ALIASES: Record<string, string> = {
  'EH Big Muff Pi': 'Electro-Harmonix Big Muff Pi',
  'Boss CE-1 (Ch Mode)': 'BOSS CE-1 (Chorus Mode)',
};
