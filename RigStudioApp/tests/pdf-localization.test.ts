import test from 'node:test';
import assert from 'node:assert/strict';
import { rigHtml } from '../electron/pdf';
import { LOCALES, translate } from '../src/i18n';
import { REFERENCE_CATALOG } from '../src/catalog';
import type { Rig } from '../src/domain';

test('PDF labels follow selected language while user text and model identifiers remain intact',()=>{
  const rig:Rig={id:'locale-rig',name:'Mon son 日本語 <script>unsafe</script>',description:'Personal prose unchanged',kind:'sound',tags:['tag'],
    notes:'Ma note personnelle',revision:3,createdAt:'2026-10-23T10:00:00Z',updatedAt:'2026-10-23T10:00:00Z',
    blocks:[{id:'amp',name:'My amp',equipmentId:'marshall-jcm800',enabled:true,settings:{gain:3}}]};
  for(const locale of LOCALES) {
    const html=rigHtml(rig,REFERENCE_CATALOG,[],undefined,locale);
    assert.ok(html.includes(`lang="${locale}"`));
    assert.ok(html.includes(translate(locale,'RIGSTUDIO · FICHE DE CONCEPTION')));
    assert.ok(html.includes('Mon son 日本語 &lt;script&gt;unsafe&lt;/script&gt;'));
    assert.ok(html.includes('Ma note personnelle'));
    assert.ok(html.includes('JCM800 2203'));
    assert.ok(!html.includes('<script>'));
  }
});

test('manual TONE3000 sheet points to native export without obsolete unsupported-preset claim',()=>{
  const rig:Rig={id:'pdf',name:'Test',description:'',kind:'sound',tags:[],notes:'',revision:0,createdAt:'',updatedAt:'',blocks:[]};
  for(const locale of LOCALES) {
    const html=rigHtml(rig,[],[],'tone3000',locale);
    assert.ok(html.includes(translate(locale,'TONE3000 · fiche de réglages manuelle')));
    assert.ok(html.includes('.t3kpreset'));
    assert.ok(html.includes('%APPDATA%\\TONE3000\\Presets'));
    assert.ok(!html.includes('ne produit pas encore'));
  }
});
