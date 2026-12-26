/** Static UI inventory. Reads TS/TSX only; never rewrites application source. */
import ts from 'typescript';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface MessageOccurrence { file:string; line:number; kind:'call'|'jsx'|'attribute'|'display' }
export interface MessageEntry { source:string; occurrences:MessageOccurrence[] }
const attributes=new Set(['title','placeholder','aria-label','alt']);
const displayProperties=new Set(['title','text','confirmLabel','label','detail','message']);
const displayCalls=new Set(['setNotice','setBusy','setError','run']);
export const DEFAULT_UI_FILES=['src/App.tsx','src/ResourceAuditPanel.tsx','src/AIUsagePanel.tsx','src/ValetonBluetoothPanel.tsx','src/ValetonResourceUploadPanel.tsx','src/ValetonResourceDeletePanel.tsx','src/ResourceTargetTransfer.tsx','src/LibraryManager.tsx','src/SettingsPage.tsx','src/Tone3000Settings.tsx','src/Tone3000ConnectionStatus.tsx','src/Tone3000Search.tsx','src/NamCalibrationPanel.tsx','src/LanguageMenu.tsx','src/resource-workflow.ts','src/rig-workflow.ts','src/headrush-name.ts','src/domain.ts','src/catalog.ts','electron/main.ts','electron/tone-session-search.ts','electron/tone3000-auth.ts','electron/nam-calibration-service.ts','electron/nam-calibration.ts'];

DEFAULT_UI_FILES.push('electron/resource-audit.ts','electron/resource-audit-headrush.ts',
  'electron/resource-audit-tone.ts','electron/resource-audit-valeton.ts');
DEFAULT_UI_FILES.push('src/ManualAIPanel.tsx','electron/ai-manual-session.ts');
DEFAULT_UI_FILES.push('src/AIModeSwitch.tsx','src/AIProgressOverlay.tsx', 'src/ai-progress.ts','src/AIProvidersSettings.tsx','src/ai-providers.ts',
  'electron/ai-providers.ts','electron/ai-run.ts');

export function messageText(node:ts.Node):string|undefined {
  if(ts.isStringLiteral(node)||ts.isNoSubstitutionTemplateLiteral(node))return node.text;
  if(ts.isTemplateExpression(node))return node.head.text+node.templateSpans.map((span,index)=>`{p${index}}${span.literal.text}`).join('');
  if(ts.isJsxText(node))return node.text.replace(/\s+/g,' ').trim();
  return undefined;
}

