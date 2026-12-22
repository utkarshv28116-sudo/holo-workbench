import * as THREE from 'three';

export interface SplitPartResult {
  name: string;
  geometry: THREE.BufferGeometry;
  triangleCount: number;
}

class UnionFind {
  private parent: Int32Array;
  private rank: Uint8Array;

  constructor(size: number) {
    this.parent = new Int32Array(size);
    this.rank = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      this.parent[i] = i;
    }
  }

  find(x: number): number {
    let root = x;
    while (this.parent[root] !== root) {
      root = this.parent[root];
    }
    let curr = x;
    while (this.parent[curr] !== root) {
      const next = this.parent[curr];
      this.parent[curr] = root;
      curr = next;
    }
    return root;
  }

  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    if (this.rank[ra] < this.rank[rb]) {
      this.parent[ra] = rb;
    } else if (this.rank[ra] > this.rank[rb]) {
      this.parent[rb] = ra;
    } else {
      this.parent[rb] = ra;
      this.rank[ra]++;
    }
  }
}

/**
 * Splits a single BufferGeometry (e.g. a multi-body STL or merged mesh) into
 * independent BufferGeometries for each disconnected topological shell.
 */
export function splitConnectedComponents(
  geometry: THREE.BufferGeometry,
  baseName = 'Component',
  maxParts = 48
): SplitPartResult[] {
  const posAttr = geometry.getAttribute('position');
  if (!posAttr) return [];

  const indexAttr = geometry.getIndex();
  const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(posAttr.count / 3);
  if (triCount === 0) return [];

  // Guard for massive meshes so loading remains instant
  if (triCount > 250_000) {
    const cloned = geometry.clone();
    if (!cloned.getAttribute('normal')) cloned.computeVertexNormals();
    return [{ name: baseName, geometry: cloned, triangleCount: triCount }];
  }

  // Compute bounding box scale for adaptive quantization tolerance
  geometry.computeBoundingBox();
  const bbox = geometry.boundingBox ?? new THREE.Box3();
  const diag = Math.max(1e-3, bbox.getSize(new THREE.Vector3()).length());
  const quantScale = 10_000 / diag;

  const uf = new UnionFind(triCount);
  const vertexToTri = new Map<string, number>();

  const getVertexIndex = (t: number, corner: number): number =>
    indexAttr ? indexAttr.getX(t * 3 + corner) : t * 3 + corner;

  for (let t = 0; t < triCount; t++) {
    for (let c = 0; c < 3; c++) {
      const vi = getVertexIndex(t, c);
      const qx = Math.round(posAttr.getX(vi) * quantScale);
      const qy = Math.round(posAttr.getY(vi) * quantScale);
      const qz = Math.round(posAttr.getZ(vi) * quantScale);
      const key = `${qx},${qy},${qz}`;
      const prevTri = vertexToTri.get(key);
      if (prevTri === undefined) {
        vertexToTri.set(key, t);
      } else {
        uf.union(prevTri, t);
      }
    }
  }

  // Group triangles by component root
  const groups = new Map<number, number[]>();
  for (let t = 0; t < triCount; t++) {
    const root = uf.find(t);
    let arr = groups.get(root);
    if (!arr) {
      arr = [];
      groups.set(root, arr);
    }
    arr.push(t);
  }

  if (groups.size <= 1) {
    const cloned = geometry.clone();
    if (!cloned.getAttribute('normal')) cloned.computeVertexNormals();
    return [{ name: baseName, geometry: cloned, triangleCount: triCount }];
  }

  // Sort components largest -> smallest
  const sortedGroups = Array.from(groups.values()).sort((a, b) => b.length - a.length);

  // Merge excess tiny debris islands into the last bucket if > maxParts
  const finalBuckets: number[][] =
    sortedGroups.length <= maxParts
      ? sortedGroups
      : [
          ...sortedGroups.slice(0, maxParts - 1),
          sortedGroups.slice(maxParts - 1).flat(),
        ];

  const normAttr = geometry.getAttribute('normal');
  const uvAttr = geometry.getAttribute('uv');

  return finalBuckets.map((tris, idx) => {
    const vertCount = tris.length * 3;
    const positions = new Float32Array(vertCount * 3);
    const normals = normAttr ? new Float32Array(vertCount * 3) : null;
    const uvs = uvAttr ? new Float32Array(vertCount * 2) : null;

    let outV = 0;
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i];
      for (let c = 0; c < 3; c++) {
        const vi = getVertexIndex(t, c);
        positions[outV * 3] = posAttr.getX(vi);
        positions[outV * 3 + 1] = posAttr.getY(vi);
        positions[outV * 3 + 2] = posAttr.getZ(vi);

        if (normals && normAttr) {
          normals[outV * 3] = normAttr.getX(vi);
          normals[outV * 3 + 1] = normAttr.getY(vi);
          normals[outV * 3 + 2] = normAttr.getZ(vi);
        }
        if (uvs && uvAttr) {
          uvs[outV * 2] = uvAttr.getX(vi);
          uvs[outV * 2 + 1] = uvAttr.getY(vi);
        }
        outV++;
      }
    }

    const partGeom = new THREE.BufferGeometry();
    partGeom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    if (normals) {
      partGeom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    } else {
      partGeom.computeVertexNormals();
    }
    if (uvs) {
      partGeom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    }
    partGeom.computeBoundingBox();
    partGeom.computeBoundingSphere();

    const label = `${baseName} ${String(idx + 1).padStart(2, '0')}`;
    return {
      name: label,
      geometry: partGeom,
      triangleCount: tris.length,
    };
  });
}

