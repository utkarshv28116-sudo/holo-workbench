import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import {
  AUTO_PART_PALETTE,
  type PartInfo,
  type UploadedModelSource,
} from '../types/workbench';
import { getUploadedModel } from '../utils/modelStorage';
import {
  computeExplodeVectors,
  sliceGeometryIntoLayers,
  splitConnectedComponents,
} from '../utils/meshSplitter';

export interface PartRecord {
  id: string;
  name: string;
  mesh: THREE.Mesh;
  edgesLine: THREE.LineSegments;
  originalMaterial: THREE.Material | THREE.Material[];
  defaultColor: string;
  triangleCount: number;
  basePosition: THREE.Vector3;
  baseQuaternion: THREE.Quaternion;
  baseScale: THREE.Vector3;
  explodeDir: THREE.Vector3;
  explodeDistance: number;
}

export interface LoadedAssembly {
  rootGroup: THREE.Group;
  parts: PartRecord[];
  partInfos: PartInfo[];
  isSingleShellMesh: boolean;
}

function getTriangleCount(geo: THREE.BufferGeometry): number {
  const idx = geo.getIndex();
  if (idx) return Math.floor(idx.count / 3);
  const pos = geo.getAttribute('position');
  return pos ? Math.floor(pos.count / 3) : 0;
}

function extractDefaultColor(mesh: THREE.Mesh, fallbackIndex: number): string {
  if (typeof mesh.userData?.defaultColor === 'string') {
    return mesh.userData.defaultColor;
  }
  const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  if (mat && 'color' in mat && mat.color instanceof THREE.Color) {
    const hex = `#${mat.color.getHexString()}`;
    const hasMap = 'map' in mat && Boolean((mat as THREE.MeshStandardMaterial).map);
    if (!hasMap && (hex === '#ffffff' || hex === '#cccccc' || hex === '#808080')) {
      return AUTO_PART_PALETTE[fallbackIndex % AUTO_PART_PALETTE.length];
    }
    return hex;
  }
  return AUTO_PART_PALETTE[fallbackIndex % AUTO_PART_PALETTE.length];
}

function cloneMaterialSafe(
  mat: THREE.Material | THREE.Material[]
): THREE.Material | THREE.Material[] {
  return Array.isArray(mat) ? mat.map((m) => m.clone()) : mat.clone();
}

export async function parseUploadedBuffer(
  fileName: string,
  buffer: ArrayBuffer,
  sliceAxis?: 'x' | 'y' | 'z',
  sliceCount?: number
): Promise<THREE.Group> {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  const baseName = fileName.replace(/\.[^.]+$/, '');

  if (ext === 'glb' || ext === 'gltf') {
    const loader = new GLTFLoader();
    const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
      loader.parse(buffer, '', resolve, reject);
    });
    return gltf.scene;
  }

  if (ext === 'obj') {
    const loader = new OBJLoader();
    const text = new TextDecoder().decode(buffer);
    return loader.parse(text);
  }

  if (ext === 'stl') {
    const loader = new STLLoader();
    const geometry = loader.parse(buffer);
    geometry.computeVertexNormals();

    const parts =
      sliceAxis && sliceCount
        ? sliceGeometryIntoLayers(geometry, sliceAxis, sliceCount, baseName)
        : splitConnectedComponents(geometry, baseName, 48);

    const group = new THREE.Group();
    group.name = baseName;
    parts.forEach((p, idx) => {
      const color = AUTO_PART_PALETTE[idx % AUTO_PART_PALETTE.length];
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(color),
        metalness: 0.48,
        roughness: 0.34,
      });
      const mesh = new THREE.Mesh(p.geometry, mat);
      mesh.name = p.name;
      mesh.userData.defaultColor = color;
      group.add(mesh);
    });
    geometry.dispose();
    return group;
  }

  if (ext === 'fbx') {
    const loader = new FBXLoader();
    return loader.parse(buffer, '');
  }

  if (ext === '3mf') {
    const loader = new ThreeMFLoader();
    return loader.parse(buffer);
  }

  throw new Error(
    `Unsupported file format ".${ext}". Supported: .glb, .gltf, .obj, .stl, .fbx, .3mf`
  );
}

