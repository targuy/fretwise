import { extractMessages } from './extract-ui-messages.js';
import { MESSAGES, LOCALES } from '../src/i18n.js';

/** Technical identifiers and illustrative paths are intentionally language-neutral. */
export const NEUTRAL_UI_MESSAGES = new Set([
  '{p0}. {p1}','{p0}{p1}',' · {p0}','{p0} Hz','{p0} kHz',
  'CORE','GP-150','HeadRush','RigStudio','RigStudio · v','RIG STUDIO','RigStudio JSON','Studio','PLUGIN','Plugin TONE3000','TONE3000','NAM3000',
  'OpenAI','Anthropic','NAM','IR','NAM / IR','NAM & IR','IR / WAV','IN','OUT','Rig','rigs',
  'devices','equipment','headrush','resources','tone3000','transfer','unknown','valeton','authentication-required','public-html','download','inspect','search','nam','amp-cab','nam3000','preview','apply','recover',
  'fr','en','zh','ja','es','pt','de',
  'https://www.tone3000.com/tones/soldano-slo100-90311',
  'Impulse Responses/…/Nom.wav','Impulse Responses/User/MonBaffle.wav','MonAmpli.nam','MonBaffle.wav',
  'Neural Amp Modeler/User/MonAmpli.nam',
]);

export function missingMessages(sources:string[]):Record<string,string[]> {
  return Object.fromEntries(LOCALES.map(locale=>[locale,sources.filter(source=>!NEUTRAL_UI_MESSAGES.has(source)&&!Object.hasOwn(MESSAGES[locale],source))]));
}
export function placeholders(message:string):string[] { return [...message.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map(match=>match[1]).sort(); }

if(process.argv[1]?.replaceAll('\\','/').endsWith('/check-ui-translations.ts')) {
  const sources=(await extractMessages()).map(item=>item.source);
  const missing=missingMessages(sources),invalid:string[]=[];
  for(const locale of LOCALES)for(const [source,value]of Object.entries(MESSAGES[locale])) {
    if(!value.trim()||JSON.stringify(placeholders(source))!==JSON.stringify(placeholders(value)))invalid.push(`${locale}: ${source}`);
  }
  console.log(JSON.stringify({sourceCount:sources.length,dictionaryCount:Object.keys(MESSAGES.fr).length,missing,invalid},null,2));
  if(invalid.length||Object.values(missing).some(items=>items.length))process.exitCode=1;
}
