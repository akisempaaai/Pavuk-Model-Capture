// Additional authorized geometry exports. No network/API access.
import { validateMeshes } from './glb.js';

const encoder = new TextEncoder();
const MAX_TRIANGLES = 10000000;
const basename = (s) => String(s || 'Mesh').replace(/[\r\n\\/\0]/g, '_').slice(0, 96);
const safeFloat = n => Number.isFinite(n) ? Number(n) : 0;
const fmt = n => safeFloat(n).toPrecision(9).replace(/\.?0+($|e)/, '$1');

export function binaryStl(meshes) {
  const triangles=validateMeshes(meshes,MAX_TRIANGLES);
  const data=new ArrayBuffer(84+triangles*50);
  const out=new DataView(data), header=encoder.encode('Pavuk Hub Opera geometry STL; units are scene units');
  new Uint8Array(data).set(header.slice(0,80),0);
  out.setUint32(80,triangles,true);
  let off=84;
  for(const mesh of meshes){
    const p=mesh.positions, indices=mesh.indices??Array.from({length:p.length/3},(_,i)=>i);
    for(let i=0;i<indices.length;i+=3){
      const i0=3*indices[i],i1=3*indices[i+1],i2=3*indices[i+2];
      const a=[p[i0],p[i0+1],p[i0+2]],b=[p[i1],p[i1+1],p[i1+2]],c=[p[i2],p[i2+1],p[i2+2]];
      const u=b.map((v,j)=>v-a[j]),v=c.map((x,j)=>x-a[j]);
      const normal=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
      const length=Math.hypot(...normal);const n=length>1e-20?normal.map(x=>x/length):[0,0,0];
      for(const f of [...n,...a,...b,...c]){out.setFloat32(off,f,true);off+=4;}
      out.setUint16(off,0,true);off+=2;
    }
  }
  if(off!==data.byteLength)throw new Error('Неверный размер STL');
  return {data:new Uint8Array(data), extension:'stl', mime:'model/stl', report:`STL: ${triangles.toLocaleString('ru-RU')} треугольников; без цветов и текстур.`};
}

function png(dataURL) {
  if(!dataURL?.startsWith('data:image/png;base64,'))return null;
  const s=atob(dataURL.slice('data:image/png;base64,'.length));
  if(s.length<24||s.length>32*1024*1024)throw new Error('Повреждённая или слишком большая PNG-текстура');
  const a=new Uint8Array(s.length);for(let i=0;i<s.length;i++)a[i]=s.charCodeAt(i);
  if(a[0]!==137||a[1]!==80||a[2]!==78||a[3]!==71)throw new Error('Некорректные байты PNG');
  return a;
}
function crc32(bytes){
  let c=0xffffffff;
  for(const b of bytes){c^=b;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);}
  return (c^0xffffffff)>>>0;
}
function packZip(files) {
  // ZIP STORE (no compression), each entry < 4 GiB. No external package or CDN.
  const local=[],central=[];
  let offset=0;
  for(const [name,body] of files){
    const data=body instanceof Uint8Array?body:encoder.encode(body),fn=encoder.encode(name),crc=crc32(data);
    if(data.length>0xffffffff||offset>0xffffffff)throw new Error('Архив слишком большой');
    const h=new Uint8Array(30+fn.length),d=new DataView(h.buffer);
    d.setUint32(0,0x04034b50,true);d.setUint16(4,20,true);d.setUint16(6,0x0800,true);
    d.setUint32(14,crc,true);d.setUint32(18,data.length,true);d.setUint32(22,data.length,true);
    d.setUint16(26,fn.length,true);h.set(fn,30);
    local.push(h,data);
    const ch=new Uint8Array(46+fn.length),cd=new DataView(ch.buffer);
    cd.setUint32(0,0x02014b50,true);cd.setUint16(4,20,true);cd.setUint16(6,20,true);
    cd.setUint16(8,0x0800,true);cd.setUint32(16,crc,true);
    cd.setUint32(20,data.length,true);cd.setUint32(24,data.length,true);
    cd.setUint16(28,fn.length,true);cd.setUint32(42,offset,true);ch.set(fn,46);
    central.push(ch);offset+=h.length+data.length;
  }
  const centralSize=central.reduce((n,a)=>n+a.length,0);
  const total=offset+centralSize+22;
  if(total>0xffffffff||files.length>65535)throw new Error('ZIP слишком большой');
  const end=new Uint8Array(22),ed=new DataView(end.buffer);
  ed.setUint32(0,0x06054b50,true);ed.setUint16(8,files.length,true);
  ed.setUint16(10,files.length,true);ed.setUint32(12,centralSize,true);ed.setUint32(16,offset,true);
  const zip=new Uint8Array(total);let at=0;
  for(const block of [...local,...central,end]){zip.set(block,at);at+=block.length;}
  if(at!==total)throw new Error('Ошибка упаковки ZIP');
  return zip;
}

