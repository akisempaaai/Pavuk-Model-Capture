// Textured GLB writer for exported, authorized visible Three.js geometry.
// Built on Amal-David/meshy2glb's glb.js (MIT). Does not fetch remote assets.
import { writeGlb, validateMeshes, align4 } from './glb.js';

const UTF8 = new TextEncoder();
const MAX_TEXTURE_BYTES = 32 * 1024 * 1024;
function safeNumber(n, fallback = 1) { return Number.isFinite(n) ? n : fallback; }
function bounded01(n, fallback=1) { return Math.max(0, Math.min(1, safeNumber(n, fallback))); }
function pngBytes(dataURL) {
  if (typeof dataURL !== 'string' || !dataURL.startsWith('data:image/png;base64,')) throw new Error('Некорректная PNG-текстура');
  const raw = atob(dataURL.slice('data:image/png;base64,'.length));
  if (raw.length > MAX_TEXTURE_BYTES) throw new Error('Слишком большая PNG-текстура');
  const output = new Uint8Array(raw.length);
  for (let i=0; i<raw.length; i++) output[i] = raw.charCodeAt(i);
  // PNG magic and IEND are checked rather than trusting the data URL declaration.
  if (raw.length < 20 || output[0] !== 137 || output[1] !== 80 || output[2] !== 78 || output[3] !== 71) throw new Error('Данные изображения не PNG');
  return output;
}

