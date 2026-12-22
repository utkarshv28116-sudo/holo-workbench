import * as THREE from 'three';
import type { PartOverride, RenderMode } from '../types/workbench';
import type { PartRecord } from './modelLoader';

export interface MaterialSyncOptions {
  globalRenderMode: RenderMode;
  globalOpacity: number;
  globalTintColor: string;
  wireframe: boolean;
  showEdges: boolean;
  selectedPartId: string | null;
  hoveredPartId: string | null;
  isolatedPartId: string | null;
  partOverrides: Record<string, PartOverride>;
}

function disposeMaterialSafe(mat: THREE.Material | THREE.Material[]): void {
  if (Array.isArray(mat)) {
    mat.forEach((m) => m.dispose());
  } else {
    mat.dispose();
  }
}

/**
 * Applies either crystal-clear Transparent (Hologram / X-Ray Glass) or Colored (Studio PBR)
 * materials per-part, honoring individual part overrides, selection highlight, hover, and isolation.
 */
export function applyAssemblyMaterials(
  parts: PartRecord[],
  opts: MaterialSyncOptions
): void {
  const {
    globalRenderMode,
    globalOpacity,
    globalTintColor,
    wireframe,
    showEdges,
    selectedPartId,
    hoveredPartId,
    isolatedPartId,
    partOverrides,
  } = opts;

  const hasSelection = Boolean(selectedPartId) && !isolatedPartId;

  for (const part of parts) {
    const ov = partOverrides[part.id];
    const isIsolatedTarget = !isolatedPartId || isolatedPartId === part.id;
    const isVisible = isIsolatedTarget && (ov?.visible ?? true);
    part.mesh.visible = isVisible;

    if (!isVisible) continue;

    const effectiveMode: RenderMode = ov?.renderMode ?? globalRenderMode;
    const isSelected = selectedPartId === part.id;
    const isHovered = hoveredPartId === part.id;
    const isDimmed = hasSelection && !isSelected && !isHovered;

    // Color priority: per-part override > (globalTintColor in transparent mode OR part.defaultColor in colored mode)
    const partHexColor =
      ov?.color ?? (effectiveMode === 'transparent' ? globalTintColor : part.defaultColor);
    const baseColor = new THREE.Color(partHexColor);

    const effectiveOpacity = Math.max(
      0.08,
      Math.min(0.95, ov?.opacity ?? globalOpacity)
    );

    // Replace active mesh material cleanly (preserving originalMaterial intact for later)
    disposeMaterialSafe(part.mesh.material);

    if (effectiveMode === 'transparent') {
      const finalOpacity = isSelected
        ? Math.min(0.88, effectiveOpacity + 0.24)
        : isHovered
          ? Math.min(0.75, effectiveOpacity + 0.14)
          : isDimmed
            ? Math.max(0.08, effectiveOpacity * 0.45)
            : effectiveOpacity;

      const mat = new THREE.MeshPhysicalMaterial({
        color: baseColor,
        emissive: baseColor.clone(),
        emissiveIntensity: isSelected ? 0.62 : isHovered ? 0.42 : isDimmed ? 0.12 : 0.28,
        metalness: 0.12,
        roughness: 0.14,
        clearcoat: 0.85,
        clearcoatRoughness: 0.12,
        transparent: true,
        opacity: finalOpacity,
        depthWrite: false,
        side: THREE.DoubleSide,
        wireframe,
      });

      part.mesh.material = mat;
      part.mesh.renderOrder = isSelected ? 4 : isHovered ? 3 : 2;

      // Crisp holographic blueprint edge lines
      const edgeMat = part.edgesLine.material as THREE.LineBasicMaterial;
      part.edgesLine.visible = showEdges || isSelected || isHovered;
      edgeMat.color.copy(isSelected ? new THREE.Color('#FFFFFF') : baseColor.clone().lerp(new THREE.Color('#FFFFFF'), 0.35));
      edgeMat.opacity = isSelected ? 0.98 : isHovered ? 0.9 : isDimmed ? 0.24 : 0.72;
      edgeMat.needsUpdate = true;
    } else {
      // Colored / Solid PBR Mode
      const hasCustomColor = Boolean(ov?.color);
      const origMat = Array.isArray(part.originalMaterial)
        ? part.originalMaterial[0]
        : part.originalMaterial;
      const origStd = origMat as THREE.MeshStandardMaterial;
      const hasTexture = Boolean(origStd && 'map' in origStd && origStd.map);

      let mat: THREE.MeshStandardMaterial;
      if (hasTexture && !hasCustomColor) {
        // Preserve original GLB/OBJ textured material
        mat = origStd.clone();
        mat.transparent = isDimmed;
        mat.opacity = isDimmed ? 0.35 : 1.0;
        mat.depthWrite = !isDimmed;
        mat.wireframe = wireframe;
      } else {
        mat = new THREE.MeshStandardMaterial({
          color: baseColor,
          metalness: origStd?.metalness ?? 0.65,
          roughness: origStd?.roughness ?? 0.26,
          emissive: isSelected
            ? baseColor.clone()
            : isHovered
              ? baseColor.clone()
              : origStd?.emissive
                ? origStd.emissive.clone()
                : new THREE.Color('#000000'),
          emissiveIntensity: isSelected
            ? 0.32
            : isHovered
              ? 0.18
              : origStd?.emissiveIntensity ?? 0,
          transparent: isDimmed,
          opacity: isDimmed ? 0.32 : 1.0,
          depthWrite: !isDimmed,
          side: THREE.FrontSide,
          wireframe,
        });
      }

      part.mesh.material = mat;
      part.mesh.renderOrder = isDimmed ? 1 : 0;

      // Subtle crisp CAD edge lines in colored mode if enabled, or crisp white highlight on selection
      const edgeMat = part.edgesLine.material as THREE.LineBasicMaterial;
      part.edgesLine.visible = showEdges || isSelected || isHovered;
      edgeMat.color.copy(
        isSelected
          ? new THREE.Color('#38BDF8')
          : isHovered
            ? new THREE.Color('#FFFFFF')
            : new THREE.Color('#0F172A').lerp(baseColor, 0.35)
      );
      edgeMat.opacity = isSelected ? 0.95 : isHovered ? 0.75 : isDimmed ? 0.12 : 0.32;
      edgeMat.needsUpdate = true;
    }
  }
}

