import test from 'node:test';
import { withDecisions } from './ai-fixtures.js';
import assert from 'node:assert/strict';
import { aiStatus, configureAISettings, generateRig } from '../electron/ai.js';
import { REFERENCE_CATALOG } from '../src/catalog.js';
import { makeBlock, type AppSettings, type Locale } from '../src/domain.js';

test('OpenAI and Anthropic mock requests use local preferences and all seven descriptive-output languages',async()=>{
  const original=globalThis.fetch;
  let settings:AppSettings={language:'fr',ownedDevices:['valeton'],revision:2,
    ai:{provider:'openai',openaiModel:'chosen-openai-model',anthropicModel:'chosen-anthropic-model',webSearch:false}};
  const key='synthetic-local-preferences-key-12345';
  configureAISettings({settings:()=>settings,key:()=>key});
  const languages:Record<Locale,[string,string]>={fr:['French','Description française'],en:['English','English description'],
    zh:['Simplified Chinese','中文描述'],ja:['Japanese','日本語の説明'],es:['Spanish','Descripción española'],pt:['Portuguese','Descrição portuguesa'],de:['German','Deutsche Beschreibung']};
  let calls=0;
  try {
    const model=REFERENCE_CATALOG.find(item=>item.id==='marshall-jcm800')!,block=makeBlock(model);
    for(const provider of ['openai','anthropic'] as const)for(const language of Object.keys(languages) as Locale[]) {
      settings={...settings,language,ai:{...settings.ai,provider}};
      globalThis.fetch=(async(url,options)=>{
        calls++;const payload=JSON.parse(String(options?.body)),isOpenAI=provider==='openai';
        assert.equal(url,isOpenAI?'https://api.openai.com/v1/responses':'https://api.anthropic.com/v1/messages');
        assert.equal(payload.model,isOpenAI?'chosen-openai-model':'chosen-anthropic-model');
        assert.equal(payload.tools,undefined);
        // Anthropic splits the cached catalogue, the request rules and the request context.
        const parts=isOpenAI?undefined:payload.messages[0].content as Array<{text:string}>;
        const prompt=isOpenAI?JSON.parse(payload.input[0].content):{...JSON.parse(parts![0].text),...JSON.parse(parts![2].text)};
        assert.equal(prompt.language,language);assert.ok(!JSON.stringify(prompt).includes(key));
        assert.match(isOpenAI?payload.instructions:parts![1].text,new RegExp(`in ${languages[language][0]}`));
        assert.ok(prompt.equipment.some((item:{id:string})=>item.id===model.id));
        const result=withDecisions({name:'TEST',description:languages[language][1],tags:[],notes:languages[language][1],blocks:[block]});
        return new Response(JSON.stringify(isOpenAI?{status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(result)}]}]}:
          {stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify(result)}]}));
      }) as typeof fetch;
      const generated=await generateRig({description:'Describe guitar sound',kind:'sound'},[],REFERENCE_CATALOG);
      assert.equal(generated.description,languages[language][1]);assert.equal(generated.blocks[0].equipmentId,model.id);
      assert.deepEqual(generated.blocks[0].settings,block.settings);assert.ok(!JSON.stringify(generated).includes(key));
      assert.equal(aiStatus().model,provider==='openai'?'chosen-openai-model':'chosen-anthropic-model');
    }
    assert.equal(calls,14);
    settings={...settings,ai:{...settings.ai,provider:'manual'}};
    await assert.rejects(generateRig({description:'No request',kind:'sound'},[],REFERENCE_CATALOG),/Paramètres/);assert.equal(calls,14);
  } finally {globalThis.fetch=original;configureAISettings(undefined);}
});
