/** Verify the NSIS release payload against the compiled application and pinned resources. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile,readdir,stat,writeFile } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { extractFile,listPackage } from '@electron/asar';

const root=resolve(import.meta.dirname,'..');
const packageInfo=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
const release=join(root,'release',packageInfo.version),resources=join(release,'win-unpacked','resources');
const archive=join(resources,'app.asar');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const packaged=JSON.parse(extractFile(archive,'package.json').toString('utf8'));
assert.equal(packaged.version,packageInfo.version);
assert.ok(!listPackage(archive).some(name=>/(?:^|[\\/])(?:library\.sqlite|settings\.json|ai-credentials\.json|artifacts)(?:[\\/]|$)/.test(name)),'Personal data must not be packaged');
let applicationFiles=0,referenceFiles=0,nativeFiles=0;
async function visit(directory,action,prefix='') {
  for(const entry of await readdir(directory,{withFileTypes:true})) {
    const relative=prefix?`${prefix}/${entry.name}`:entry.name;
    if(entry.isDirectory())await visit(join(directory,entry.name),action,relative);
    else if(entry.isFile())await action(relative,await readFile(join(directory,entry.name)));
    else throw new Error(`Unexpected payload entry: ${relative}`);
  }
}
for(const directory of ['dist','dist-electron'])await visit(join(root,directory),async(name,bytes)=>{
  assert.equal(hash(extractFile(archive,join(directory,name))),hash(bytes),`Application mismatch: ${name}`);applicationFiles++;
});
await visit(join(root,'native-dist','headrush-worker'),async(name,bytes)=>{
  assert.equal(hash(await readFile(join(resources,'native',name))),hash(bytes),`Native mismatch: ${name}`);nativeFiles++;
});
await visit(join(root,'resources','valeton-gp150'),async(name,bytes)=>{
  assert.equal(hash(await readFile(join(resources,'references','valeton-gp150',name))),hash(bytes),`Reference mismatch: ${name}`);referenceFiles++;
});
const installer=join(release,`RigStudio Setup ${packageInfo.version}.exe`),bytes=await readFile(installer);
assert.equal(bytes.subarray(0,2).toString(),'MZ');
assert.ok((await stat(installer)).size>100_000_000);
const proof={ok:true,version:packageInfo.version,installer,bytes:bytes.length,sha256:hash(bytes),applicationFiles,nativeFiles,referenceFiles,
  packageMatchesBuild:true,personalDataIncluded:false,installed:false};
await writeFile(join(root,'artifacts',`release-${packageInfo.version}-proof.json`),JSON.stringify(proof,null,2));
console.log(JSON.stringify(proof));
