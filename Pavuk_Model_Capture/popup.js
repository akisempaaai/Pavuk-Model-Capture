import { texturedGeometryGlb } from './glb-textured.js';
import { binaryStl, objArchive } from './formats.js';
import { language, setLanguage, t, applyStatic, formatNumber } from './i18n.js';

const $=id=>document.getElementById(id);
let tabId=null,candidates=[],scanning=false,exporting=false,scannedFrames=[];
let hi3dAssets=[];let hi3dLastReason='';
const languageSelect=$('language');
languageSelect.value=language();
applyStatic();
// Presentation-only state. Exporters and capture modules remain untouched.
const spiderDownloadIds=new Set();
let spiderPreparing=false;
function refreshSpider(){
  const active=spiderPreparing||spiderDownloadIds.size>0;
  const mascot=$('spiderMascot');
  mascot?.classList.toggle('downloading',active);
  mascot?.setAttribute('aria-label',active?t('mascotBusy'):t('mascotIdle'));
}
const status=text=>$('status').textContent=text;
const format=()=>$('format').value;
function localizeExporterReport(report){
  const stl=/^STL: ([\d\s,.\u00a0]+) треугольников;/.exec(report);
  if(stl)return t('stlReport',{triangles:stl[1]});
  const obj=/^OBJ \+ MTL: ([\d\s,.\u00a0]+) треугольников, PNG: (\d+)/.exec(report);
  if(obj)return t('objReport',{triangles:obj[1],png:obj[2]});
  return report;
}
function meshMeta(mesh){
  if(!mesh)return '';
  const tex=mesh.hasTexture?(mesh.hasUV?t('materialMap'):t('noUV')):t('noTexture');
  return `${formatNumber(mesh.triangles)} ${t('trianglesShort')} · ${mesh.engine||'Three.js'}${tex}`;
}
function updateMeshMetaLabels(){
  for(const meta of document.querySelectorAll('#choices .meta')){
    meta.textContent=meshMeta(candidates[Number(meta.dataset.meshIndex)]);
  }
}
function updateHi3dHint(){
  if($('hi3dPanel').hidden)return;
  $('hi3dHint').textContent=hi3dAssets.length?t('hiFound'):(hi3dLastReason?hi3dLastReason+' ':'')+t('hiNotFound');
}
function selectedMeshes(){
  return [...$('choices').querySelectorAll('input:checked')]
    .map(input=>candidates[Number(input.value)]).filter(Boolean)
    .map(({frameId,scene,id})=>({frameId,scene,id}));
}
function updateButtons(){
  const sel=selectedMeshes(),stl=format()==='stl';
  $('export').disabled=scanning||exporting||!sel.length;
  $('scan').disabled=scanning||exporting;
  $('selftest').disabled=scanning||exporting;
  $('textures').disabled=stl;
  $('textureHint').textContent=t(stl?'textureStl':'textureAvailable');
  $('export').textContent=t('download',{type:format()==='obj'?'OBJ + MTL (ZIP)':format().toUpperCase()});
  $('count').textContent=t('count',{selected:formatNumber(sel.length),total:formatNumber(candidates.length)});
}
function explain(error){
  const text=String(error?.message||error||t('unknownError'));
  if(/Cannot access contents of url|Cannot access a chrome|Cannot access.*page|The extensions gallery/i.test(text))return t('noAccess');
  if(/No tab with id|tab was closed|Frame.*removed|Cannot find frame/i.test(text))return t('frameReload');
  return text;
}
async function activeTab(){
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  if(!Number.isInteger(tab?.id))throw new Error(t('noTab'));
  if(tab.url && !/^https?:\/\//i.test(tab.url) && !/^file:\/\//i.test(tab.url))throw new Error(t('internalTab'));
  return tab;
}
async function inPage(frameId, action,arg){
  const results=await chrome.scripting.executeScript({
    target:{tabId,frameIds:[frameId]},world:'MAIN',
    func:async (action,arg)=>{
      try{
        if(action==='hi3dAssets'){
          const store=window[Symbol.for('pavuk.hi3d.assets.v1')];
          if(!store?.list) return {value:{assets:[],reason:'Hi3D-сканер ещё не был загружен: обнови страницу после установки расширения.'}};
          return {value:store.list()};
        }
        const api=window[Symbol.for('meshy2glb.capture.v1')];
        if(!api)throw new Error('Скрипт не найден: повтори сканирование');
        return {value:action==='scan'?api.scan():await api.export(arg.selection,arg.options)};
      }catch(e){return {error:String(e?.message||e)};}
    },args:[action,arg??null]
  });
  const r=results?.[0]?.result;
  if(!r||r.error)throw new Error(r?.error||t('noGeometry'));
  return r.value;
}
async function injectAccessibleFrames(){
  // activeTab grants access to the top page and potentially same-origin frames.
  // Try allFrames, but recover gracefully when Opera rejects a cross-origin iframe.
  try{
    const results=await chrome.scripting.executeScript({target:{tabId,allFrames:true},world:'MAIN',files:['page-bundle.js']});
    const frameIds=[...new Set(results.map(r=>r.frameId).filter(Number.isInteger))];
    if(frameIds.length)return frameIds;
  }catch(e){
    // Full frame injection can be rejected if one iframe is not authorized.
  }
  await chrome.scripting.executeScript({target:{tabId},world:'MAIN',files:['page-bundle.js']});
  return [0];
}
async function startScan(){
  if(scanning||exporting)return;
  scanning=true;$('toolbar').hidden=true;
  $('hi3dPanel').hidden=true;hi3dAssets=[];hi3dLastReason='';
  $('choices').replaceChildren();candidates=[];scannedFrames=[];updateButtons();
  status(t('scanning'));
  try{
    const tab=await activeTab();tabId=tab.id;
    const ids=await injectAccessibleFrames();let reasons=[],engines=new Set();
    for(const frameId of ids){
      try{
        const r=await inPage(frameId,'scan');scannedFrames.push(frameId);
        (r.engines||[]).forEach(e=>engines.add(e));
        for(const mesh of r.meshes||[])candidates.push({...mesh,frameId});
        if(!r.meshes?.length){
          const v=r.vue||{};
          const vueInfo=v.apps?t('vueInfo',{apps:v.apps,components:v.components||0,providers:v.providers||0,canvasComponents:v.canvasComponents||0,contexts:v.contexts||0}):'';
          reasons.push(t('frameInfo',{frame:frameId,canvas:r.canvases??0,roots:r.roots??0,visited:r.visited??0,vue:vueInfo}));
        }
        if(r.limited)reasons.push(t('frameLimited',{frame:frameId}));
      }catch(e){reasons.push(t('frameError',{frame:frameId,error:explain(e)}));}
    }
    // Hi3D adapter: inspect only resources the site actually loaded.
    // Do not alter or bypass Meshy/Tripo scene discovery or export handlers.
    const hi3d=/^(?:[^.]+\.)*hi3d\.ai$/i.test(new URL(tab.url).hostname);
    let hi3dDiag='';
    if(hi3d){
      $('hi3dPanel').hidden=false;
      let found=0,reason='';
      const diagnostic={fetch:0,xhr:0,performance:0,dom:0,otherBinary:0};
      const seen=new Set();
      for(const frameId of ids){
        try{
          const info=await inPage(frameId,'hi3dAssets');
          reason=info.reason||'';
          for(const k of Object.keys(diagnostic))diagnostic[k]+=Number(info.stats?.[k]||0);
          for(const entry of info.assets||[]){
            if(!entry.url||seen.has(entry.url))continue;
            seen.add(entry.url);found++;
            hi3dAssets.push(entry);
          }
        }catch(e){reason=explain(e);}
      }
      const select=$('hi3dFile');select.replaceChildren();
      for(const [index,entry] of hi3dAssets.entries()){
        const option=document.createElement('option');option.value=String(index);
        let host='';try{const u=new URL(entry.url);host=u.hostname;}catch{}
        option.textContent=`${entry.format.toUpperCase()} · ${host} · ${entry.source}`;
        select.append(option);
      }
      $('hi3dSave').disabled=!hi3dAssets.length;
      hi3dLastReason=reason;updateHi3dHint();
      hi3dDiag='\n'+t('hiDiag',{count:found,fetch:diagnostic.fetch,xhr:diagnostic.xhr,performance:diagnostic.performance,otherBinary:diagnostic.otherBinary});
    }
    if(candidates.length>1500)throw new Error(t('tooManyMeshes'));
    for(const [i,mesh] of candidates.entries()){
      const label=document.createElement('label'),checkbox=document.createElement('input');
      checkbox.type='checkbox';checkbox.value=String(i);checkbox.addEventListener('change',updateButtons);
      const content=document.createElement('span'),title=document.createElement('span'),meta=document.createElement('span');
      title.textContent=mesh.name;meta.className='meta';
      meta.dataset.meshIndex=String(i);
      meta.textContent=meshMeta(mesh);
      content.append(title,meta);label.append(checkbox,content);$('choices').append(label);
    }
    $('toolbar').hidden=!candidates.length;
    if(candidates.length===1)$('choices').querySelector('input').checked=true;
    status((candidates.length
      ? t('found',{count:candidates.length,engines:[...engines].join(', ')||t('enginesUnknown')})+
        (reasons.length?'\n'+reasons.slice(0,3).join('\n'):'')
      : t('noGeometry',{reasons:reasons.slice(0,5).join('\n')})) + hi3dDiag);
  }catch(e){status(t('scanError',{error:explain(e)}));}
  finally{scanning=false;updateButtons();}
}
async function download(data,mime,filename,report){
  const url=URL.createObjectURL(new Blob([data],{type:mime}));
  try{
    const id=await chrome.downloads.download({url,filename,conflictAction:'uniquify',saveAs:false});
    if(!Number.isInteger(id))throw new Error(t('downloadNotConfirmed'));
    spiderDownloadIds.add(id);refreshSpider();
    status(report+'\n'+t('downloadQueued'));
    const listener=delta=>{
      if(delta.id!==id||!delta.state)return;
      if(delta.state.current==='complete')status(report+'\n'+t('downloadComplete'));
      if(delta.state.current==='interrupted')status(report+'\n'+t('downloadInterrupted'));
      chrome.downloads.onChanged.removeListener(listener);
      spiderDownloadIds.delete(id);refreshSpider();
      URL.revokeObjectURL(url);
    };
    chrome.downloads.onChanged.addListener(listener);
    return id;
  }catch(e){URL.revokeObjectURL(url);throw e;}
}
async function startExport(){
  if(exporting||scanning)return;
  const selected=selectedMeshes();if(!selected.length)return;
  const type=format(),textures=$('textures').checked&&type!=='stl';
  const estimatedTriangles=selected.reduce((sum,m)=>sum+Number(m?.triangles||0),0);
  if(estimatedTriangles>10000000){
    status(t('tooManyTriangles',{count:formatNumber(estimatedTriangles)}));return;
  }
  exporting=true;spiderPreparing=true;refreshSpider();updateButtons();status(t('reading',{count:formatNumber(estimatedTriangles)}) +
    (estimatedTriangles>=3000000?'\n'+t('large'):''));
  try{
    const tab=await activeTab();if(tab.id!==tabId)throw new Error(t('tabChanged'));
    const groups=new Map();
    for(const item of selected){if(!groups.has(item.frameId))groups.set(item.frameId,[]);groups.get(item.frameId).push({scene:item.scene,id:item.id});}
    const allMeshes=[];const warns=[];let imagesFailed=0;
    for(const [frameId,selection] of groups){
      const data=await inPage(frameId,'export',{selection,options:{textures,format:type}});
      allMeshes.push(...data.meshes);warns.push(...(data.warnings||[]));imagesFailed+=data.failedTextures||0;
    }
    status(t('assembling',{type:type.toUpperCase()}));
    let packed;
    if(type==='stl')packed=binaryStl(allMeshes);
    else if(type==='obj')packed=objArchive(allMeshes,{includeTextures:textures});
    else {
      const glb=texturedGeometryGlb(allMeshes,{includeTextures:textures});
      packed={data:new Uint8Array(glb.buffer),extension:'glb',mime:'model/gltf-binary',
        report:t('glbReport',{materials:glb.materialCount,textures:glb.textureCount})};
    }
    const lines=[localizeExporterReport(packed.report),t('size',{size:(packed.data.byteLength/1048576).toFixed(2)})];
    if(imagesFailed)lines.push(t('failedImages',{count:imagesFailed}));
    if(warns.length)lines.push(t('warnings',{items:[...new Set(warns)].slice(0,10).join('\n• ')}));
    await download(packed.data,packed.mime,`PavukModels/model-${Date.now()}.${packed.extension}`,lines.join('\n'));
    candidates=[];$('choices').replaceChildren();$('toolbar').hidden=true;
  }catch(e){status(t('exportError',{error:explain(e)}));}
  finally{exporting=false;spiderPreparing=false;refreshSpider();updateButtons();}
}
$('language').addEventListener('change',ev=>{setLanguage(ev.target.value);applyStatic();updateButtons();updateMeshMetaLabels();updateHi3dHint();refreshSpider();status(t('langChanged'));});
$('scan').addEventListener('click',startScan);
$('selectAll').addEventListener('click',()=>{for(const i of $('choices').querySelectorAll('input'))i.checked=true;updateButtons();});
$('clear').addEventListener('click',()=>{for(const i of $('choices').querySelectorAll('input'))i.checked=false;updateButtons();});
$('textures').addEventListener('change',updateButtons);
$('format').addEventListener('change',updateButtons);
$('export').addEventListener('click',startExport);
$('selftest').addEventListener('click',async()=>{
  if(scanning||exporting)return;
  exporting=true;spiderPreparing=true;refreshSpider();updateButtons();status(t('testing'));
  try{
    const canvas=document.createElement('canvas');canvas.width=4;canvas.height=4;
    const ctx=canvas.getContext('2d');if(!ctx)throw new Error(t('canvasNotAvailable'));
    ctx.fillStyle='#ff8c36';ctx.fillRect(0,0,2,4);ctx.fillStyle='#222';ctx.fillRect(2,0,2,2);ctx.fillStyle='#fff';ctx.fillRect(2,2,2,2);
    const mesh={name:'Pavuk Texture Test',positions:[0,0,0,1,0,0,1,1,0,0,1,0],indices:[0,1,2,0,2,3],
      uvs:[0,1,1,1,1,0,0,0],normals:[0,0,1,0,0,1,0,0,1,0,0,1],
      material:{name:'Black Orange White',color:[1,1,1],opacity:1,metalness:0,roughness:1,map:canvas.toDataURL('image/png'),doubleSided:true}};
    const type=format();let packed;
    if(type==='stl')packed=binaryStl([mesh]);
    else if(type==='obj')packed=objArchive([mesh]);
    else{const r=texturedGeometryGlb([mesh]);if(r.textureCount!==1)throw new Error(t('pngNotEmbedded'));
      packed={data:new Uint8Array(r.buffer),extension:'glb',mime:'model/gltf-binary',report:t('testGlbReport')};}
    await download(packed.data,packed.mime,`PavukModels/test-${type}.${packed.extension}`,t('testCreated',{type:type.toUpperCase()})+'\n'+localizeExporterReport(packed.report));
  }catch(e){status(t('testError',{error:explain(e)}));}
  finally{exporting=false;spiderPreparing=false;refreshSpider();updateButtons();}
});
updateButtons();

// Hi3D adapter: download an observed model-file URL with browser's own permissions.
// No cookie access, private API calls, network interception, or artificial URLs.
$('hi3dSave').addEventListener('click',async()=>{
  const item=hi3dAssets[Number($('hi3dFile').value)];if(!item)return;
  const button=$('hi3dSave');button.disabled=true;spiderPreparing=true;refreshSpider();
  try{
    const tab=await activeTab();
    if(tab.id!==tabId||!/(^|\.)hi3d\.ai$/i.test(new URL(tab.url).hostname)){
      throw new Error(t('hiGoBack'));
    }
    const url=new URL(item.url);
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password){
      throw new Error(t('hiBadUrl'));
    }
    const ext=/^(glb|gltf|obj|stl|3mf|fbx|usdz|ply)$/.test(item.format)?item.format:'glb';
    const name=`PavukModels/Hi3D-model-${Date.now()}.${ext}`;
    const id=await chrome.downloads.download({url:url.href,filename:name,saveAs:false,conflictAction:'uniquify'});
    if(!Number.isInteger(id))throw new Error(t('hiDownloadNotAccepted'));
    spiderDownloadIds.add(id);refreshSpider();
    status(t('hiQueued',{type:ext.toUpperCase()}));
    const listener=delta=>{
      if(delta.id!==id||!delta.state)return;
      if(delta.state.current==='complete')status(t('hiComplete'));
      if(delta.state.current==='interrupted')status(t('hiInterrupted',{error:delta.error?.current?` (${delta.error.current})`:''}));
      chrome.downloads.onChanged.removeListener(listener);
      spiderDownloadIds.delete(id);refreshSpider();
    };
    chrome.downloads.onChanged.addListener(listener);
  }catch(e){status(t('hiError',{error:explain(e)}));}
  finally{button.disabled=false;spiderPreparing=false;refreshSpider();}
});
