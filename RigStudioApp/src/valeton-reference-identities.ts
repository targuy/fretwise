/** Display identities only: persisted catalogue IDs and native model names stay independent. */
import { PHYSICAL_REFERENCE_ALIASES } from './reference-identities.js';

export interface ValetonReferenceIdentity {
  manufacturer: string;
  name: string;
  physical: boolean;
  source: string;
}

interface ValetonReferenceModel { module: number; name: string; origin: string }

const SUITE_SOURCE = 'RigStudioApp/electron/valeton-catalog.json';
const MANUAL_SOURCE = 'https://www.valeton.net/download/320/effect-list/24264/gp-150_effect-list_en_firmware-v1-1-1-pdf.pdf';

/**
 * Manufacturer's GP-150 Effect List V1.1.1, AMP/CAB tables, checked 2026-10-25.
 * This supplements missing/truncated Suite origins; it does not alter native settings.
 * Variant numbers denote distinct modelled switch combinations, not new physical models.
 */
const AMP_IDENTITIES: Readonly<Record<string, readonly [string, string]>> = {
  Tweedy: ['Fender', 'Tweed Deluxe 5E3'],
  'Bellman 59N': ['Fender', 'Tweed Bassman 5F6-A (Normal)'],
  'Bellman 59B': ['Fender', 'Tweed Bassman 5F6-A (Bright)'],
  'Dark Twin': ['Fender', 'Twin Reverb (Blackface)'],
  'Silver Twin': ['Fender', 'Twin Reverb (Silverface)'],
  'SUPDual CL': ['Supro', 'Dual-Tone 1624T (canal 1, clair)'],
  'SUPDual OD': ['Supro', 'Dual-Tone 1624T (canaux 1+2, saturé)'],
  'Foxy 30N': ['VOX', 'AC30HW (Normal)'],
  'Foxy 30TB': ['VOX', 'AC30HW (Top Boost)'],
  'J-120 CL': ['Roland', 'JC-120 Jazz Chorus'],
  'Match CL': ['Matchless', 'Chieftain 212 (clair)'],
  'Match OD': ['Matchless', 'Chieftain 212 (saturé)'],
  'L-Star CL': ['Mesa/Boogie', 'Lone Star (canal 1)'],
  'L-Star OD': ['Mesa/Boogie', 'Lone Star (canal 2)'],
  'BogSV CL': ['Bogner', 'Shiva 20th Anniversary (canal 1)'],
  'BogSV OD': ['Bogner', 'Shiva 20th Anniversary (canal 2)'],
  'Bog BlueV': ['Bogner', 'Ecstasy XTC (canal Blue, Vintage)'],
  'Bog BlueM': ['Bogner', 'Ecstasy XTC (canal Blue, Modern)'],
  'Bog RedV': ['Bogner', 'Ecstasy XTC (canal Red, Vintage)'],
  'Bog RedM': ['Bogner', 'Ecstasy XTC (canal Red, Modern)'],
  'Z38 CL': ['Dr. Z', 'MAZ 38 Sr. (entrée Low)'],
  'Z38 OD': ['Dr. Z', 'MAZ 38 Sr. (entrée High)'],
  'Knights CL': ['Grindrod', 'Pendragon PG20C (clair)'],
  'Knights CL+': ['Grindrod', 'Pendragon PG20C (clair, Bright)'],
  'Knights OD': ['Grindrod', 'Pendragon PG20C (Drive)'],
  'Bad-KT CL': ['Bad Cat', 'Hot Cat 30 (clair)'],
  'Bad-KT OD': ['Bad Cat', 'Hot Cat 30 (saturé)'],
  'Solo100 CL': ['Soldano', 'SLO-100 (Clean)'],
  'Solo100 OD': ['Soldano', 'SLO-100 (Crunch)'],
  'Solo100 LD': ['Soldano', 'SLO-100 (Overdrive)'],
  'UK 45': ['Marshall', 'JTM45 (Normal)'],
  'UK 45+': ['Marshall', 'JTM45 (Bright)'],
  'UK 45JP': ['Marshall', 'JTM45 (entrées pontées)'],
  'UK 50': ['Marshall', 'JMP50 (Normal)'],
  'UK 50+': ['Marshall', 'JMP50 (Bright)'],
  'UK 50JP': ['Marshall', 'JMP50 (entrées pontées)'],
  'UK SLP': ['Marshall', 'Super Lead 1959HW (Normal)'],
  'UK 800': ['Marshall', 'JCM800'],
  'UK 900': ['Marshall', 'JCM900'],
  'Flagman 1': ['Friedman', 'BE-100 (BE)'],
  'Flagman+ 1': ['Friedman', 'BE-100 (HBE)'],
  'Mess2C+ 1': ['Mesa/Boogie', 'Mark IIC+ (Lead, variante 1)'],
  'Mess2C+ 2': ['Mesa/Boogie', 'Mark IIC+ (Lead, variante 2)'],
  'Mess 2C+ 3': ['Mesa/Boogie', 'Mark IIC+ (Lead, variante 3)'],
  'Mess4 LD': ['Mesa/Boogie', 'Mark IV (Lead)'],
  'Mess DualV': ['Mesa/Boogie', 'Dual Rectifier (canal 3, Vintage)'],
  'Mess DualM': ['Mesa/Boogie', 'Dual Rectifier (canal 3, Modern)'],
  'Juice R100': ['Orange', 'Rockerverb 100 (Dirty)'],
  'EV 51': ['Peavey', '5150 (Lead)'],
  'Eagle 120': ['ENGL', 'Savage 120 (canal 4)'],
  'Power LD': ['ENGL', 'Powerball II E645/2 (canal 4)'],
  'Dizz VH': ['Diezel', 'VH4 (canal 3, Blue Panel)'],
  'Classic Bass': ['Ampeg', 'SVT'],
  'Foxy Bass': ['VOX', 'AC100'],
  'Mess Bass': ['Mesa/Boogie', 'Bass 400'],
  'Mini Bass': ['Ampeg', 'B-15 Flip Top'],
  'Bass Pre': ['Alembic', 'F-2B'],
  'AC Pre': ['AER', 'Colourizer 2'],
};

