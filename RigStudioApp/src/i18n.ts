import type { Locale } from './domain';
import { SYSTEM_MESSAGES } from './system-locales';
import { UI_ROWS } from './locales/ui';
import { ROOT_MESSAGES } from './locales/root-extra';
import { BACKEND_MESSAGES } from './locales/backend-extra';
import { SETTINGS_ERROR_MESSAGES } from './locales/settings-errors';
import { NATIVE_MESSAGES } from './locales/native';
import { TONE_MESSAGES } from './locales/tone';
import { AUDIT_ROWS } from './locales/audit';
import { HEADRUSH_FAMILY_MESSAGES } from './locales/headrush-families';
import { WORKBENCH_ROWS } from './locales/workbench';
import { REAPER_ROWS } from './locales/reaper';
import { EXPORT_HISTORY_ROWS } from './locales/export-history';
import { LIBRARY_ROWS } from './locales/library';
import { VALETON_BLUETOOTH_ROWS } from './locales/valeton-bluetooth';
import { HEADRUSH_CATALOGUE_ROWS } from './locales/headrush-catalogue';
import { AI_USAGE_ROWS } from './locales/ai-usage';
import { AI_RESOURCE_ERROR_ROWS } from './locales/ai-resource-errors';
import { HARDWARE_WORKSPACE_ROWS } from './locales/hardware-workspace';
import { TONE_AUTH_ROWS } from './locales/tone-auth';
import { RESOURCE_TRANSFER_ROWS } from './locales/resource-transfer';
import { RESOURCE_TRANSFER_ERROR_ROWS } from './locales/resource-transfer-errors';
import { TONE_SESSION_ROWS } from './locales/tone-session';
import { TONE_SESSION_ERROR_ROWS } from './locales/tone-session-errors';
import { NAM_CALIBRATION_ROWS } from './locales/nam-calibration';
import { RESOURCE_AUDIT_ROWS } from './locales/resource-audit';
import { FRETWISE_LAUNCH_ROWS } from './locales/fretwise-launch';
import { FRETWISE_LINK_ROWS } from './locales/fretwise-link';
import { MANUAL_AI_ROWS } from './locales/manual-ai';
import { AI_JOURNEY_ROWS } from './locales/ai-journey';

export type { Locale } from './domain';
export const LANGUAGES: ReadonlyArray<{code:Locale; nativeName:string; label:string; flag:string}> = [
  {code:'fr',nativeName:'Français',label:'Français',flag:'🇫🇷'},
  {code:'en',nativeName:'English',label:'English',flag:'🇬🇧'},
  {code:'zh',nativeName:'简体中文',label:'简体中文',flag:'🇨🇳'},
  {code:'ja',nativeName:'日本語',label:'日本語',flag:'🇯🇵'},
  {code:'es',nativeName:'Español',label:'Español',flag:'🇪🇸'},
  {code:'pt',nativeName:'Português',label:'Português',flag:'🇵🇹'},
  {code:'de',nativeName:'Deutsch',label:'Deutsch',flag:'🇩🇪'},
];
export const LOCALES = LANGUAGES.map(item=>item.code);
export function isLocale(value:unknown):value is Locale { return LOCALES.includes(value as Locale); }
export type TranslationParams = Record<string,string|number>;
export const MESSAGES:Record<Locale,Record<string,string>> = Object.fromEntries(LOCALES.map((locale,index)=>[
  locale, {...SYSTEM_MESSAGES[locale], ...ROOT_MESSAGES[locale], ...BACKEND_MESSAGES[locale], ...SETTINGS_ERROR_MESSAGES[locale], ...NATIVE_MESSAGES[locale], ...TONE_MESSAGES[locale], ...HEADRUSH_FAMILY_MESSAGES[locale], ...Object.fromEntries([...UI_ROWS,...AUDIT_ROWS,...WORKBENCH_ROWS,...EXPORT_HISTORY_ROWS,...LIBRARY_ROWS,...VALETON_BLUETOOTH_ROWS,...REAPER_ROWS,...HEADRUSH_CATALOGUE_ROWS,...AI_USAGE_ROWS,...AI_RESOURCE_ERROR_ROWS,...HARDWARE_WORKSPACE_ROWS,...TONE_AUTH_ROWS,...RESOURCE_TRANSFER_ROWS,...RESOURCE_TRANSFER_ERROR_ROWS,...TONE_SESSION_ROWS,...TONE_SESSION_ERROR_ROWS,...NAM_CALIBRATION_ROWS,...RESOURCE_AUDIT_ROWS,...FRETWISE_LAUNCH_ROWS,...FRETWISE_LINK_ROWS,...MANUAL_AI_ROWS,...AI_JOURNEY_ROWS].map(row=>[row[0],row[index]]))},
])) as Record<Locale,Record<string,string>>;

function interpolate(text:string, params:TranslationParams):string {
  return text.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g,(token,key:string)=>Object.hasOwn(params,key)?String(params[key]):token);
}
/** Translate application-owned text only; names, paths and user content bypass this function. */
export function translate(locale:Locale, sourceFrench:string, params:TranslationParams = {}):string {
  const dictionary=MESSAGES[isLocale(locale)?locale:'fr'];
  return interpolate(Object.hasOwn(dictionary,sourceFrench)?dictionary[sourceFrench]:sourceFrench,params);
}
export const t=translate;

type MessageTemplate={source:string;segments:string[];keys:string[]};
const templates:MessageTemplate[]=Object.keys(MESSAGES.fr).filter(source=>/\{[A-Za-z][A-Za-z0-9_]*\}/.test(source)).map(source=>{
  const keys:string[]=[],segments:string[]=[];
  let cursor=0;
  for(const match of source.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)) {
    segments.push(source.slice(cursor,match.index));keys.push(match[1]);cursor=match.index!+match[0].length;
  }
  segments.push(source.slice(cursor));
  return {source,segments,keys};
}).filter(item=>item.source.replace(/\{[^}]*\}/g,'').replace(/[^\p{L}\p{N}]/gu,'').length>=8)
  .sort((a,b)=>b.source.length-a.source.length);

/** Anchored, sequential literal matching: no backtracking on device/provider text. */
function matchTemplate(template:MessageTemplate,raw:string):TranslationParams|undefined {
  const first=template.segments[0],last=template.segments.at(-1)!;
  if(!raw.startsWith(first)||!raw.endsWith(last))return;
  const end=raw.length-last.length,params:TranslationParams={};let cursor=first.length;
  for(let index=0;index<template.keys.length;index++) {
    const separator=template.segments[index+1],final=index===template.keys.length-1;
    // Adjacent captures have no unambiguous boundary; keep the original diagnostic.
    if(!final&&!separator)return;
    const boundary=final?end:raw.indexOf(separator,cursor);
    if(boundary<cursor||boundary>end)return;
    const key=template.keys[index],value=raw.slice(cursor,boundary);
    if(Object.hasOwn(params,key)&&params[key]!==value)return;
    params[key]=value;cursor=boundary+separator.length;
  }
  return params;
}

/** Localize known status/error templates. Unknown diagnostics remain verbatim. */
export function translateMessage(locale:Locale, raw:string):string {
  if(Object.hasOwn(MESSAGES.fr,raw))return translate(locale,raw);
  // Bound pattern work for untrusted provider/device diagnostics.
  if(raw.length>16_384)return raw;
  for(const template of templates) {
    const params=matchTemplate(template,raw);
    if(params)return translate(locale,template.source,params);
  }
  return raw;
}