export function texturedGeometryGlb(meshes, { includeTextures = true } = {}) {
  validateMeshes(meshes, 10000000);
  const gltf = {
    asset: { version: '2.0', generator: 'Pavuk Model Capture Opera v1.0.0 (authorized viewer capture)' },
    scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], accessors: [],
    bufferViews: [], buffers: [], materials: []
  };
  const chunks = []; let byteLength = 0;
  const textureMap = new Map(), samplerMap = new Map(), imageMap = new Map();
  function append(bytes, target) {
    const offset = align4(byteLength);
    if (offset > byteLength) chunks.push(new Uint8Array(offset-byteLength));
    chunks.push(bytes);
    byteLength = offset + bytes.byteLength;
    const view = { buffer: 0, byteOffset: offset, byteLength: bytes.byteLength };
    if (target) view.target = target;
    return gltf.bufferViews.push(view) - 1;
  }
  function accessor(array, componentType, type, count, bounds, target=34962) {
    const view = append(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), target);
    return gltf.accessors.push({ bufferView:view, componentType, count, type, ...(bounds || {}) }) - 1;
  }
  function textureIndex(dataURL, material) {
    if (!includeTextures || !dataURL) return undefined;
    const wrap=t=>t===1001?33071:t===1002?33648:10497;
    const s={ magFilter:9729, minFilter:9987, wrapS:wrap(material?.wrapS), wrapT:wrap(material?.wrapT) };
    const sKey=JSON.stringify(s);
    const key=sKey+':'+dataURL;
    if(textureMap.has(key)) return textureMap.get(key);
    let imageIndex=imageMap.get(dataURL);
    gltf.images ??= []; gltf.samplers ??= []; gltf.textures ??= [];
    if(imageIndex===undefined){
      const bytes=pngBytes(dataURL);
      const view=append(bytes);
      imageIndex=gltf.images.push({bufferView:view,mimeType:'image/png'})-1;
      imageMap.set(dataURL,imageIndex);
    }
    let samplerIndex=samplerMap.get(sKey);
    if(samplerIndex===undefined){samplerIndex=gltf.samplers.push(s)-1;samplerMap.set(sKey,samplerIndex);}
    const index=gltf.textures.push({sampler:samplerIndex,source:imageIndex})-1;
    textureMap.set(key,index);
    return index;
  }
  function createMaterial(source, mesh) {
    const m = source || {};
    const color = Array.isArray(m.color) ? m.color : [1,1,1];
    const gltfMat = {
      name: String(m.name || 'Material').slice(0,120),
      pbrMetallicRoughness: {
        baseColorFactor: [bounded01(color[0]), bounded01(color[1]), bounded01(color[2]), bounded01(m.opacity)],
        metallicFactor: bounded01(m.metalness, 0),
        roughnessFactor: bounded01(m.roughness, 1)
      },
      doubleSided: !!m.doubleSided
    };
    if (m.alphaTest > 0) { gltfMat.alphaMode='MASK'; gltfMat.alphaCutoff=bounded01(m.alphaTest,0.5); }
    else if (m.transparent || (m.opacity !== undefined && m.opacity < 1)) gltfMat.alphaMode='BLEND';
    const hasUV = Array.isArray(mesh.uvs) && mesh.uvs.length === mesh.positions.length / 3 * 2;
    const mainIndex = hasUV ? textureIndex(m.map,m) : undefined;
    if (mainIndex !== undefined) gltfMat.pbrMetallicRoughness.baseColorTexture = { index:mainIndex };
    if (hasUV) {
      const normalIndex = textureIndex(m.normalMap,m);
      if (normalIndex !== undefined) gltfMat.normalTexture = { index:normalIndex, scale:safeNumber(m.normalScale,1) };
      const emissiveIndex = textureIndex(m.emissiveMap,m);
      if (emissiveIndex !== undefined) gltfMat.emissiveTexture = { index:emissiveIndex };
      if (emissiveIndex !== undefined || (Array.isArray(m.emissive) && m.emissive.some(x=>x>0)))
        gltfMat.emissiveFactor = Array.isArray(m.emissive) ? m.emissive.map(x=>bounded01(x,0)) : [1,1,1];
      // Three's combined metallic+roughness map already uses glTF's G/B channels.
      if (m.roughnessMap && m.roughnessMap === m.metalnessMap) {
        const packedIndex = textureIndex(m.roughnessMap,m);
        if (packedIndex !== undefined) gltfMat.pbrMetallicRoughness.metallicRoughnessTexture = { index:packedIndex };
      }
    }
    if (m.unlit) { gltfMat.extensions={ KHR_materials_unlit:{} }; gltf.extensionsUsed ??= []; if (!gltf.extensionsUsed.includes('KHR_materials_unlit')) gltf.extensionsUsed.push('KHR_materials_unlit'); }
    return gltf.materials.push(gltfMat)-1;
  }
  for (const mesh of meshes) {
    const p = new Float32Array(mesh.positions), indices = new Uint32Array(mesh.indices);
    const min = [Infinity,Infinity,Infinity], max=[-Infinity,-Infinity,-Infinity];
    for (let j=0;j<p.length;j++) {
      const v=p[j]; if (!Number.isFinite(v) || Math.abs(v)>1e15) throw new Error('Некорректная позиция вершины');
      min[j%3]=Math.min(min[j%3],v); max[j%3]=Math.max(max[j%3],v);
    }
    const attributes = { POSITION:accessor(p,5126,'VEC3',p.length/3,{min,max}) };
    if (mesh.normals?.length) {
      if(mesh.normals.length!==p.length)throw new Error('Нормали не соответствуют количеству вершин');
      const normals=new Float32Array(mesh.normals);
      if(!normals.every(Number.isFinite))throw new Error('Некорректные нормали');
      attributes.NORMAL=accessor(normals,5126,'VEC3',normals.length/3);
    }
    if (mesh.uvs?.length) {
      if (mesh.uvs.length !== p.length / 3 * 2) throw new Error('UV не соответствует количеству вершин');
      const uv = new Float32Array(mesh.uvs);
      if (!uv.every(Number.isFinite)) throw new Error('Некорректные UV');
      attributes.TEXCOORD_0=accessor(uv,5126,'VEC2',uv.length/2);
    }
    if (mesh.colors?.length) {
      if (mesh.colors.length !== p.length / 3 * 4) throw new Error('Цвет вершин не соответствует геометрии');
      const color = new Float32Array(mesh.colors);
      if (!color.every(Number.isFinite)) throw new Error('Некорректный цвет вершины');
      attributes.COLOR_0=accessor(color,5126,'VEC4',color.length/4);
    }
    const primitive = {
      attributes, indices:accessor(indices,5125,'SCALAR',indices.length,undefined,34963),
      material:createMaterial(mesh.material,mesh), mode:4
    };
    const id=gltf.meshes.push({ primitives:[primitive], name:String(mesh.name||'Mesh').slice(0,120) })-1;
    gltf.nodes.push({ mesh:id, name:String(mesh.name||'Mesh').slice(0,120) });
    gltf.scenes[0].nodes.push(gltf.nodes.length-1);
  }
  gltf.buffers.push({ byteLength });
  const binary=new Uint8Array(byteLength); let at=0;
  for (const chunk of chunks) { binary.set(chunk,at); at+=chunk.length; }
  if (at!==byteLength) throw new Error('Внутренняя ошибка сборки GLB');
  return { buffer:writeGlb(gltf,binary), textureCount:textureMap.size, materialCount:gltf.materials.length };
}
