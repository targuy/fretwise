/** Exact rectangular crops of user-supplied Valeton Suite sheets. No generated artwork. */
const { app, nativeImage, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const sources = path.join(root, 'design/valeton-models/sources');
const output = path.join(root, 'src/assets/valeton-models');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const sheets = [
  ['amplificator-1','AMP',7,118,48,[0,221,442,663,884,1105],['None','Tweedy','Bellman 59N','Bellman 59B','Dark Twin','Silver Twin','SUPDual CL','SUPDual OD','Foxy 30N','Foxy 30TB','J-120 CL','Match CL','Match OD','L-Star CL','L-Star OD','BogSV CL','BogSV OD','Bog BlueV','Bog BlueM','Bog RedV','Bog RedM','Z38 CL','Z38 OD','Knights CL','Knights CL+','Knights OD','Bad-KT CL','Bad-KT OD','Solo100 CL','Solo100 OD','Solo100 LD','UK 45','UK 45+','UK 45JP','UK 50','UK 50+','UK 50JP','UK SLP','UK 800','UK 900','Flagman 1','Flagman+ 1']],
  ['amplificator-2','AMP',7,91,36,[0,221,442],['Mess2C+ 1','Mess2C+ 2','Mess2C+ 3','Mess4 LD','Mess DualV','Mess DualM','Juice R100','EV 51','Eagle 120','Power LD','Dizz VH','Classic Bass','Foxy Bass','Mess Bass','Mini Bass','Bass Pre','AC Pre']],
  ['cabinet-1','CAB',7,112,39,[0,221,468,689,910,1131],['None','LUX 1x12','TWD LUX 1x12','Twin 2x12','Bellman 4x10','Foxy 1x12','Foxy 2x12','UK 2x12','UK Vintage 4x12','UK Basket 4x12','UK 30 4x12','REV 2x12','J-120 2x12','Bog 2x12','Bog 4x12','L-Star 2x12','Mess 4x12','Dizz 4x12','Eagle 4x12','Flagman 4x12','Solo 4x12','Juice 4x12','Bellman 2x12','AMPG 2x12','AMPG 4x10','AMPG 8x10','MATT 2x12','MATT 2x10','Tracy 4x10','Mess BS 1x12','Mess BS 2x10','AC','OM','JUMBO','Bird','GA','Bogner212E','BognerShiv','CelestionG','DiezelV30','ElectroVoi','EVH5150III']],
  ['cabinet-2','CAB',7,109,26,[0,211],['FenderDelu','FenderSupe','FenderTwin','HiwattFane','JensenP12R','Marshall19','Marshall19','Matchless2','MesaOS412V','MesaOS412V','OrangePPC4','RolandJC12','SoldanoSlo','VoxAC30Blu']],
  ['chorus','MOD',7,128,42,[0,221,442],['None','G-Chorus','C-Chorus','B-Chorus','Jet','B-Jet','V-Roto','Vibrato','O-Phase','Vibe','O-Trem','Sine Trem','Triangle Trem','Bias Trem','Detune','Auto Swell','Hold','Freeze']],
  ['compressor','PRE',7,112,44,[0,221,442,663],['None','COMP','COMP4','Micro Boost','B-Boost','14 Boost','Boost','OD 9','Yellow OD','Penesas','Super OD','Blues OD','T-Wah','A-WAH','Step Filter','OCTA','Pitch','P-Bend','Hammy','Ring Mod','Saturate','AC Sim','H to S','S to H']],
  ['delay','DLY',7,110,50,[0,221,442],['None','BBD Delay S','Digital Delay S','Pure','Tape','Ping Pong','Slapback','Sweep Echo','Ring Echo','Tube','Sweet Echo','999 Echo','Vintage Rack','Rev Echo','Dual Echo']],
  ['drive','DST',5,85,48,[0,221,442,663,884,1105],['None','Green OD','OD 9','Yellow OD','Penesas','Super OD','Scream OD','Blues OD','Force','Tube Clipper','TaiChi OD','Lazaro','Red Haze','Plustortion','SM Dist','Darktale','Chief','La Charger','Flagman Dist','Flex OD','Bass OD','Black Bass','Bass Hammer','Micro Boost','B-Boost','14 Boost','Boost']],
  ['equalier','EQ',5,104,54,[0],['None','Guitar EQ 1','Guitar EQ 2','Bass EQ 1','Mess EQ']],
  ['noise-gate','NR',3,67,41,[0],['Gate 1','Gate 2','Gate 3']],
  ['pedal','WAH',4,80,38,[0],['V-Wah','C-Wah','B-Wah','Hammy']],
  ['reverb','RVB',5,104,37,[0,221,442],['None','Room','Hall','Church','Plate','Spring','Tube Spring','Concert','N-Star','Deepsea','Sweet Space','Shimmer']],
];
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor','1');
app.whenReady().then(async () => {
  const existing = path.join(output, 'manifest.json');
  if (fs.existsSync(existing)) {
    const manifest = JSON.parse(fs.readFileSync(existing, 'utf8'));
    if (Object.values(manifest.assets).some(item => item.sourceKind === 'valeton-suite-native-png')) {
      throw Error('Transparent native originals are already installed. Use import-valeton-native-art.cjs; screenshot extraction would reintroduce opaque backgrounds.');
    }
  }
  fs.mkdirSync(sources,{recursive:true});fs.mkdirSync(output,{recursive:true});
  const assets = {}; let userIrSlot = 0;
  for (const [name,module,columns,firstX,firstY,rows,labels] of sheets) {
    const sourceFile = `${name}.png`, source = path.join(sources,sourceFile);
    if (!fs.existsSync(source)) fs.copyFileSync(path.join(root,'../data/valeton-icons',sourceFile),source);
    const bytes = fs.readFileSync(source), image = nativeImage.createFromBuffer(bytes);
    labels.forEach((label,index) => {
      if (label === 'None') return;
      const row = Math.floor(index / columns), column = index % columns;
      // UI columns are 192 px apart. Include hardware jacks/handles, exclude captions and selection borders.
      const x = firstX + column * 192 - 62, y = firstY + rows[row] - 3;
      const crop = [x,y,124,116];
      const userIr = name === 'cabinet-2' || name === 'cabinet-1' && index >= 36;
      const slot = userIr ? ++userIrSlot : undefined;
      const modelName = userIr ? `USER IR ${slot}` : label;
      const slug = label.toLowerCase().replaceAll('+','-plus').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
      const file = `${module.toLowerCase()}-${userIr ? `user-ir-${String(slot).padStart(2,'0')}-` : ''}${slug}.png`;
      const png = image.crop({x,y,width:124,height:116}).toPNG();fs.writeFileSync(path.join(output,file),png);
      assets[`${module}:${modelName}`] = {file,label,modelName,module,kind:userIr?'user-ir':'native-model',...(userIr?{userIrSlot:slot,labelCompleteness:'screen-truncated-or-unverified'}:{}),sourceFile,sourceSha256:sha(bytes),crop,sha256:sha(png),width:124,height:116};
    });
  }
  const manifest = {schemaVersion:1,provenance:'User-provided Valeton Suite screenshots; exact rectangular crops, source pixels retained.',assets};
  fs.writeFileSync(path.join(output,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  fs.mkdirSync(path.join(root,'artifacts/valeton-models'),{recursive:true});
  const win = new BrowserWindow({show:false,width:1200,height:900,useContentSize:true});
  const entries = Object.entries(assets);
  for(let offset=0;offset<entries.length;offset+=36){
    const cells=entries.slice(offset,offset+36).map(([key,a])=>`<section><img src="data:image/png;base64,${fs.readFileSync(path.join(output,a.file)).toString('base64')}"><span>${key.replaceAll('&','&amp;').replaceAll('<','&lt;')}</span></section>`).join('');
    const html=`<html><style>body{margin:0;background:#1b2738;color:white;font:13px Arial;display:grid;grid-template-columns:repeat(6,200px)}section{height:150px;text-align:center}img{display:block;margin:auto;width:124px;height:116px}span{display:block;margin-top:5px}</style>${cells}</html>`;
    const page=path.join(root,`artifacts/valeton-models/page-${offset/36+1}.html`);fs.writeFileSync(page,html);await win.loadFile(page);await win.webContents.executeJavaScript('Promise.all([...document.images].map(i=>i.decode()))');fs.writeFileSync(page.replace('.html','.png'),(await win.webContents.capturePage()).toPNG());
  }
  console.log(JSON.stringify({icons:entries.length,modules:Object.fromEntries([...new Set(entries.map(([,a])=>a.module))].map(module=>[module,entries.filter(([,a])=>a.module===module).length])),userIrSlots:userIrSlot}));app.quit();
}).catch(error=>{console.error(error);app.exit(1)});
