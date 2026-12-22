import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type {
  CameraPreset,
  HandCursorState,
  PartInfo,
  TransformState,
  WorkbenchState,
} from '../types/workbench';
import {
  disposeAssembly,
  loadAssembly,
  type LoadedAssembly,
} from './modelLoader';
import {
  applyAssemblyExplosion,
  applyAssemblyMaterials,
} from './materialSystem';

interface HoloViewportProps {
  state: WorkbenchState;
  transformRef: React.MutableRefObject<TransformState>;
  handCursorRef: React.MutableRefObject<HandCursorState>;
  activePartDragRef: React.MutableRefObject<{
    partId: string;
    offset: [number, number, number];
  } | null>;
  cameraPresetTrigger: { preset: CameraPreset; seq: number } | null;
  isDisplayWindow?: boolean;
  onPartsLoaded?: (parts: PartInfo[], isSingleShell: boolean) => void;
  onModelError?: (error: string | null) => void;
  onSelectPart?: (partId: string | null) => void;
  onCommitPartOffset?: (partId: string, offset: [number, number, number]) => void;
  onTransformChanged?: () => void;
}

const PRESET_QUATERNIONS: Record<CameraPreset, THREE.Quaternion> = {
  iso: new THREE.Quaternion().setFromEuler(new THREE.Euler(0.32, -0.52, 0, 'YXZ')),
  front: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0, 'YXZ')),
  top: new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0, 'YXZ')),
  side: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -Math.PI / 2, 0, 'YXZ')),
};