export function objArchive(meshes,{includeTextures=true}={}){
  const tri=validateMeshes(meshes,MAX_TRIANGLES);
  const obj=['# Pavuk Hub authorized viewer geometry OBJ','mtllib model.mtl'];
  const mtl=['# Materials in standard MTL format'];
  const files=[];const images=new Map();let vOff=1,vtOff=1,vnOff=1;
  for(let m=0;m<meshes.length;m++){
    const mesh=meshes[m],name=basename(mesh.name),p=mesh.positions,inds=mesh.indices??Array.from({length:p.length/3},(_,i)=>i);
    const uv=mesh.uvs?.length===p.length/3*2?mesh.uvs:null;
    const norms=mesh.normals?.length===p.length?mesh.normals:null;
    const colors=mesh.colors?.length===p.length/3*4?mesh.colors:null;
    const mat=mesh.material||{};
    const mn=`material_${String(m+1).padStart(3,'0')}`;
    obj.push(`o part_${m+1}_${name.replace(/\s+/g,'_')}`,`usemtl ${mn}`);
    mtl.push(`newmtl ${mn}`);
    const col=Array.isArray(mat.color)?mat.color:[1,1,1];
    mtl.push(`Kd ${fmt(col[0])} ${fmt(col[1])} ${fmt(col[2])}`);
    mtl.push(`d ${fmt(Math.max(0,Math.min(1,mat.opacity??1)))}`);
    mtl.push(`Ns ${fmt(Math.max(0,1000*(1-(mat.roughness??1))))}`);
    function texture(prop,keyword){
      if(!includeTextures||!uv)return;
      const src=mat[prop],raw=png(src);
      if(!raw)return;
      let file=images.get(src);
      if(!file){file=`textures/image_${String(images.size+1).padStart(3,'0')}.png`;images.set(src,file);files.push([file,raw]);}
      mtl.push(`${keyword} ${file}`);
    }
    texture('map','map_Kd');texture('normalMap','map_Bump');texture('emissiveMap','map_Ke');
    for(let i=0;i<p.length;i+=3){
      const j=i/3;
      // Extended OBJ vertex RGB is widely understood, but not universally portable.
      obj.push(colors?`v ${fmt(p[i])} ${fmt(p[i+1])} ${fmt(p[i+2])} ${fmt(colors[j*4])} ${fmt(colors[j*4+1])} ${fmt(colors[j*4+2])}`:`v ${fmt(p[i])} ${fmt(p[i+1])} ${fmt(p[i+2])}`);
    }
    if(uv)for(let i=0;i<uv.length;i+=2)obj.push(`vt ${fmt(uv[i])} ${fmt(uv[i+1])}`);
    if(norms)for(let i=0;i<norms.length;i+=3)obj.push(`vn ${fmt(norms[i])} ${fmt(norms[i+1])} ${fmt(norms[i+2])}`);
    for(let i=0;i<inds.length;i+=3){
      const corners=inds.slice(i,i+3).map(j=>{
        const v=vOff+j,vt=uv?vtOff+j:null,vn=norms?vnOff+j:null;
        return vt&&vn?`${v}/${vt}/${vn}`:vt?`${v}/${vt}`:vn?`${v}//${vn}`:`${v}`;
      });
      obj.push('f '+corners.join(' '));
    }
    vOff+=p.length/3;if(uv)vtOff+=uv.length/2;if(norms)vnOff+=norms.length/3;
    mtl.push('');
  }
  files.unshift(['model.mtl',mtl.join('\n')+'\n']);files.unshift(['model.obj',obj.join('\n')+'\n']);
  return {data:packZip(files),extension:'zip',mime:'application/zip',report:`OBJ + MTL: ${tri.toLocaleString('ru-RU')} треугольников, PNG: ${images.size}. Сохранено одним ZIP-архивом.`};
}
