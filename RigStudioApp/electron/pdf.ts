import type { Equipment, Rig, ToneResource } from '../src/domain.js';

export const escapeHtml = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g,
  c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));

/** Self-contained, inert print document: no remote images, scripts or active links. */
export function rigHtml(rig: Rig, equipment: Equipment[], resources: ToneResource[]): string {
  const e = escapeHtml;
  const blocks = rig.blocks.map((block, index) => {
    const model = equipment.find(item => item.id === block.equipmentId);
    const resource = resources.find(item => item.id === block.resourceId);
    const settings = Object.entries(block.settings).map(([key,value]) => {
      const parameter = model?.parameters.find(item => item.key === key);
      return `<tr><td>${e(parameter?.label ?? key)}</td><td>${e(value)} ${e(parameter?.unit)}</td></tr>`;
    }).join('');
    return `<section><h2><span>${index+1}</span> ${e(block.name)} <small>${block.enabled?'ACTIF':'BYPASS'}</small></h2>
      <p class="reference">${e(model?.manufacturer)} · ${e(model?.name)} · ${e(model?.category)}</p>
      <table><tbody>${settings}</tbody></table>${resource?`<p><b>Ressource :</b> ${e(resource.name)} (${e(resource.kind)})<br>${e(resource.url)}<br>Créateur : ${e(resource.creator)} · Licence : ${e(resource.license)}</p>`:''}</section>`;
  }).join('');
  const usedResources = resources.filter(r => rig.blocks.some(b=>b.resourceId===r.id));
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
    <style>@page{size:A4;margin:17mm}*{box-sizing:border-box}body{font:11pt Arial,sans-serif;color:#17232b;margin:0;line-height:1.45}header{border-bottom:3px solid #bf6a22;margin-bottom:20px}h1{font-size:25pt;line-height:1.1}h2{font-size:14pt;margin:0 0 5px}h2 span{color:#bf6a22}small,.reference{font-size:9pt;color:#5e6670}section{break-inside:avoid;border:1px solid #d8dee5;border-radius:6px;padding:12px;margin:12px 0}table{border-collapse:collapse;width:100%;font-size:10pt}td{padding:3px 6px;border-bottom:1px solid #edf0f2}td:last-child{text-align:right}p{white-space:pre-wrap;overflow-wrap:anywhere}footer{margin-top:20px;border-top:1px solid #cbd3da;font-size:9pt;color:#5e6670}</style></head><body>
    <header><small>RIGSTUDIO · FICHE DE CONCEPTION</small><h1>${e(rig.name)}</h1><p>${e(rig.description)}</p><small>${e(rig.kind)} · ${e(rig.tags.join(' / '))}</small></header>
    ${blocks}<h2>Notes musicales</h2><p>${e(rig.notes)}</p>
    ${usedResources.length?`<h2>Installation des ressources</h2>${usedResources.map(r=>`<section><b>${e(r.name)}</b>${r.bindings.map(b=>`<p>${e(b.target)} : ${b.slot!==undefined?`slot ${e(b.slot)}`:''} ${e(b.fileName)} — ${b.confirmed?'renseigné par utilisateur':'à confirmer'}<br>${e(b.notes)}</p>`).join('')}</section>`).join('')}`:''}
    <footer>Révision ${e(rig.revision)} · ${e(rig.updatedAt)}<br>Fiche musicale. Les équivalences et limites de chaque appareil doivent être vérifiées avant transfert. Réglages proposés à qualifier à l'écoute.</footer>
    </body></html>`;
}
