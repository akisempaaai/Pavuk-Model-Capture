// Opera Edition 1.0.0: exposed scene snapshot and readable material textures only.
// Derived from Amal-David/meshy2glb src/discovery.js and src/snapshot.js (MIT).
(() => {
  'use strict';
  const CAPTURE_KEY=Symbol.for('meshy2glb.capture.v1');
  const SCENE_KEY=Symbol.for('meshy2glb.scene');
  const LIMIT_TRIANGLES=10000000;
  const MAX_IMAGES=32;
  const MAX_TEXTURE_PIXELS=4096*4096;
  const MAX_IMAGE_SIDE=4096;
  const MAX_TEXTURE_DATA_CHARS=32*1024*1024;
  const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];

  function getOwn(o,k) { try { return Object.getOwnPropertyDescriptor(o,k)?.value; } catch { return undefined; } }
  // v1.0: Focused-first traversal fixes missed scenes behind large application
  // objects, key order > 200 and deep React/Vue wrappers. No private API calls.
  function discoverScenes(roots,{maxNodes=40000,maxDepth=36,maxMs=1600}={}) {
    const scenes=[],sceneSet=new Set(),standalone=[];
    const t0=performance.now();let visitedTotal=0,limited=false,passes=0;
    const focusedKey=/(?:scene|viewer|three|r3f|fiber|react|babylon|renderer|engine|camera|model|mesh|canvas|object3d|viewport|stage|world|root|child|children|props|stateNode|memoizedState|setupState|subTree|provides|ref|value|current|content|gltf|glb|component|instance|objects|geometry|asset)/i;
    const skippedKey=/(?:cookie|token|password|credential|authorization|billing|payment|sessionstorage|localstorage|privateKey)/i;
    const hasScene=(v)=>getOwn(v,'isScene')===true;
    function register(v,engine){
      if(!sceneSet.has(v)) {sceneSet.add(v); scenes.push({engine,root:v});}
    }
    // Prefer relevant property links over unrelated app state. Only read own
    // data descriptors: getters are not executed during generic discovery.
    const pass=(focused,nodesLimit,depthLimit,msLimit)=>{
      const queue=roots.map(v=>[v,0]);const seen=new WeakSet();let head=0,nodes=0;
      while(head<queue.length){
        if(nodes>=nodesLimit || performance.now()-t0>msLimit){limited=true;break;}
        const [v,depth]=queue[head++];
        if(!v || typeof v!=='object' || seen.has(v) || depth>depthLimit)continue;
        seen.add(v);nodes++;visitedTotal++;
        if(isBabylonScene(v)){register(v,'babylon');continue;}
        if(hasScene(v)){register(v,'three');continue;}
        if(getOwn(v,'isObject3D')===true){
          let parent=v;const parents=new Set();let found=false;
          for(let i=0;i<128&&parent&&!parents.has(parent);i++){
            parents.add(parent);
            if(hasScene(parent)){register(parent,'three');found=true;break;}
            parent=getOwn(parent,'parent');
          }
          if(!found && standalone.length<24)standalone.push(v);
          // Continue to inspect children if there isn't an exposed scene root.
        }
        if(ArrayBuffer.isView(v)||v instanceof ArrayBuffer||getOwn(v,'nodeType'))continue;
        let keys;
        try{keys=Reflect.ownKeys(v).filter(k=>typeof k==='string'&&!skippedKey.test(k));}catch{continue;}
        const preferred=keys.filter(k=>focusedKey.test(k));
        if(focused){keys=preferred.slice(0,256);}
        else {
          // Old code ignored all keys after the first 200, even the scene key.
          const extras=keys.filter(k=>!focusedKey.test(k));
          keys=[...preferred.slice(0,220),...extras.slice(0,100)];
          if(keys.length<preferred.length+extras.length)limited=true;
        }
        for(const key of keys){
          let next;
          try{next=Object.getOwnPropertyDescriptor(v,key)?.value;}catch{continue;}
          if(next && typeof next==='object'&&!seen.has(next)){
            if(queue.length<Math.max(120000,nodesLimit*3))queue.push([next,depth+1]);
            else {limited=true;break;}
          }
        }
      }
      passes++;
    };
    pass(true,maxNodes,maxDepth,Math.min(1100,maxMs));
    if(!scenes.length && performance.now()-t0<maxMs)pass(false,maxNodes,Math.min(maxDepth,30),maxMs);
    // Some viewers expose only an Object3D group, not its Scene. In that case,
    // a standalone group is still a legitimate visible mesh root.
    if(!scenes.length){
      const groups=new Set();
      for(const node of standalone){
        let top=node;const seen=new Set();
        while(top && !seen.has(top)){
          seen.add(top);
          const parent=getOwn(top,'parent');
          if(!parent || hasScene(parent))break;
          top=parent;
        }
        if(top&&!groups.has(top) && groups.size<8){groups.add(top);register(top,'three');}
      }
    }
    return {scenes:scenes.slice(0,16),limited,visited:visitedTotal,passes};
  }
  function visibleMeshes(root){
    const result=[],seen=new Set(),stack=[[root,'0']];
    while(stack.length){
      const [node,id]=stack.pop();
      if(!node || seen.has(node) || node.visible===false)continue;
      seen.add(node);if(seen.size>20000)throw new Error('Превышен лимит узлов сцены');
      if(node.isMesh && node.geometry?.attributes?.position)result.push({node,id});
      const children=node.children??[];
      for(let i=children.length-1;i>=0;i--)stack.push([children[i],`${id}.${i}`]);
    }
    return result;
  }
  function multiply(a,b){
    const c=new Array(16).fill(0);
    for(let col=0;col<4;col++)for(let row=0;row<4;row++)for(let k=0;k<4;k++)c[col*4+row]+=a[k*4+row]*b[col*4+k];
    return c;
  }
  const point=(p,m)=>[m[0]*p[0]+m[4]*p[1]+m[8]*p[2]+m[12],m[1]*p[0]+m[5]*p[1]+m[9]*p[2]+m[13],m[2]*p[0]+m[6]*p[1]+m[10]*p[2]+m[14]];
  const mirrored=m=>m[0]*(m[5]*m[10]-m[6]*m[9])-m[4]*(m[1]*m[10]-m[2]*m[9])+m[8]*(m[1]*m[6]-m[2]*m[5])<0;
  // Inverse-transpose of the world transform's upper 3x3 matrix for normals.
  function transformNormal(v,m){
    const [a,b,c,d,e,f,g,h,i]=[m[0],m[4],m[8],m[1],m[5],m[9],m[2],m[6],m[10]];
    const co=[e*i-f*h, f*g-d*i, d*h-e*g, c*h-b*i, a*i-c*g, b*g-a*h, b*f-c*e, c*d-a*f, a*e-b*d];
    const determinant=a*co[0]+b*co[1]+c*co[2];
    if(Math.abs(determinant)<1e-14)return null;
    const x=(co[0]*v[0]+co[1]*v[1]+co[2]*v[2])/determinant;
    const y=(co[3]*v[0]+co[4]*v[1]+co[5]*v[2])/determinant;
    const z=(co[6]*v[0]+co[7]*v[1]+co[8]*v[2])/determinant;
    const norm=Math.hypot(x,y,z);
    return norm>1e-14?[x/norm,y/norm,z/norm]:null;
  }
  function attr(a,i,size){
    if(!a || !Number.isInteger(i) || i<0 || i>=a.count)throw new Error('Неверный индекс атрибута');
    const get=['getX','getY','getZ','getW'];
    return Array.from({length:size},(_,j)=>{
      if(typeof a[get[j]]!=='function')throw new Error('Неподдерживаемый формат атрибута');
      const v=a[get[j]](i);if(!Number.isFinite(v))throw new Error('Некорректный атрибут вершины');return v;
    });
  }
  function safeColor(source,fallback=[1,1,1]){
    if(!source)return fallback;
    const values=[source.r,source.g,source.b];
    return values.every(Number.isFinite) ? values : fallback;
  }
  function describeMaterial(m){
    const map=m?.map;
    return {
      name:String(m?.name||'Material').slice(0,120),
      color:safeColor(m?.color), opacity:Number.isFinite(m?.opacity)?m.opacity:1,
      metalness:Number.isFinite(m?.metalness)?m.metalness:0,
      roughness:Number.isFinite(m?.roughness)?m.roughness:1,
      transparent:!!m?.transparent,alphaTest:Number.isFinite(m?.alphaTest)?m.alphaTest:0,
      doubleSided:m?.side===2||m?.doubleSided===true,
      unlit:!!m?.isMeshBasicMaterial,
      emissive:safeColor(m?.emissive,[0,0,0]),
      normalScale:Number.isFinite(m?.normalScale?.x)?m.normalScale.x:1,
      map:null,normalMap:null,emissiveMap:null,roughnessMap:null,metalnessMap:null,
      hasMap:!!map
    };
  }
  // Three.js r16x: texture.channel=0 is `uv`, channel=1 is `uv1` (old scenes: `uv2`).
  // Reading only geometry.attributes.uv was the main source of displaced atlas colors.
  function uvAttribute(geometry, material, warnings, label) {
    const tex=material?.map || material?.normalMap || material?.emissiveMap;
    const channel=Number.isInteger(tex?.channel)?tex.channel:0;
    const attrs=geometry.attributes || {};
    const uv=channel===0 ? attrs.uv : (attrs[`uv${channel}`] || (channel===1?attrs.uv2:null));
    if(!uv && tex) warnings.add(`«${label}»: не найден UV-канал ${channel} для материала; цвет может отсутствовать.`);
    return {uv,tex,channel};
  }
  function textureUV(u,v,tex) {
    // Reproduce Three.js Texture.matrix transform, not a naive UV flip.
    if(!tex) return [u,v];
    const rx=Number.isFinite(tex.repeat?.x)?tex.repeat.x:1;
    const ry=Number.isFinite(tex.repeat?.y)?tex.repeat.y:1;
    const ox=Number.isFinite(tex.offset?.x)?tex.offset.x:0;
    const oy=Number.isFinite(tex.offset?.y)?tex.offset.y:0;
    const cx=Number.isFinite(tex.center?.x)?tex.center.x:0;
    const cy=Number.isFinite(tex.center?.y)?tex.center.y:0;
    const rotation=Number.isFinite(tex.rotation)?tex.rotation:0;
    if(tex.matrixAutoUpdate===false && tex.matrix?.elements?.length>=9){
      const a=tex.matrix.elements;
      return [a[0]*u+a[3]*v+a[6],a[1]*u+a[4]*v+a[7]];
    }
    const c=Math.cos(rotation),sn=Math.sin(rotation);
    return [rx*c*u+rx*sn*v-rx*(c*cx+sn*cy)+cx+ox,
            -ry*sn*u+ry*c*v-ry*(-sn*cx+c*cy)+cy+oy];
  }
  function differentMapping(a,b){
    if(!a||!b||a===b)return false;
    const xy=t=>JSON.stringify([t.channel||0,t.offset?.x||0,t.offset?.y||0,t.repeat?.x??1,t.repeat?.y??1,t.rotation||0,t.center?.x||0,t.center?.y||0]);
    return xy(a)!==xy(b);
  }
  function snapshot(root,selected,maxTriangles,warnings){
    root.updateWorldMatrix?.(true,true);
    let triangles=0;
    const result=[];
    for(const {node,id} of visibleMeshes(root)){
      if(!selected.includes(id))continue;
      const geo=node.geometry,pos=geo.attributes.position,vc=geo.attributes.color,normal=geo.attributes.normal,ix=geo.index;
      const mats=Array.isArray(node.material)?node.material:[node.material];
      const total=ix?.count??pos.count;
      const start=Math.max(0,geo.drawRange?.start??0);
      const end=Math.min(total,start+(geo.drawRange?.count??Infinity));
      if(!Number.isInteger(start)||start%3||end%3)throw new Error('Неподдерживаемый диапазон треугольников');
      if(node.isInstancedMesh&&node.morphTexture)throw new Error('Неподдерживаемые морфинг-текстуры экземпляров');
      const count=node.isInstancedMesh?node.count:1;
      if(!Number.isInteger(count)||count<0||count>10000)throw new Error('Неверное число экземпляров');

      for(let instance=0;instance<count;instance++){
        let matrix=Array.from(node.matrixWorld?.elements??identity);
        if(node.isInstancedMesh){
          if(!node.instanceMatrix?.array)throw new Error('Не удалось получить матрицу экземпляра');
          matrix=multiply(matrix,Array.from(node.instanceMatrix.array.slice(instance*16,instance*16+16)));
        }
        const buckets=new Map();
        const vector=node.position?.clone?.();
        const read=(index,bucket,material)=>{
          if(bucket.remap.has(index))return bucket.remap.get(index);
          if(!Number.isInteger(index)||index<0||index>=pos.count)throw new Error('Неверный индекс вершины');
          let local;
          if((node.isSkinnedMesh||geo.morphAttributes?.position?.length)&&(!vector||!node.getVertexPosition))throw new Error('Невозможно корректно сохранить деформацию меша');
          if(node.getVertexPosition&&vector){node.getVertexPosition(index,vector);local=[vector.x,vector.y,vector.z];}
          else local=attr(pos,index,3);
          const world=point(local,matrix);
          if(world.some(n=>!Number.isFinite(n)||Math.abs(n)>1e15))throw new Error('Неверные координаты вершин');
          const newIndex=bucket.positions.length/3;
          bucket.positions.push(...world);
          const {uv,tex}=bucket.uvInfo;
          if(uv){
            const coord=attr(uv,index,2);
            // Keep glTF UV coordinates as exported by Three's GLTFExporter.
            // Flip the *image* during GLB capture instead (see makeRaster).
            // Applying the source texture matrix is essential for atlas mapping.
            bucket.uvs.push(...textureUV(coord[0],coord[1],tex));
          }
          if(normal && !node.isSkinnedMesh && !geo.morphAttributes?.normal?.length){
            const n=transformNormal(attr(normal,index,3),matrix);
            if(n) bucket.normals.push(...n);
          }
          if(material?.vertexColors&&vc){
            const col=attr(vc,index,vc.itemSize===4?4:3);
            bucket.colors.push(col[0],col[1],col[2],col[3]??1);
          }
          bucket.remap.set(index,newIndex);
          return newIndex;
        };
        for(let at=start;at<end;at+=3){
          const group=geo.groups?.find(g=>at>=g.start && at<g.start+g.count);
          const matIndex=Array.isArray(node.material)?(group?.materialIndex??0):0;
          const material=mats[matIndex];
          if(material?.visible===false)continue;
          if(++triangles>maxTriangles)throw new Error(`Лимит ${maxTriangles} треугольников. Выбери меньше мешей.`);
          let bucket=buckets.get(matIndex);
          if(!bucket){bucket={positions:[],indices:[],uvs:[],normals:[],colors:[],remap:new Map(),material,
            uvInfo:uvAttribute(geo,material,warnings,node.name||id)};buckets.set(matIndex,bucket);}
          let ids=[0,1,2].map(j=>read(ix?ix.getX(at+j):at+j,bucket,material));
          if(mirrored(matrix))ids=[ids[0],ids[2],ids[1]];
          bucket.indices.push(...ids);
        }
        for(const [mi,b] of buckets){
          if(!b.indices.length)continue;
          const m=describeMaterial(b.material);
          m.channel = b.uvInfo.channel;
          m.wrapS = b.uvInfo.tex?.wrapS;
          m.wrapT = b.uvInfo.tex?.wrapT;
          for(const key of ['normalMap','emissiveMap','roughnessMap','metalnessMap']){
            if(differentMapping(b.uvInfo.tex,b.material?.[key])) {
              warnings.add(`«${m.name}»: карта ${key} использует другой UV-канал/трансформацию; она будет пропущена, чтобы не исказить модель.`);
              m[`skip_${key}`] = true;
            }
          }
          const label=String(node.name||'Mesh').slice(0,120);
          result.push({
            name:mi?`${label} (mat ${mi})`:label,
            positions:b.positions, indices:b.indices,
            uvs:b.uvs.length?b.uvs:undefined,
            normals:b.normals.length===b.positions.length?b.normals:undefined,
            colors:b.colors.length?b.colors:undefined,
            material:m,
            _source:b.material
          });
        }
      }
    }
    if(!result.length)throw new Error('Нет доступной выбранной геометрии');
    return {meshes:result,triangles};
  }
  function makeRaster(source, warnings, label, flipY=false){
    if(!source){warnings.add(`«${label}»: текстура не содержит доступного изображения.`);return null;}
    const w=source.naturalWidth||source.videoWidth||source.width;
    const h=source.naturalHeight||source.videoHeight||source.height;
    if(!Number.isFinite(w)||!Number.isFinite(h)||w<1||h<1){warnings.add(`«${label}»: отсутствуют размеры изображения.`);return null;}
    const maxScale=Math.min(1,MAX_IMAGE_SIDE/w,MAX_IMAGE_SIDE/h,Math.sqrt(MAX_TEXTURE_PIXELS/(w*h)));
    const width=Math.max(1,Math.round(w*maxScale)),height=Math.max(1,Math.round(h*maxScale));
    if(maxScale<1)warnings.add(`«${label}»: текстура уменьшена до ${width}×${height} ради размера GLB.`);
    const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    if(!ctx){warnings.add(`«${label}»: 2D canvas недоступен.`);return null;}
    if(source.data && ArrayBuffer.isView(source.data)) {
      if(width!==w || height!==h){warnings.add(`«${label}»: слишком большая DataTexture.`);return null;}
      const pixels=ctx.createImageData(width,height),data=source.data;
      const components=data.length/(w*h);
      if(![3,4].includes(components)||!(data instanceof Uint8Array||data instanceof Uint8ClampedArray)){
        warnings.add(`«${label}»: формат DataTexture не поддерживается.`);return null;
      }
      for(let i=0;i<w*h;i++){
        const src=flipY?(h-1-Math.floor(i/w))*w+(i%w):i;
        pixels.data[i*4]=data[src*components];pixels.data[i*4+1]=data[src*components+1];
        pixels.data[i*4+2]=data[src*components+2];pixels.data[i*4+3]=components===4?data[src*components+3]:255;
      }
      ctx.putImageData(pixels,0,0);
    } else {
      // GLTFExporter flips pixels for flipY textures; flipping UV instead breaks
      // some atlases, texture transforms and per-material UV channels.
      if(flipY){ctx.translate(0,height);ctx.scale(1,-1);}
      ctx.drawImage(source,0,0,width,height); // may throw SecurityError on cross-origin canvas
    }
    const png=canvas.toDataURL('image/png');
    if(!png.startsWith('data:image/png;base64,'))throw new Error('Не удалось закодировать PNG');
    return png;
  }
  function isBabylonScene(v){
    try { return !!(v && Array.isArray(v.meshes) && typeof v.getEngine==='function' && typeof v.getTransformMatrix==='function'); }
    catch { return false; }
  }
  function babylonVisibleMeshes(root){
    const out=[];
    for(let i=0;i<(root.meshes?.length??0);i++){
      const node=root.meshes[i];
      if(!node || node.isVisible===false || typeof node.isEnabled==='function' && !node.isEnabled())continue;
      const source=node.sourceMesh||node;
      if(typeof source.getVerticesData!=='function')continue;
      const positions=source.getVerticesData('position');
      if(!positions?.length)continue;
      out.push({node,source,id:String(i)});
    }
    return out;
  }
  function asThreeMaterial(b){
    if(!b)return {};
    if(!b.albedoTexture && !b.diffuseTexture && !b.albedoColor && !b.diffuseColor) return b;
    return {
      name:b.name, color:b.albedoColor||b.diffuseColor,
      opacity: Number.isFinite(b.alpha)?b.alpha:1,
      metalness:Number.isFinite(b.metallic)?b.metallic:0,
      roughness:Number.isFinite(b.roughness)?b.roughness:1,
      transparent:Number.isFinite(b.alpha)&&b.alpha<1,
      doubleSided:b.backFaceCulling===false,
      map:b.albedoTexture||b.diffuseTexture||null,
      normalMap:b.bumpTexture||null,
      emissiveMap:b.emissiveTexture||null,
      emissive:b.emissiveColor||null
    };
  }
  function snapshotBabylon(scene, selected, maxTriangles, warnings){
    const output=[];let total=0;
    for(const {node,source,id} of babylonVisibleMeshes(scene)){
      if(!selected.includes(id))continue;
      const geo=source.getVerticesData('position');
      const uv=source.getVerticesData('uv'), norm=source.getVerticesData('normal'),colors=source.getVerticesData('color');
      const indices=source.getIndices?.()??Array.from({length:geo.length/3},(_,j)=>j);
      const matrix=Array.from(node.computeWorldMatrix?.(true)?.m??node.getWorldMatrix?.()?.m??identity);
      if(matrix.length!==16 || matrix.some(v=>!Number.isFinite(v)))throw new Error('Неверная матрица Babylon.js');
      const reversed=mirrored(matrix);
      const mainMat=node.material||source.material||null;
      const mats=Array.isArray(mainMat?.subMaterials)?mainMat.subMaterials:[mainMat];
      const subs=Array.isArray(node.subMeshes) && node.subMeshes.length ? node.subMeshes : [{indexStart:0,indexCount:indices.length,materialIndex:0}];
      const buckets=new Map();
      for(const sub of subs){
        const start=sub.indexStart,stop=Math.min(indices.length,sub.indexStart+sub.indexCount);
        if(start<0||stop<start||start%3||stop%3)throw new Error('Неподдерживаемый Babylon.js subMesh');
        const mi=Math.min(Math.max(sub.materialIndex||0,0),mats.length-1);
        if(!buckets.has(mi))buckets.set(mi,{indices:[],material:asThreeMaterial(mats[mi])});
        const b=buckets.get(mi);
        for(let i=start;i<stop;i+=3){
          if(++total>maxTriangles)throw new Error(`Лимит ${maxTriangles} треугольников; выбери меньше мешей.`);
          const tri=[indices[i],indices[i+1],indices[i+2]];
          if(tri.some(j=>!Number.isInteger(j)||j<0||j>=geo.length/3))throw new Error('Неверный индекс Babylon.js');
          if(reversed)[tri[1],tri[2]]=[tri[2],tri[1]];
          b.indices.push(...tri);
        }
      }
      for(const [mi,b] of buckets){
        if(!b.indices.length)continue;
        // Compact the selected submesh instead of duplicating every source vertex for each material.
        const vertices=[],outIndices=[],outUV=[],outNormals=[],outColors=[],indexMap=new Map();
        for(const index of b.indices){
          let newI=indexMap.get(index);
          if(newI===undefined){
            newI=vertices.length/3;indexMap.set(index,newI);
            const base=index*3,world=point([geo[base],geo[base+1],geo[base+2]],matrix);
            if(world.some(v=>!Number.isFinite(v)||Math.abs(v)>1e15))throw new Error('Неверные координаты Babylon.js');
            vertices.push(...world);
            if(uv?.length>=index*2+2)outUV.push(uv[index*2],1-uv[index*2+1]);
            if(norm?.length>=base+3){const n=transformNormal([norm[base],norm[base+1],norm[base+2]],matrix);if(n)outNormals.push(...n);}
            if(colors?.length>=index*4+4)outColors.push(colors[index*4],colors[index*4+1],colors[index*4+2],colors[index*4+3]);
          }
          outIndices.push(newI);
        }
        const m=describeMaterial(b.material);
        output.push({name:String(node.name||'Babylon mesh').slice(0,110)+(mi?` (mat ${mi})`:''),
          positions:vertices, indices:outIndices,
          uvs:outUV.length===vertices.length/3*2?outUV:undefined,
          normals:outNormals.length===vertices.length?outNormals:undefined,
          colors:outColors.length===vertices.length/3*4?outColors:undefined,
          material:m,_source:b.material});
      }
    }
    if(!output.length)throw new Error('В выбранной Babylon.js сцене нет доступных треугольников');
    warnings.add('Babylon.js: UV и текстуры зависят от настроек материала; проверь результат в Blender.');
    return {meshes:output,triangles:total};
  }
  // Discover scene references retained by Vue/Nuxt + TresJS viewers (Tripo Studio).
  // Traverses public in-page component data already loaded in the browser.
  // Does not hook requests, read tokens, decrypt assets or alter subscription controls.
  function vueTresRoots() {
    const roots=[], seenRoots=new Set(), foundApps=new Set(), queue=[], visited=new Set();
    const stats={apps:0,components:0,providers:0,canvasComponents:0,contexts:0,candidateFields:0,sceneReferences:0,modelLikeObjects:0,limited:false};
    const add=v=>{
      if(v && typeof v==='object' && !seenRoots.has(v) && roots.length<128){
        roots.push(v);seenRoots.add(v);stats.sceneReferences++;
      }
    };
    const read=(v,k)=>{ try{return v?.[k];}catch{return undefined;} };
    const unwrap=v=>{
      for(let i=0;i<3 && v && typeof v==='object';i++) {
        if(read(v,'isScene')===true || isBabylonScene(v)) return v;
        if(read(v,'__v_isRef')===true){v=read(v,'value');continue;}
        // Some TresJS providers expose {scene: {value: Scene}} without marking a ref.
        if(!read(v,'isObject3D') && read(v,'value') && !read(v,'children')){v=read(v,'value');continue;}
        break;
      }
      return v;
    };
    const inspect=v=>{
      const s=unwrap(v);
      if(s?.isScene===true || s?.isObject3D===true || isBabylonScene(s))add(s);
    };
    const enqueue=(v,depth)=>{
      if(v && typeof v==='object' && depth<=55 && queue.length<24000)queue.push([v,depth]);
      if(queue.length>=24000)stats.limited=true;
    };
    // A number of Vue-based viewers keep their 3D renderer in setupState,
    // refs or exposed component properties, without TresJS and without
    // attaching __vueParentComponent to a canvas. Inspect model-related keys
    // only; do not scrape network requests, auth tokens or unrelated app stores.
    const modelKey=/(?:scene|viewer|renderer|three|babylon|webgl|canvas|mesh|model|gltf|glb|viewport|stage)/i;
    const baseKeys=['scene','_scene','__scene','viewer','_viewer','model','_model','renderer','_renderer','engine','_engine','three','_three','babylon','world','stage','viewport','mesh','model3d','modelViewer','modelScene','gltf','glb','asset','current','value','object','root'];
    const skippedKey=/(token|cookie|password|authorization|credential|session|secret|user|billing|payment)/i;
    const checked=new WeakSet();
    function inspectModelState(value,depth=0){
      if(!value || typeof value!=='object' || depth>5 || checked.has(value))return;
      checked.add(value);stats.modelLikeObjects++;
      const item=unwrap(value);
      if(item?.isScene===true || item?.isObject3D===true || isBabylonScene(item)){add(item);return;}
      if(Array.isArray(item)){
        for(const child of item.slice(0,32))inspectModelState(child,depth+1);
        return;
      }
      if(depth>=5 || stats.modelLikeObjects>3500){stats.limited=true;return;}
      let keys=[];
      try{keys=Reflect.ownKeys(item).filter(k=>typeof k==='string').slice(0,180);}catch{}
      const relevant=keys.filter(k=>!skippedKey.test(k) && (modelKey.test(k)||baseKeys.includes(k)));
      if(relevant.length)stats.candidateFields+=relevant.length;
      for(const k of relevant.slice(0,42)){
        const v=read(item,k);
        if(v && typeof v==='object')inspectModelState(v,depth+1);
      }
    }
    function inspectComponentState(comp){
      // setupState may be a Vue Proxy: reads here must handle reactive getters.
      for(const key of ['setupState','data','ctx','exposed','refs','provides']){
        const state=read(comp,key);
        if(state && typeof state==='object'){
          try {
            for(const field of Reflect.ownKeys(state).slice(0,200)){
              if(typeof field!=='string'||skippedKey.test(field))continue;
              if(!modelKey.test(field)&&!baseKeys.includes(field))continue;
              stats.candidateFields++;
              inspectModelState(read(state,field));
            }
          }catch{}
        }
      }
    }
    const candidates=[];
    for(const el of document.querySelectorAll('[data-v-app],#__nuxt,#app')){
      const app=read(el,'__vue_app__');if(app)candidates.push(app);
      const parent=read(el,'__vueParentComponent');if(parent)enqueue(parent,0);
    }
    // Tripo's TresJS Canvas may live deep inside the Vue tree and expose its
    // local component via __vueParentComponent instead of the Nuxt root.
    for(const canvas of document.querySelectorAll('canvas')){
      for(let el=canvas,n=0;el && n<9;el=el.parentElement,n++){
        for(const key of ['__vueParentComponent','__vnode','_vnode','__vue_app__']){
          const c=read(el,key);
          if(c){stats.canvasComponents++;enqueue(c,0);}
        }
      }
    }
    const nuxt=read(window,'__NUXT__');
    if(nuxt && typeof nuxt==='object')candidates.push(nuxt);
    for(const app of candidates){
      if(!app || typeof app!=='object' || foundApps.has(app))continue;
      foundApps.add(app);stats.apps++;
      enqueue(read(app,'_instance'),0);
      enqueue(read(app,'_component'),0);
      enqueue(read(app,'_container')?.__vueParentComponent,0);
      enqueue(read(app,'vueApp')?._instance,0);
      const router=read(read(app,'config')?.globalProperties,'$router') || read(app,'$router');
      const route=unwrap(read(router,'currentRoute'));
      if(route && Array.isArray(route.matched)){
        for(const match of route.matched){
          const instances=read(match,'instances');
          if(instances){for(const instance of Object.values(instances))enqueue(read(instance,'_'),0);}
        }
      }
    }
    const start=performance.now();
    for(let head=0;head<queue.length;head++){
      if(visited.size>=18000||performance.now()-start>900){stats.limited=true;break;}
      const [node,depth]=queue[head];
      if(!node||typeof node!=='object'||visited.has(node)||depth>55)continue;
      visited.add(node);stats.components++;
      inspect(node);
      if(stats.components<=18000 && stats.modelLikeObjects<3500)inspectComponentState(node);
      const compName=String(read(read(node,'type'),'name')||read(read(node,'type'),'__name')||'');
      if(compName==='Context'||/TresCanvas|TresContext/i.test(compName))stats.contexts++;
      const provider=read(node,'provides');
      if(provider && typeof provider==='object'){
        const tres=read(provider,'useTres');
        if(tres){stats.providers++;inspect(read(tres,'scene'));inspect(read(tres,'camera'));}
        inspect(read(provider,'scene'));
        // Vue provide() can use symbol keys or provider inheritance.
        let p=provider;
        for(let d=0;d<4 && p;d++,p=Object.getPrototypeOf(p)){
          try {
            for(const key of Reflect.ownKeys(p).slice(0,80)){
              const value=read(p,key);
              if(typeof key==='string' && /tres|three|scene|canvas|engine|render/i.test(key)){
                if(value && typeof value==='object')enqueue(value,depth+1);
                inspect(read(value,'scene'));inspect(value);
              }
            }
          }catch{}
        }
      }
      for(const field of ['scene','__scene','_scene','viewer','_viewer','modelViewer','modelScene','renderer','_renderer'])inspectModelState(read(node,field));
      if(Array.isArray(node)){
        for(const child of node)enqueue(child,depth+1);
        continue;
      }
      // Vue vnode/component links; do not enumerate arbitrary app stores.
      for(const field of ['subTree','vnode','component','children','ssContent','ssFallback','suspense','ctx','_','setupState','exposed','exposeProxy','refs','proxy','render','appContext']){
        const v=read(node,field);
        if(v && typeof v==='object')enqueue(v,depth+1);
      }
      if(depth<8){
        const root=read(node,'_instance');if(root)enqueue(root,depth+1);
      }
      // Traverse component-specific state keys without walking arbitrary user stores.
      if(depth<40 && (compName==='Context'||/Tres/i.test(compName))) {
        for(const field of ['setupState','ctx','exposed','provides']) {
          const part=read(node,field);if(!part||typeof part!=='object')continue;
          for(const key of Reflect.ownKeys(part).slice(0,100)) {
            const value=read(part,key);
            if(value&&typeof value==='object')enqueue(value,depth+1);
          }
        }
      }
      const props=read(node,'provides');
      if(props?.useTres)enqueue(props.useTres,depth+1);
    }
    return {roots,stats};
  }
  function collectRoots(){
    const roots=[],seen=new Set();let canvases=0,modelViewers=0;
    const add=v=>{if(v && typeof v==='object' && !seen.has(v) && roots.length<200){roots.push(v);seen.add(v);}};
    // Common public exposure hooks (no private endpoints, network interception or browser credentials).
    for(const key of [SCENE_KEY,'scene','__THREE_SCENE__','__BABYLON_SCENE__','__SCENE__','__R3F__','app','viewer','renderer','engine'])add(getOwn(window,key));
    // Prefer focused Vue/TresJS discovery before the expensive generic object scan.
    const vue=vueTresRoots();
    for(const scene of vue.roots)add(scene);
    const b=getOwn(window,'BABYLON');
    try { add(b?.Engine?.LastCreatedScene); } catch {}
    // Reach canvas data inside OPEN shadow roots (e.g. model-viewer).
    const nodes=[document];let visited=0;
    for(let at=0;at<nodes.length && visited<3500;at++){
      const host=nodes[at];
      let els;try{els=host.querySelectorAll('*');}catch{continue;}
      for(const element of els){
        if(++visited>3500)break;
        if(element.shadowRoot)nodes.push(element.shadowRoot);
        const tag=element.tagName?.toLowerCase();
        if(tag==='canvas' || tag==='model-viewer' || tag==='a-scene' || element.shadowRoot || /^(root|app|viewer|app-root|tripo-root)$/i.test(element.id||'')){
          if(tag==='canvas')canvases++;
          if(tag==='model-viewer')modelViewers++;
          for(const key of Reflect.ownKeys(element)){
            if(typeof key==='string' && /react|r3f|three|babylon|engine|scene|viewer|model|fiber|render/i.test(key))add(getOwn(element,key));
          }
          // Non-standard but publicly exposed scene properties on custom elements.
          for(const key of ['scene','_scene','model','_model','renderer','engine','__r3f','three','viewer','world','_modelViewer'])add(getOwn(element,key));
        }
      }
    }
    // Fuzzy globals last: very large application stores must not starve a known canvas.
    let globals=0;
    for(const key of Object.getOwnPropertyNames(window)){
      if(++globals>4000)break;
      if(/(?:three|babylon|scene|viewer|r3f|renderer|engine|stage|model3d)/i.test(key))add(getOwn(window,key));
    }
    return {roots,canvases,modelViewers,vue:vue.stats};
  }
  let cache=[];
  window[CAPTURE_KEY]={
    scan(){
      const foundRoots=collectRoots();
      const found=discoverScenes(foundRoots.roots);
      cache=found.scenes;
      const meshes=[];
      cache.forEach((entry,si)=>{
        if(entry.engine==='babylon'){
          for(const {node,source,id} of babylonVisibleMeshes(entry.root)){
            const ix=source.getIndices?.(),p=source.getVerticesData('position');
            const mat=asThreeMaterial(node.material||source.material),tex=!!(mat.map||mat.normalMap||mat.emissiveMap);
            meshes.push({scene:si,id,name:String(node.name||'Babylon mesh').slice(0,100),engine:'Babylon.js',
              triangles:Math.floor((ix?.length??p.length/3)/3),hasUV:!!source.getVerticesData('uv')?.length,hasTexture:tex});
          }
        } else {
          for(const {node,id} of visibleMeshes(entry.root)){
            const geo=node.geometry,mats=Array.isArray(node.material)?node.material:[node.material];
            meshes.push({scene:si,id,name:String(node.name||'Без названия').slice(0,100),engine:'Three.js',
              triangles:Math.floor((geo.index?.count??geo.attributes.position.count)/3)*(node.isInstancedMesh?node.count:1),
              hasUV:mats.some(m=>!!uvAttribute(geo,m,new Set(),node.name||id).uv),hasTexture:mats.some(m=>!!(m?.map||m?.normalMap||m?.emissiveMap))});
          }
        }
      });
      if(meshes.length>1000)throw new Error('Слишком много мешей (более 1000)');
      return {meshes,limited:found.limited,canvases:foundRoots.canvases,modelViewers:foundRoots.modelViewers,
        roots:foundRoots.roots.length,visited:found.visited,passes:found.passes,vue:foundRoots.vue,engines:cache.map(c=>c.engine),site:location.hostname};
    },
    async export(selection,options={}){
      if(!Array.isArray(selection)||!selection.length||selection.length>1000)throw new Error('Неверный выбор мешей');
      const warn=new Set(),output=[];let remaining=LIMIT_TRIANGLES;
      for(let i=0;i<cache.length;i++){
        const selected=selection.filter(s=>s.scene===i).map(s=>s.id);
        if(!selected.length)continue;
        const entry=cache[i];
        const result=entry.engine==='babylon'?snapshotBabylon(entry.root,selected,remaining,warn):snapshot(entry.root,selected,remaining,warn);
        remaining-=result.triangles;output.push(...result.meshes);
      }
      if(!output.length)throw new Error('Меши не найдены: повтори сканирование.');
      const usedTextures=new Map();let budget=MAX_TEXTURE_DATA_CHARS,encoded=0,failed=0;
      if(options?.textures!==false){
        for(const mesh of output){
          const material=mesh._source;
          for(const key of ['map','normalMap','emissiveMap','roughnessMap','metalnessMap']){
            const tex=material?.[key];if(!tex || mesh.material[`skip_${key}`])continue;
            if(!mesh.uvs?.length){warn.add(`«${mesh.name}»: отсутствуют UV, карта «${key}» пропущена.`);failed++;continue;}
            if(tex.isCompressedTexture){warn.add(`«${mesh.name}»: GPU-сжатая карта «${key}» недоступна.`);failed++;continue;}
            if(!usedTextures.has(tex)){
              let png=null;
              if(usedTextures.size>=MAX_IMAGES)warn.add('Лимит 32 изображения.');
              else try{
                const source=tex.image||tex.source?.data;
                png=makeRaster(source,warn,`${mesh.name}/${key}`,
                  options?.format!=='obj' && tex.flipY===true);
                if(png && png.length>budget){warn.add('Лимит текстур 32 МБ.');png=null;}
                if(png){budget-=png.length;encoded++;}
              }catch(e){warn.add(`«${mesh.name}» ${key}: ${String(e?.message||e).slice(0,150)}`);}
              usedTextures.set(tex,png);
            }
            if(usedTextures.get(tex))mesh.material[key]=usedTextures.get(tex);
            else failed++;
          }
        }
      }
      for(const mesh of output) {
        delete mesh._source;
        for(const key of ['normalMap','emissiveMap','roughnessMap','metalnessMap'])delete mesh.material[`skip_${key}`];
      }
      cache=[];
      return {meshes:output,warnings:[...warn].slice(0,20),encodedTextures:encoded,failedTextures:failed};
    }
  };
})();