/**
 * Loads an uploaded model from IndexedDB, normalizes scale/center, extracts all
 * distinct meshes (or connected shells for single-mesh STLs/OBJs/GLBs) into
 * independent selectable, colorable, explodable parts.
 */
export async function loadAssembly(source: UploadedModelSource): Promise<LoadedAssembly> {
  const stored = await getUploadedModel(source.id);
  if (!stored) {
    throw new Error(`Model "${source.name}" was not found in local storage.`);
  }

  const rawGroup = await parseUploadedBuffer(
    stored.meta.fileName,
    stored.buffer,
    source.sliceAxis,
    source.sliceCount
  );

  rawGroup.updateMatrixWorld(true);

  const collectedMeshes: THREE.Mesh[] = [];
  rawGroup.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry && mesh.geometry.getAttribute('position')) {
        collectedMeshes.push(mesh);
      }
    }
  });

  if (collectedMeshes.length === 0) {
    throw new Error('This file contains no renderable 3D mesh geometry.');
  }

  let effectiveMeshes = collectedMeshes;
  if (collectedMeshes.length === 1 && source.sliceAxis && source.sliceCount) {
    const m = collectedMeshes[0];
    const baked = m.geometry.clone();
    baked.applyMatrix4(m.matrixWorld);
    const sliced = sliceGeometryIntoLayers(
      baked,
      source.sliceAxis,
      source.sliceCount,
      m.name || source.name
    );
    baked.dispose();
    if (sliced.length > 1) {
      effectiveMeshes = sliced.map((p, idx) => {
        const color = AUTO_PART_PALETTE[idx % AUTO_PART_PALETTE.length];
        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(color),
          metalness: 0.48,
          roughness: 0.34,
        });
        const nm = new THREE.Mesh(p.geometry, mat);
        nm.name = p.name;
        nm.userData.defaultColor = color;
        return nm;
      });
    }
  } else if (
    collectedMeshes.length === 1 &&
    !source.fileName.toLowerCase().endsWith('.stl')
  ) {
    const m = collectedMeshes[0];
    const baked = m.geometry.clone();
    baked.applyMatrix4(m.matrixWorld);
    const split = splitConnectedComponents(baked, m.name || source.name, 48);
    baked.dispose();
    if (split.length > 1) {
      effectiveMeshes = split.map((p, idx) => {
        const color = AUTO_PART_PALETTE[idx % AUTO_PART_PALETTE.length];
        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(color),
          metalness: 0.48,
          roughness: 0.34,
        });
        const nm = new THREE.Mesh(p.geometry, mat);
        nm.name = p.name;
        nm.userData.defaultColor = color;
        return nm;
      });
    }
  }

  const worldBox = new THREE.Box3();
  effectiveMeshes.forEach((m) => {
    m.updateWorldMatrix(true, false);
    worldBox.union(new THREE.Box3().setFromObject(m));
  });

  const center = worldBox.getCenter(new THREE.Vector3());
  const size = worldBox.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 1e-4);
  const normScale = 2.35 / maxDim;

  const rootGroup = new THREE.Group();
  rootGroup.name = source.name;

  const normalizedMeshes: THREE.Mesh[] = [];
  const usedNames = new Map<string, number>();

  effectiveMeshes.forEach((srcMesh, idx) => {
    srcMesh.updateWorldMatrix(true, false);

    const geo = srcMesh.geometry.clone();
    geo.applyMatrix4(srcMesh.matrixWorld);
    geo.translate(-center.x, -center.y, -center.z);
    geo.scale(normScale, normScale, normScale);
    if (!geo.getAttribute('normal')) {
      geo.computeVertexNormals();
    }
    geo.computeBoundingBox();
    geo.computeBoundingSphere();

    const partCenter = geo.boundingBox
      ? geo.boundingBox.getCenter(new THREE.Vector3())
      : new THREE.Vector3();
    geo.translate(-partCenter.x, -partCenter.y, -partCenter.z);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();

    const rawName = (srcMesh.name || '').trim() || `Part ${String(idx + 1).padStart(2, '0')}`;
    const seen = usedNames.get(rawName) ?? 0;
    usedNames.set(rawName, seen + 1);
    const uniqueName = seen === 0 ? rawName : `${rawName} (${seen + 1})`;

    const defaultColor = extractDefaultColor(srcMesh, idx);
    const origMat = cloneMaterialSafe(srcMesh.material);

    const mesh = new THREE.Mesh(geo, cloneMaterialSafe(origMat));
    mesh.name = uniqueName;
    mesh.position.copy(partCenter);
    mesh.userData.partId = `part-${idx}`;
    mesh.userData.defaultColor = defaultColor;

    rootGroup.add(mesh);
    normalizedMeshes.push(mesh);
  });

  rootGroup.updateMatrixWorld(true);
  const normBox = new THREE.Box3().setFromObject(rootGroup);
  const normCenter = normBox.getCenter(new THREE.Vector3());
  const normSphere = normBox.getBoundingSphere(new THREE.Sphere());
  const explodeMap = computeExplodeVectors(
    normalizedMeshes,
    normCenter,
    Math.max(0.8, normSphere.radius)
  );

  const parts: PartRecord[] = normalizedMeshes.map((mesh, idx) => {
    const id = `part-${idx}`;
    const defaultColor = String(
      mesh.userData.defaultColor ?? AUTO_PART_PALETTE[idx % AUTO_PART_PALETTE.length]
    );
    const triCount = getTriangleCount(mesh.geometry);

    const edgeThreshold = triCount > 35_000 ? 35 : 22;
    const edgesGeo = new THREE.EdgesGeometry(mesh.geometry, edgeThreshold);
    const edgesMat = new THREE.LineBasicMaterial({
      color: new THREE.Color('#7DD3FC'),
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const edgesLine = new THREE.LineSegments(edgesGeo, edgesMat);
    edgesLine.name = `${mesh.name}__edges`;
    edgesLine.raycast = () => {};
    mesh.add(edgesLine);

    const exp = explodeMap.get(mesh) ?? {
      dir: new THREE.Vector3(0, 1, 0),
      distance: 0.9,
    };

    return {
      id,
      name: mesh.name,
      mesh,
      edgesLine,
      originalMaterial: cloneMaterialSafe(mesh.material),
      defaultColor,
      triangleCount: triCount,
      basePosition: mesh.position.clone(),
      baseQuaternion: mesh.quaternion.clone(),
      baseScale: mesh.scale.clone(),
      explodeDir: exp.dir,
      explodeDistance: exp.distance,
    };
  });

  const partInfos: PartInfo[] = parts.map((p) => ({
    id: p.id,
    name: p.name,
    defaultColor: p.defaultColor,
    triangleCount: p.triangleCount,
  }));

  return {
    rootGroup,
    parts,
    partInfos,
    isSingleShellMesh: parts.length === 1,
  };
}

export function disposeAssembly(assembly: LoadedAssembly | null): void {
  if (!assembly) return;
  for (const part of assembly.parts) {
    part.mesh.geometry.dispose();
    const disposeMat = (m: THREE.Material | THREE.Material[]) => {
      if (Array.isArray(m)) m.forEach((item) => item.dispose());
      else m.dispose();
    };
    disposeMat(part.mesh.material);
    disposeMat(part.originalMaterial);
    part.edgesLine.geometry.dispose();
    disposeMat(part.edgesLine.material);
  }
}