const CAB_IDENTITIES: Readonly<Record<string, readonly [string, string]>> = {
  'LUX 1x12': ['Fender', 'Deluxe Reverb 1×12'],
  'TWD LUX 1x12': ['Fender', 'Tweed Deluxe 5E3 1×12'],
  'Twin 2x12': ['Fender', 'Twin Reverb 2×12'],
  'Bellman 4x10': ['Fender', 'Bassman 4×10'],
  'Foxy 1x12': ['VOX', 'AC15 1×12'],
  'Foxy 2x12': ['VOX', 'AC30 2×12'],
  'UK 2x12': ['Marshall', '1936 2×12'],
  'UK Vintage 4x12': ['Marshall', '1982B 4×12'],
  'UK Basket 4x12': ['Marshall', 'Basketweave 4×12'],
  'UK 30 4x12': ['Marshall', '1960A 4×12'],
  'REV 2x12': ['Revv', '2×12'],
  'J-120 2x12': ['Roland', 'JC-120 Jazz Chorus 2×12'],
  'Bog 2x12': ['Bogner', '2×12 (Celestion G12M)'],
  'Bog 4x12': ['Bogner', '4×12 (Celestion Vintage 30)'],
  'L-Star 2x12': ['Mesa/Boogie', 'Lone Star 2×12'],
  'Mess 4x12': ['Mesa/Boogie', 'Oversized 4×12'],
  'Dizz 4x12': ['Diezel', '4×12'],
  'Eagle 4x12': ['ENGL', '4×12'],
  'Flagman 4x12': ['Friedman', 'Brown Eye 4×12 (Celestion Vintage 30)'],
  'Solo 4x12': ['Soldano', '4×12'],
  'Juice 4x12': ['Orange', 'PPC412 4×12'],
  'Bellman 2x12': ['Fender', 'Bassman 2×12'],
  'AMPG 2x12': ['Ampeg', 'SVT 2×12'],
  'AMPG 4x10': ['Ampeg', 'SVT 4×10'],
  'AMPG 8x10': ['Ampeg', 'Classic 8×10'],
  'MATT 2x12': ['Markbass', 'New York 2×12'],
  'MATT 2x10': ['Markbass', 'Standard 102 Limited Edition 2×10'],
  'Tracy 4x10': ['Trace Elliot', '4×10'],
  'Mess BS 1x12': ['Mesa/Boogie', 'Subway Lite 1×12'],
  'Mess BS 2x10': ['Mesa/Boogie', 'Subway Lite 2×10'],
};

const BRAND_SPELLINGS: Readonly<Record<string, string>> = {
  Boss: 'BOSS', Vox: 'VOX', 'Mesa Boogie': 'Mesa/Boogie', Badcat: 'Bad Cat',
  ProCo: 'Pro Co', 'Shin-Ei': 'Shin-ei', FAS: 'Fractal Audio Systems',
};
const EFFECT_IDENTITIES: Readonly<Record<string, readonly [string, string]>> = {
  COMP4: ['Keeley', 'C4 4-Knob Compressor'],
};
const MULTI_WORD_BRANDS = [
  'Fractal Audio Systems', 'Electro-Harmonix', 'Dallas-Arbiter', 'B. K. Butler',
  'TC Electronic', 'Trace Elliot', 'Mesa Boogie', 'Mesa/Boogie', 'Bad Cat',
  'Dr. Z', 'MI Audio', 'Pro Co',
];

/** Resolve the physical source where documented; original DSP keeps its actual author. */
export function valetonReferenceIdentity(model: ValetonReferenceModel): ValetonReferenceIdentity {
  const explicit = model.module === 4 ? AMP_IDENTITIES[model.name]
    : model.module === 6 ? CAB_IDENTITIES[model.name] : EFFECT_IDENTITIES[model.name];
  if (explicit) return { manufacturer: explicit[0], name: explicit[1], physical: true, source: MANUAL_SOURCE };
  const origin = model.origin.split('\n')[0].trim();
  const canonical = PHYSICAL_REFERENCE_ALIASES[origin] ?? origin;
  if (!canonical || canonical === '/' || /^Original\b/i.test(canonical) || !/^[A-Za-z]/.test(canonical)) {
    return { manufacturer: 'Valeton', name: model.name, physical: false, source: SUITE_SOURCE };
  }
  const brand = MULTI_WORD_BRANDS.find(value => canonical.startsWith(`${value} `))
    ?? canonical.split(' ')[0];
  return {
    manufacturer: BRAND_SPELLINGS[brand] ?? brand,
    name: canonical.slice(brand.length).trim(), physical: true, source: SUITE_SOURCE,
  };
}
