import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { rigHtml } from '../electron/pdf.js';
import type { Rig } from '../src/domain.js';
test('PDF document escapes user markup and shows disabled settings',()=>{
 const rig:Rig={id:'test',revision:0,name:'<script>alert(1)</script>',description:'A&B',kind:'sound',tags:[],notes:'Essai',createdAt:'2026-10-23T00:00:00Z',updatedAt:'2026-10-23T00:00:00Z',blocks:[{id:'b',equipmentId:'x',name:'<img src=x>',enabled:false,settings:{Gain:3}}]};
 const html=rigHtml(rig,[],[]);
 assert.ok(html.includes('&lt;script&gt;'));assert.ok(!html.includes('<script>'));
 assert.ok(html.includes('BYPASS'));assert.ok(html.includes('Gain'));assert.ok(html.includes('A&amp;B'));
});
