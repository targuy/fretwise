import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import ts from 'typescript';

interface DesktopBridge { call(action:string,payload?:unknown):Promise<unknown> }
async function bridge() {
  const output=await build({entryPoints:['electron/preload.ts'],bundle:true,platform:'node',format:'cjs',external:['electron'],write:false});
  let exposed:DesktopBridge|undefined;
  const invoked:{channel:string;action:string;payload:unknown}[]=[];
  runInNewContext(output.outputFiles[0].text,{require:(module:string)=>{
    assert.equal(module,'electron');
    return {contextBridge:{exposeInMainWorld:(name:string,value:DesktopBridge)=>{assert.equal(name,'rigStudio');exposed=value;}},
      ipcRenderer:{invoke:(channel:string,action:string,payload:unknown)=>{invoked.push({channel,action,payload});return Promise.resolve({accepted:action});}}};
  }});
  assert.ok(exposed);return {api:exposed,invoked};
}

test('every UI command crosses the real bundled preload allowlist and has a main dispatcher',async()=>{
  const clientText=await readFile('src/client.ts','utf8'),mainText=await readFile('electron/main.ts','utf8');
  const source=ts.createSourceFile('client.ts',clientText,ts.ScriptTarget.Latest,true),actions=new Set<string>();
  const visit=(node:ts.Node):void=>{
    if(ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==='call'&&node.arguments[0]&&ts.isStringLiteral(node.arguments[0]))actions.add(node.arguments[0].text);
    ts.forEachChild(node,visit);
  };
  visit(source);assert.ok(actions.size>=30,'The test must cover the actual client API.');
  const {api,invoked}=await bridge();
  for(const action of actions) {
    assert.ok(mainText.includes(`case '${action}':`),`Missing main dispatcher for ${action}`);
    const payload={fixture:action};await assert.doesNotReject(api.call(action,payload),`Desktop preload blocks ${action}`);
    assert.deepEqual(invoked.at(-1),{channel:'rigstudio',action,payload});
  }
});

test('desktop bridge keeps unknown commands blocked without invoking Electron',async()=>{
  const {api,invoked}=await bridge();
  for(const action of ['unknown','__proto__','constructor','generateVariants;applyHeadrush'])await assert.rejects(api.call(action),/Action inconnue/);
  assert.equal(invoked.length,0);
});