/**
 * Updates each part's local position from explodeFactor + any individual grabbed part offset.
 */
export function applyAssemblyExplosion(
  parts: PartRecord[],
  explodeFactor: number,
  partOverrides: Record<string, PartOverride>,
  activePartDrag?: { partId: string; offset: [number, number, number] } | null
): void {
  const clampedExplode = Math.max(0, Math.min(1.5, explodeFactor));

  for (const part of parts) {
    const ov = partOverrides[part.id];
    const ox =
      activePartDrag && activePartDrag.partId === part.id
        ? activePartDrag.offset[0]
        : ov?.offset?.[0] ?? 0;
    const oy =
      activePartDrag && activePartDrag.partId === part.id
        ? activePartDrag.offset[1]
        : ov?.offset?.[1] ?? 0;
    const oz =
      activePartDrag && activePartDrag.partId === part.id
        ? activePartDrag.offset[2]
        : ov?.offset?.[2] ?? 0;

    part.mesh.position.set(
      part.basePosition.x + part.explodeDir.x * part.explodeDistance * clampedExplode + ox,
      part.basePosition.y + part.explodeDir.y * part.explodeDistance * clampedExplode + oy,
      part.basePosition.z + part.explodeDir.z * part.explodeDistance * clampedExplode + oz
    );

    if (ov?.rotation) {
      part.mesh.rotation.set(ov.rotation[0], ov.rotation[1], ov.rotation[2]);
    } else {
      part.mesh.quaternion.copy(part.baseQuaternion);
    }
  }
}
