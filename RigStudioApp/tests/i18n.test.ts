import test from 'node:test';
import assert from 'node:assert/strict';
import { LANGUAGES, LOCALES, MESSAGES, isLocale, t, translateMessage } from '../src/i18n.js';
import { UI_ROWS } from '../src/locales/ui.js';
import { extractMessages, messagesFromSource } from '../scripts/extract-ui-messages.js';
import { missingMessages, placeholders } from '../scripts/check-ui-translations.js';
import { localDeviceEquipment } from '../electron/devices.js';
import { tonePresetEquipment } from '../electron/tone-equipment.js';

test('seven languages have real translations for all extracted application messages',async()=>{
  const sources=(await extractMessages()).map(item=>item.source);
  assert.ok(sources.length>500,'coverage must include the real application, not a small fixture');
  for(const [locale,missing]of Object.entries(missingMessages(sources)))assert.deepEqual(missing,[],locale);
  for(const locale of LOCALES) {
    assert.deepEqual(Object.keys(MESSAGES[locale]).sort(),Object.keys(MESSAGES.fr).sort(),locale);
    for(const [source,message]of Object.entries(MESSAGES[locale])) {
      assert.ok(message.trim(),`${locale}: ${source}`);
      assert.deepEqual(placeholders(message),placeholders(source),`${locale}: ${source}`);
    }
    if(locale!=='fr')assert.notEqual(t(locale,'Enregistrer les paramètres'),'Enregistrer les paramètres');
  }
});

test('locale validation and native labels remain stable',()=>{
  assert.deepEqual(LOCALES,['fr','en','zh','ja','es','pt','de']);
  assert.equal(new Set(LANGUAGES.map(language=>language.nativeName)).size,7);
  for(const value of ['EN','en-US','',null,undefined,{},'constructor','__proto__'])assert.equal(isLocale(value),false);
  assert.equal(isLocale('pt'),true);
});

test('French source rows are unique and every column preserves interpolation names',()=>{
  assert.equal(new Set(UI_ROWS.map(row=>row[0])).size,UI_ROWS.length);
  for(const row of UI_ROWS)for(const value of row)assert.deepEqual(placeholders(value),placeholders(row[0]),row[0]);
});

test('named interpolation preserves user values without interpreting braces or markup',()=>{
  assert.equal(t('en','« {p0} » enregistré · révision {p1}',{p0:'<Fender> {p1} $&',p1:7}),'“<Fender> {p1} $&” saved · revision 7');
  assert.equal(t('en','Source {missing}',{}),'Source {missing}');
  assert.equal(t('ja','Never seen {value}',{value:0}),'Never seen 0');
  assert.equal(t('en','constructor'),'constructor');
});

test('runtime status templates match only complete known application messages',()=>{
  assert.equal(translateMessage('de','« My UK800 » enregistré · révision 12'),'„My UK800“ gespeichert · Revision 12');
  assert.equal(translateMessage('en','PDF exporté : C:\\My Files\\Été.pdf'),'PDF exported: C:\\My Files\\Été.pdf');
  const unknown='Raw vendor diagnostic [fatal] {p0}';
  assert.equal(translateMessage('zh',unknown),unknown);
  assert.equal(translateMessage('en','prefix « Amp » enregistré · révision 2'),'prefix « Amp » enregistré · révision 2');
  assert.equal(translateMessage('en','X'.repeat(20_000)),'X'.repeat(20_000));
});

test('AST extraction captures UI text and app notifications without user values',()=>{
  const source="const user={name:'user-owned'}; function X(){setNotice(`Enregistré ${user.name}`); return <button title=\"Fermer\">{t(locale, 'Bonjour {name}', {name:user.name})}Créer</button>}";
  const keys=messagesFromSource('fixture.tsx',source).map(item=>item.source);
  assert.ok(keys.includes('Fermer'));assert.ok(keys.includes('Créer'));assert.ok(keys.includes('Enregistré {p0}'));assert.ok(keys.includes('Bonjour {name}'));
  assert.ok(!keys.includes('user-owned'));
});

test('native equipment descriptions translate while manufacturer references remain intact',()=>{
  const equipment=[...localDeviceEquipment(),...tonePresetEquipment()];
  for(const item of equipment) {
    for(const locale of LOCALES.filter(locale=>locale!=='fr'))assert.notEqual(translateMessage(locale,item.description),item.description,`${locale}: ${item.id}`);
    const origin=/^Référence fabricant : (.*?)\. Paramètres/.exec(item.description)?.[1];
    if(origin)assert.ok(translateMessage('zh',item.description).includes(origin));
  }
  for(const item of tonePresetEquipment())for(const parameter of item.parameters)for(const locale of LOCALES)assert.ok(Object.hasOwn(MESSAGES[locale],parameter.label),`${locale}: ${parameter.label}`);
});

test('hostile repeated separators have bounded translation work without backtracking',()=>{
  const raw='HeadRush : '+' · '.repeat(4_000)+'unrecognized diagnostic';
  const start=performance.now();
  for(let index=0;index<20;index++)assert.equal(translateMessage('ja',raw),raw);
  assert.ok(performance.now()-start<1_000,'literal matching should finish promptly');
});
