// Pavuk Model Capture v1.1.0 — Hi3D-specific read-only model resource discovery.
// ONLY active on *.hi3d.ai. Does not read auth, intercept model bytes,
// access hidden/private APIs, transmit telemetry, or modify HTTP responses.
(() => {
  'use strict';
  if (!/(^|\.)hi3d\.ai$/i.test(location.hostname)) return;
  const KEY = Symbol.for('pavuk.hi3d.assets.v1');
  if (window[KEY]) return;
  const formats = new Set(['glb','gltf','obj','stl','3mf','fbx','usdz','ply']);
  const items = new Map();
  const stats = {fetch:0,xhr:0,performance:0,dom:0,recognized:0,otherBinary:0};
  const acceptMime = /^(model\/(?:gltf-binary|gltf\+json|obj|stl|vnd\.usdz\+zip)|application\/(?:gltf-buffer|sla|vnd\.ms-package\.3dmanufacturing-3dmodel\+xml))(?:\s*;|$)/i;
  const mimeFmt = {'model/gltf-binary':'glb','model/gltf+json':'gltf','model/obj':'obj','model/stl':'stl','application/sla':'stl','application/gltf-buffer':'glb','model/vnd.usdz+zip':'usdz'};
  function formatOf(raw, type='') {
    const ct = String(type||'').split(';')[0].trim().toLowerCase();
    if (mimeFmt[ct]) return mimeFmt[ct];
    if (ct === 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml') return '3mf';
    try {
      const url=new URL(raw,location.href);
      const path=decodeURIComponent(url.pathname);
      const ext=path.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
      if(formats.has(ext)) return ext;
      for(const key of ['filename','file','name','format','ext','download']) {
        const value=url.searchParams.get(key)||'';
        const fromExt=value.match(/\.([a-z0-9]{2,5})(?:$|[?#])/i)?.[1]?.toLowerCase();
        if(formats.has(fromExt)) return fromExt;
        if(formats.has(value.toLowerCase())) return value.toLowerCase();
      }
    } catch {}
    return null;
  }
  function record(raw,type='',source='other',size=null) {
    if(!raw || typeof raw!=='string')return;
    let url;
    try {url=new URL(raw,location.href)}catch{return}
    if(!['https:','http:'].includes(url.protocol))return;
    // No javascript:, data:, extensions, page credentials, or local network URLs.
    if(url.username||url.password)return;
    const fmt=formatOf(url.href,type);
    if(!fmt){if(/application\/octet-stream/i.test(String(type)))stats.otherBinary++;return;}
    // Security: do not enumerate guessed files; only retain observed page resources.
    const key=url.href;
    if(!items.has(key) && items.size>=80)return;
    if(!items.has(key))stats.recognized++;
    items.set(key,{url:key,format:fmt,source,type:String(type).slice(0,100),size:Number.isFinite(size)?size:null});
  }
  function scanPerformance() {
    try {
      const entries=performance.getEntriesByType('resource');
      for(const e of entries) {stats.performance++;record(e.name,'','performance',e.transferSize||null);}
    }catch{}
  }
  function scanDom() {
    try {
      const elements=document.querySelectorAll('a[href],model-viewer[src],source[src],[data-model-url],[data-glb-url],[data-src]');
      for(const el of elements) {
        stats.dom++;
        for(const attr of ['href','src','data-model-url','data-glb-url','data-src']) {
          const value=el.getAttribute(attr);if(value)record(value,'','dom');
        }
      }
    }catch{}
  }
  try {
    const nativeFetch=window.fetch;
    if(typeof nativeFetch==='function'){
      window.fetch=function(...args){
        const result=nativeFetch.apply(this,args);
        try { Promise.resolve(result).then(response=>{
          stats.fetch++;
          const target=response?.url || (typeof args[0]==='string'?args[0]:args[0]?.url);
          record(target,response?.headers?.get('content-type')||'','fetch',Number(response?.headers?.get('content-length'))||null);
        }).catch(()=>{}); }catch{}
        return result;
      };
    }
  } catch {}
  try {
    const nativeOpen=XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open=function(method,url,...args){
      this.addEventListener('loadend',()=>{
        try{stats.xhr++;record(this.responseURL||String(url),this.getResponseHeader('content-type')||'','xhr',Number(this.getResponseHeader('content-length'))||null)}catch{}
      },{once:true});
      return nativeOpen.call(this,method,url,...args);
    };
  }catch{}
  try{
    if(typeof PerformanceObserver==='function'){
      const observer=new PerformanceObserver(list=>{
        for(const e of list.getEntries()){stats.performance++;record(e.name,'','performance',e.transferSize||null);}
      });
      observer.observe({type:'resource',buffered:true});
    }
  }catch{}
  Object.defineProperty(window,KEY,{value:Object.freeze({
    list() {
      scanPerformance();scanDom();
      return {
        assets:[...items.values()].map((a,i)=>({id:i,format:a.format,source:a.source,url:a.url,size:a.size})),
        stats:{...stats},site:location.hostname
      };
    }
  }),writable:false,configurable:false});
})();