export const HoloViewport: React.FC<HoloViewportProps> = ({
  state,
  transformRef,
  handCursorRef,
  activePartDragRef,
  cameraPresetTrigger,
  isDisplayWindow = false,
  onPartsLoaded,
  onModelError,
  onSelectPart,
  onCommitPartOffset,
  onTransformChanged,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const cursorElRef = useRef<HTMLDivElement | null>(null);
  const cursorRingRef = useRef<SVGCircleElement | null>(null);
  const cursorLabelRef = useRef<HTMLSpanElement | null>(null);

  const [loadingModel, setLoadingModel] = useState(false);

  const stateRef = useRef(state);
  stateRef.current = state;

  const callbacksRef = useRef({
    onPartsLoaded,
    onModelError,
    onSelectPart,
    onCommitPartOffset,
    onTransformChanged,
  });
  callbacksRef.current = {
    onPartsLoaded,
    onModelError,
    onSelectPart,
    onCommitPartOffset,
    onTransformChanged,
  };

  const sceneRefs = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    pivot: THREE.Group;
    assembly: LoadedAssembly | null;
    hoveredPartId: string | null;
    smoothExplode: number;
    smoothQuat: THREE.Quaternion;
    smoothPos: THREE.Vector3;
    smoothScale: number;
    dwellPartId: string | null;
    dwellStartMs: number;
    dwellTriggered: boolean;
  } | null>(null);

  useEffect(() => {
    if (!cameraPresetTrigger) return;
    const q = PRESET_QUATERNIONS[cameraPresetTrigger.preset] ?? PRESET_QUATERNIONS.iso;
    transformRef.current.quaternion = [q.x, q.y, q.z, q.w];
    transformRef.current.position = [0, 0, 0];
    callbacksRef.current.onTransformChanged?.();
  }, [cameraPresetTrigger, transformRef]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(width, height, false);
    renderer.setClearColor('#000000', 1);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();

    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envRT = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = envRT.texture;
    roomEnv.dispose();
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.05, 100);
    camera.position.set(0, 0.2, 5.1);
    camera.lookAt(0, 0, 0);

    // Crisp balanced 3-point studio lighting
    scene.add(new THREE.AmbientLight('#E2ECFA', 0.7));

    const keyLight = new THREE.DirectionalLight('#FFFFFF', 2.0);
    keyLight.position.set(4.5, 6.0, 5.5);
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight('#CBD5E1', 0.9);
    fillLight.position.set(-5.0, 1.5, 3.0);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight('#93C5FD', 1.0);
    rimLight.position.set(0, 3.5, -5.5);
    scene.add(rimLight);

    const pivot = new THREE.Group();
    pivot.name = 'ModelPivot';
    scene.add(pivot);

    sceneRefs.current = {
      renderer,
      scene,
      camera,
      pivot,
      assembly: null,
      hoveredPartId: null,
      smoothExplode: transformRef.current.explodeFactor,
      smoothQuat: new THREE.Quaternion(...transformRef.current.quaternion),
      smoothPos: new THREE.Vector3(...transformRef.current.position),
      smoothScale: transformRef.current.scale,
      dwellPartId: null,
      dwellStartMs: 0,
      dwellTriggered: false,
    };

    const dom = renderer.domElement;
    const raycaster = new THREE.Raycaster();
    const pointerNDC = new THREE.Vector2();

    let dragging = false;
    let dragButton = 0;
    let downX = 0;
    let downY = 0;
    let lastX = 0;
    let lastY = 0;
    let movedDist = 0;
    let draggingSelectedPart = false;

    const pickPartAtClientPos = (clientX: number, clientY: number): string | null => {
      const ctx = sceneRefs.current;
      if (!ctx || !ctx.assembly) return null;
      const rect = dom.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNDC, ctx.camera);
      const visibleMeshes = ctx.assembly.parts
        .filter((p) => p.mesh.visible)
        .map((p) => p.mesh);
      const hits = raycaster.intersectObjects(visibleMeshes, false);
      if (hits.length > 0) {
        return String(hits[0].object.userData?.partId ?? '') || null;
      }
      return null;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (isDisplayWindow || !sceneRefs.current?.assembly) return;
      dragging = true;
      dragButton = e.button;
      downX = e.clientX;
      downY = e.clientY;
      lastX = e.clientX;
      lastY = e.clientY;
      movedDist = 0;
      dom.setPointerCapture(e.pointerId);

      const st = stateRef.current;
      if (dragButton === 0 && st.interactionMode === 'part' && st.selectedPartId) {
        draggingSelectedPart = true;
        const curOv = st.partOverrides[st.selectedPartId]?.offset ?? [0, 0, 0];
        activePartDragRef.current = {
          partId: st.selectedPartId,
          offset: [curOv[0], curOv[1], curOv[2]],
        };
      } else {
        draggingSelectedPart = false;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (isDisplayWindow) return;
      const ctx = sceneRefs.current;
      if (!ctx || !ctx.assembly) return;

      if (!dragging) {
        const hitId = pickPartAtClientPos(e.clientX, e.clientY);
        if (hitId !== ctx.hoveredPartId) {
          ctx.hoveredPartId = hitId;
          dom.style.cursor = hitId ? 'pointer' : 'grab';
          const st = stateRef.current;
          applyAssemblyMaterials(ctx.assembly.parts, {
            globalRenderMode: st.renderMode,
            globalOpacity: st.opacity,
            globalTintColor: st.tintColor,
            wireframe: false,
            showEdges: st.showEdges,
            selectedPartId: st.selectedPartId,
            hoveredPartId: hitId,
            isolatedPartId: st.isolatedPartId,
            partOverrides: st.partOverrides,
          });
        }
        return;
      }

      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      movedDist += Math.hypot(dx, dy);

      const rect = dom.getBoundingClientRect();
      const normX = dx / Math.max(rect.width, 1);
      const normY = dy / Math.max(rect.height, 1);

      if (draggingSelectedPart && activePartDragRef.current) {
        const worldDelta = new THREE.Vector3(normX * 4.2, -normY * 4.2, 0);
        const invPivotQ = new THREE.Quaternion(...transformRef.current.quaternion).invert();
        const scale = Math.max(0.25, transformRef.current.scale);
        worldDelta.applyQuaternion(invPivotQ).divideScalar(scale);

        const cur = activePartDragRef.current.offset;
        activePartDragRef.current = {
          partId: activePartDragRef.current.partId,
          offset: [cur[0] + worldDelta.x, cur[1] + worldDelta.y, cur[2] + worldDelta.z],
        };
        callbacksRef.current.onTransformChanged?.();
      } else if (dragButton === 2 || e.shiftKey) {
        transformRef.current.position = [
          Math.max(-2.8, Math.min(2.8, transformRef.current.position[0] + normX * 4.2)),
          Math.max(-2.2, Math.min(2.2, transformRef.current.position[1] - normY * 4.2)),
          transformRef.current.position[2],
        ];
        callbacksRef.current.onTransformChanged?.();
      } else {
        const curQ = new THREE.Quaternion(...transformRef.current.quaternion);
        const qYaw = new THREE.Quaternion().setFromAxisAngle(
          new THREE.Vector3(0, 1, 0),
          normX * Math.PI * 2.1
        );
        const qPitch = new THREE.Quaternion().setFromAxisAngle(
          new THREE.Vector3(1, 0, 0),
          normY * Math.PI * 1.9
        );
        curQ.premultiply(qYaw).premultiply(qPitch).normalize();
        transformRef.current.quaternion = [curQ.x, curQ.y, curQ.z, curQ.w];
        callbacksRef.current.onTransformChanged?.();
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (isDisplayWindow || !dragging) return;
      dragging = false;
      try {
        dom.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }

      if (draggingSelectedPart && activePartDragRef.current) {
        const committed = activePartDragRef.current;
        activePartDragRef.current = null;
        draggingSelectedPart = false;
        if (movedDist > 4) {
          callbacksRef.current.onCommitPartOffset?.(committed.partId, committed.offset);
          return;
        }
      }

      if (movedDist < 6 && dragButton === 0) {
        const hitId = pickPartAtClientPos(downX, downY);
        callbacksRef.current.onSelectPart?.(hitId);
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (isDisplayWindow || !sceneRefs.current?.assembly) return;
      e.preventDefault();
      const factor = e.deltaY > 0 ? 0.92 : 1.08;
      transformRef.current.scale = Math.max(
        0.3,
        Math.min(3.6, transformRef.current.scale * factor)
      );
      callbacksRef.current.onTransformChanged?.();
    };

    const onContextMenu = (e: MouseEvent) => e.preventDefault();

    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointermove', onPointerMove);
    dom.addEventListener('pointerup', onPointerUp);
    dom.addEventListener('pointercancel', onPointerUp);
    dom.addEventListener('wheel', onWheel, { passive: false });
    dom.addEventListener('contextmenu', onContextMenu);

    const resizeObs = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || !sceneRefs.current) return;
      const w = Math.max(Math.floor(entry.contentRect.width), 1);
      const h = Math.max(Math.floor(entry.contentRect.height), 1);
      sceneRefs.current.renderer.setSize(w, h, false);
      sceneRefs.current.camera.aspect = w / h;
      sceneRefs.current.camera.updateProjectionMatrix();
    });
    resizeObs.observe(container);

    let rafId = 0;
    let lastFrameMs = performance.now();
    const targetQ = new THREE.Quaternion();
    const targetP = new THREE.Vector3();
    const handRay = new THREE.Raycaster();
    const handNDC = new THREE.Vector2();

    const animate = (nowMs: number) => {
      rafId = requestAnimationFrame(animate);
      const ctx = sceneRefs.current;
      if (!ctx) return;

      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;

      const st = stateRef.current;
      const lerpAlpha = 1 - Math.exp(-dt * 28);

      targetQ.set(...transformRef.current.quaternion);
      targetP.set(...transformRef.current.position);
      ctx.smoothQuat.slerp(targetQ, lerpAlpha);
      ctx.smoothPos.lerp(targetP, lerpAlpha);
      ctx.smoothScale += (transformRef.current.scale - ctx.smoothScale) * lerpAlpha;
      ctx.smoothExplode += (transformRef.current.explodeFactor - ctx.smoothExplode) * lerpAlpha;

      ctx.pivot.quaternion.copy(ctx.smoothQuat);
      ctx.pivot.position.copy(ctx.smoothPos);
      ctx.pivot.scale.setScalar(ctx.smoothScale);

      // Keep full model comfortably inside frame even when exploded or narrow
      const aspect = Math.max(0.45, ctx.camera.aspect);
      const narrowBoost = aspect < 1.15 ? 1.15 / aspect : 1.0;
      const desiredCamZ = (4.8 + ctx.smoothExplode * 1.55) * Math.min(1.85, narrowBoost);
      ctx.camera.position.z += (desiredCamZ - ctx.camera.position.z) * lerpAlpha;
      ctx.camera.lookAt(0, 0, 0);

      if (ctx.assembly) {
        applyAssemblyExplosion(
          ctx.assembly.parts,
          ctx.smoothExplode,
          st.partOverrides,
          activePartDragRef.current
        );
      }

      const cursor = handCursorRef.current;
      const showCursor =
        cursor.visible &&
        Boolean(ctx.assembly) &&
        (!isDisplayWindow || st.display.showHandCursor);
      if (cursorElRef.current) {
        cursorElRef.current.style.opacity = showCursor ? '1' : '0';
        if (showCursor) {
          cursorElRef.current.style.left = `${cursor.x * 100}%`;
          cursorElRef.current.style.top = `${cursor.y * 100}%`;
        }
      }

      if (!isDisplayWindow && cursor.visible && ctx.assembly) {
        handNDC.set(cursor.x * 2 - 1, -(cursor.y * 2 - 1));
        handRay.setFromCamera(handNDC, ctx.camera);
        const visibleMeshes = ctx.assembly.parts
          .filter((p) => p.mesh.visible)
          .map((p) => p.mesh);
        const hits = handRay.intersectObjects(visibleMeshes, false);
        const hitPartId =
          hits.length > 0 ? String(hits[0].object.userData?.partId ?? '') || null : null;
        const hitPartName = hitPartId
          ? ctx.assembly.parts.find((p) => p.id === hitPartId)?.name ?? null
          : null;

        if (hitPartId !== ctx.hoveredPartId) {
          ctx.hoveredPartId = hitPartId;
          applyAssemblyMaterials(ctx.assembly.parts, {
            globalRenderMode: st.renderMode,
            globalOpacity: st.opacity,
            globalTintColor: st.tintColor,
            wireframe: false,
            showEdges: st.showEdges,
            selectedPartId: st.selectedPartId,
            hoveredPartId: hitPartId,
            isolatedPartId: st.isolatedPartId,
            partOverrides: st.partOverrides,
          });
        }

        if (hitPartId) {
          if (ctx.dwellPartId !== hitPartId) {
            ctx.dwellPartId = hitPartId;
            ctx.dwellStartMs = nowMs;
            ctx.dwellTriggered = false;
          }
          const progress = Math.min(1, (nowMs - ctx.dwellStartMs) / 620);
          cursor.dwellProgress = progress;
          cursor.hoveredPartName = hitPartName;
          if (progress >= 1 && !ctx.dwellTriggered) {
            ctx.dwellTriggered = true;
            callbacksRef.current.onSelectPart?.(hitPartId);
          }
        } else {
          ctx.dwellPartId = null;
          ctx.dwellTriggered = false;
          cursor.dwellProgress = 0;
          cursor.hoveredPartName = null;
        }
      } else if (!cursor.visible) {
        ctx.dwellPartId = null;
        ctx.dwellTriggered = false;
      }

      if (cursorRingRef.current) {
        const circ = 2 * Math.PI * 16;
        cursorRingRef.current.style.strokeDashoffset = String(
          circ * (1 - (cursor.dwellProgress || 0))
        );
      }
      if (cursorLabelRef.current) {
        cursorLabelRef.current.textContent = cursor.hoveredPartName ?? '';
        cursorLabelRef.current.style.opacity = cursor.hoveredPartName ? '1' : '0';
      }

      ctx.renderer.render(ctx.scene, ctx.camera);
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      resizeObs.disconnect();
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointermove', onPointerMove);
      dom.removeEventListener('pointerup', onPointerUp);
      dom.removeEventListener('pointercancel', onPointerUp);
      dom.removeEventListener('wheel', onWheel);
      dom.removeEventListener('contextmenu', onContextMenu);

      if (sceneRefs.current?.assembly) {
        disposeAssembly(sceneRefs.current.assembly);
      }
      envRT.dispose();
      renderer.dispose();
      if (dom.parentElement === container) {
        container.removeChild(dom);
      }
      sceneRefs.current = null;
    };
  }, [activePartDragRef, handCursorRef, isDisplayWindow, transformRef]);

  const modelKey = state.model
    ? `${state.model.id}:${state.model.sliceAxis ?? ''}:${state.model.sliceCount ?? ''}`
    : 'none';

  useEffect(() => {
    let cancelled = false;
    callbacksRef.current.onModelError?.(null);

    if (!state.model) {
      const ctx = sceneRefs.current;
      if (ctx?.assembly) {
        ctx.pivot.remove(ctx.assembly.rootGroup);
        disposeAssembly(ctx.assembly);
        ctx.assembly = null;
      }
      callbacksRef.current.onPartsLoaded?.([], false);
      setLoadingModel(false);
      return;
    }

    setLoadingModel(true);
    loadAssembly(state.model)
      .then((loaded) => {
        if (cancelled) {
          disposeAssembly(loaded);
          return;
        }
        const ctx = sceneRefs.current;
        if (!ctx) {
          disposeAssembly(loaded);
          return;
        }
        if (ctx.assembly) {
          ctx.pivot.remove(ctx.assembly.rootGroup);
          disposeAssembly(ctx.assembly);
        }

        ctx.assembly = loaded;
        ctx.hoveredPartId = null;
        ctx.pivot.add(loaded.rootGroup);

        const st = stateRef.current;
        applyAssemblyMaterials(loaded.parts, {
          globalRenderMode: st.renderMode,
          globalOpacity: st.opacity,
          globalTintColor: st.tintColor,
          wireframe: false,
          showEdges: st.showEdges,
          selectedPartId: st.selectedPartId,
          hoveredPartId: null,
          isolatedPartId: st.isolatedPartId,
          partOverrides: st.partOverrides,
        });

        applyAssemblyExplosion(
          loaded.parts,
          transformRef.current.explodeFactor,
          st.partOverrides,
          activePartDragRef.current
        );

        callbacksRef.current.onPartsLoaded?.(loaded.partInfos, loaded.isSingleShellMesh);
        setLoadingModel(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Failed to load 3D model.';
        callbacksRef.current.onModelError?.(msg);
        setLoadingModel(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelKey]);

  useEffect(() => {
    const ctx = sceneRefs.current;
    if (!ctx?.assembly) return;
    applyAssemblyMaterials(ctx.assembly.parts, {
      globalRenderMode: state.renderMode,
      globalOpacity: state.opacity,
      globalTintColor: state.tintColor,
      wireframe: false,
      showEdges: state.showEdges,
      selectedPartId: state.selectedPartId,
      hoveredPartId: ctx.hoveredPartId,
      isolatedPartId: state.isolatedPartId,
      partOverrides: state.partOverrides,
    });
  }, [
    state.renderMode,
    state.opacity,
    state.tintColor,
    state.showEdges,
    state.selectedPartId,
    state.isolatedPartId,
    state.partOverrides,
  ]);

  const flipTransform =
    isDisplayWindow && (state.display.mirrorX || state.display.mirrorY)
      ? `scale(${state.display.mirrorX ? -1 : 1}, ${state.display.mirrorY ? -1 : 1})`
      : undefined;

  return (
    <div className="viewport-root" style={{ transform: flipTransform }}>
      <div ref={containerRef} className="viewport-canvas-host" />

      <div ref={cursorElRef} className="hand-reticle" style={{ opacity: 0 }}>
        <svg width="40" height="40" viewBox="0 0 40 40">
          <circle
            cx="20"
            cy="20"
            r="16"
            fill="none"
            stroke="rgba(244, 243, 238, 0.25)"
            strokeWidth="2"
          />
          <circle
            ref={cursorRingRef}
            cx="20"
            cy="20"
            r="16"
            fill="none"
            stroke="#F4F3EE"
            strokeWidth="2.2"
            strokeDasharray={String(2 * Math.PI * 16)}
            strokeDashoffset={String(2 * Math.PI * 16)}
            transform="rotate(-90 20 20)"
          />
          <circle cx="20" cy="20" r="3" fill="#FFFFFF" />
        </svg>
        <span ref={cursorLabelRef} className="reticle-label" />
      </div>

      {loadingModel && (
        <div className="viewport-loader">
          <div className="spinner" />
          <span>Loading model...</span>
        </div>
      )}
    </div>
  );
};