/**
 * Slices a single geometry into N spatial bands along a chosen axis (X, Y, or Z),
 * enabling exploded inspection even on single-shell watertight STLs.
 */
export function sliceGeometryIntoLayers(
  geometry: THREE.BufferGeometry,
  axis: 'x' | 'y' | 'z',
  slices: number,
  baseName = 'Section'
): SplitPartResult[] {
  const posAttr = geometry.getAttribute('position');
  if (!posAttr) return [];

  const count = Math.max(2, Math.min(12, Math.round(slices)));
  const indexAttr = geometry.getIndex();
  const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(posAttr.count / 3);
  if (triCount === 0) return [];

  geometry.computeBoundingBox();
  const bbox = geometry.boundingBox ?? new THREE.Box3();
  const minVal = bbox.min[axis];
  const maxVal = bbox.max[axis];
  const span = Math.max(1e-5, maxVal - minVal);

  const buckets: number[][] = Array.from({ length: count }, () => []);
  const getVertexIndex = (t: number, corner: number): number =>
    indexAttr ? indexAttr.getX(t * 3 + corner) : t * 3 + corner;

  for (let t = 0; t < triCount; t++) {
    let sum = 0;
    for (let c = 0; c < 3; c++) {
      const vi = getVertexIndex(t, c);
      sum += axis === 'x' ? posAttr.getX(vi) : axis === 'y' ? posAttr.getY(vi) : posAttr.getZ(vi);
    }
    const centroid = sum / 3;
    const normalized = (centroid - minVal) / span;
    const bucketIdx = Math.max(0, Math.min(count - 1, Math.floor(normalized * count)));
    buckets[bucketIdx].push(t);
  }

  const normAttr = geometry.getAttribute('normal');
  const results: SplitPartResult[] = [];

  buckets.forEach((tris, idx) => {
    if (tris.length === 0) return;
    const positions = new Float32Array(tris.length * 9);
    const normals = normAttr ? new Float32Array(tris.length * 9) : null;
    let outV = 0;
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i];
      for (let c = 0; c < 3; c++) {
        const vi = getVertexIndex(t, c);
        positions[outV * 3] = posAttr.getX(vi);
        positions[outV * 3 + 1] = posAttr.getY(vi);
        positions[outV * 3 + 2] = posAttr.getZ(vi);
        if (normals && normAttr) {
          normals[outV * 3] = normAttr.getX(vi);
          normals[outV * 3 + 1] = normAttr.getY(vi);
          normals[outV * 3 + 2] = normAttr.getZ(vi);
        }
        outV++;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    if (normals) {
      g.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    } else {
      g.computeVertexNormals();
    }
    g.computeBoundingBox();
    g.computeBoundingSphere();
    results.push({
      name: `${baseName} ${axis.toUpperCase()}-${idx + 1}`,
      geometry: g,
      triangleCount: tris.length,
    });
  });

  return results;
}

export interface ExplodableMeshItem {
  mesh: THREE.Mesh;
  explodeDir: THREE.Vector3;
  explodeDistance: number;
}

/**
 * Computes clean radial + axial explode vectors for a set of assembly parts
 * so concentric shells and stacked components separate without overlapping.
 */
export function computeExplodeVectors(
  meshes: THREE.Mesh[],
  assemblyCenter: THREE.Vector3,
  assemblyRadius: number
): Map<THREE.Mesh, { dir: THREE.Vector3; distance: number }> {
  const result = new Map<THREE.Mesh, { dir: THREE.Vector3; distance: number }>();
  const count = meshes.length;
  const baseSpread = Math.max(0.65, assemblyRadius * 0.95);

  meshes.forEach((mesh, idx) => {
    // Allow built-in assemblies to specify an explicit crisp engineering explode vector
    const customVec = mesh.userData?.explodeVector as [number, number, number] | undefined;
    if (customVec) {
      const v = new THREE.Vector3(customVec[0], customVec[1], customVec[2]);
      const dist = v.length();
      result.set(mesh, {
        dir: dist > 1e-4 ? v.clone().normalize() : new THREE.Vector3(0, 1, 0),
        distance: dist * Math.max(0.75, assemblyRadius * 0.72),
      });
      return;
    }

    mesh.updateWorldMatrix(true, false);
    const box = new THREE.Box3().setFromObject(mesh);
    const partCenter = box.getCenter(new THREE.Vector3());
    const offset = partCenter.clone().sub(assemblyCenter);
    const radialDist = offset.length();

    if (radialDist > assemblyRadius * 0.08) {
      const dir = offset.normalize();
      const distance = baseSpread * (0.55 + Math.min(1.0, radialDist / Math.max(assemblyRadius, 0.1)) * 0.75);
      result.set(mesh, { dir, distance });
    } else {
      // Concentric part sitting near origin: distribute cleanly along axial Y & subtle golden-angle azimuth
      const normalizedRank = count > 1 ? (idx / (count - 1)) * 2 - 1 : 0;
      const angle = idx * 2.3999632;
      const dir = new THREE.Vector3(
        Math.cos(angle) * 0.25,
        normalizedRank >= 0 ? Math.max(0.35, normalizedRank) : Math.min(-0.35, normalizedRank),
        Math.sin(angle) * 0.25
      ).normalize();
      result.set(mesh, { dir, distance: baseSpread * (0.45 + Math.abs(normalizedRank) * 0.65) });
    }
  });

  return result;
}