export function messagesFromSource(file:string,text:string):MessageEntry[] {
  const source=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,file.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
  const found=new Map<string,MessageEntry>();
  function add(node:ts.Node,kind:MessageOccurrence['kind']) {
    const value=messageText(node);
    if(!value?.trim()||!/[\p{L}]/u.test(value))return;
    const entry=found.get(value)??{source:value,occurrences:[]};
    entry.occurrences.push({file,line:source.getLineAndCharacterOfPosition(node.getStart(source)).line+1,kind});found.set(value,entry);
  }
  function literals(node:ts.Node,kind:MessageOccurrence['kind']) {
    if(messageText(node)!==undefined){
      add(node,kind);
      if(kind==='display'&&ts.isTemplateExpression(node))for(const span of node.templateSpans)literals(span.expression,kind);
      return;
    }
    // Only literal output branches; identifiers/user values are not translation sources.
    if(ts.isConditionalExpression(node)){literals(node.whenTrue,kind);literals(node.whenFalse,kind);}
    if(ts.isBinaryExpression(node)){literals(node.left,kind);literals(node.right,kind);}
    if(ts.isParenthesizedExpression(node))literals(node.expression,kind);
    if(ts.isSpreadElement(node))literals(node.expression,kind);
    if(ts.isArrayLiteralExpression(node))for(const item of node.elements)literals(item,kind);
  }
  function visit(node:ts.Node):void {
    if(ts.isJsxText(node))add(node,'jsx');
    if(ts.isJsxAttribute(node)&&attributes.has(node.name.getText(source))&&node.initializer){
      if(ts.isJsxExpression(node.initializer)&&node.initializer.expression)literals(node.initializer.expression,'attribute');
      else literals(node.initializer,'attribute');
    }
    if(ts.isJsxExpression(node)&&node.expression&&!ts.isJsxAttribute(node.parent))literals(node.expression,'jsx');
    if(ts.isCallExpression(node)){
      const name=ts.isIdentifier(node.expression)?node.expression.text:'';
      if(['t','translate','translateMessage'].includes(name)&&node.arguments[1])literals(node.arguments[1],'call');
      if(file==='electron/nam-calibration.ts'&&name==='warn'&&node.arguments[1])literals(node.arguments[1],'display');
      if(displayCalls.has(name)&&node.arguments[0])literals(node.arguments[0],'display');
      if((file.startsWith('electron/resource-audit') || file==='electron/main.ts') && ts.isPropertyAccessExpression(node.expression)
        && node.expression.name.text==='push' && node.expression.expression.getText(source).endsWith('warnings')
        && node.arguments[0])literals(node.arguments[0],'display');
      if(file==='src/catalog.ts') {
        if(name==='entry'){if(node.arguments[3])literals(node.arguments[3],'display');if(node.arguments[4])literals(node.arguments[4],'display');}
        if(['knob','choice'].includes(name)&&node.arguments[1])literals(node.arguments[1],'display');
      }
    }
    if(ts.isNewExpression(node)&&node.expression.getText(source)==='Error'&&node.arguments?.[0])literals(node.arguments[0],'display');
    if(ts.isPropertyAssignment(node)&&displayProperties.has(node.name.getText(source).replace(/^['"]|['"]$/g,'')))literals(node.initializer,'display');
    if((file.startsWith('electron/resource-audit') || file==='electron/main.ts') && ts.isPropertyAssignment(node)
      && node.name.getText(source)==='warnings' && ts.isArrayLiteralExpression(node.initializer)) {
      for(const item of node.initializer.elements)literals(item,'display');
    }
    if((file.startsWith('electron/resource-audit') || file==='electron/main.ts') && ts.isVariableDeclaration(node)
      && node.name.getText(source)==='warnings' && node.initializer && ts.isArrayLiteralExpression(node.initializer)) {
      for(const item of node.initializer.elements)literals(item,'display');
    }
    if(ts.isVariableDeclaration(node)&&['RESOURCE_ROLE_LABELS','TARGET_LABELS','sourceLabels'].includes(node.name.getText(source))&&node.initializer&&ts.isObjectLiteralExpression(node.initializer)){
      for(const item of node.initializer.properties)if(ts.isPropertyAssignment(item))literals(item.initializer,'display');
    }
    if(file==='electron/resource-audit-tone.ts' && ts.isVariableDeclaration(node) && node.name.getText(source)==='MESSAGES' && node.initializer) {
      const initializer=ts.isAsExpression(node.initializer)?node.initializer.expression:node.initializer;
      if(ts.isObjectLiteralExpression(initializer))for(const item of initializer.properties)if(ts.isPropertyAssignment(item))literals(item.initializer,'display');
    }
    ts.forEachChild(node,visit);
  }
  visit(source);
  return [...found.values()].sort((a,b)=>a.source.localeCompare(b.source,'fr'));
}

export async function extractMessages(files=DEFAULT_UI_FILES):Promise<MessageEntry[]> {
  const combined=new Map<string,MessageEntry>();
  for(const file of files){
    let content:string;
    try{content=await readFile(file,'utf8');}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
    for(const item of messagesFromSource(file,content)){
      const previous=combined.get(item.source);if(previous)previous.occurrences.push(...item.occurrences);else combined.set(item.source,item);
    }
  }
  return [...combined.values()].sort((a,b)=>a.source.localeCompare(b.source,'fr'));
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const output=process.argv[2]??'artifacts/ui-message-inventory.json';
  const entries=await extractMessages();await mkdir(dirname(resolve(output)),{recursive:true});
  await writeFile(output,JSON.stringify(entries,null,2)+'\n');
  console.log(JSON.stringify({messages:entries.length,file:output,files:DEFAULT_UI_FILES}));
}
