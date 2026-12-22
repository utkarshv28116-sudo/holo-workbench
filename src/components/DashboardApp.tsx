import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import {
  Camera,
  CameraOff,
  Download,
  FlipHorizontal2,
  FlipVertical2,
  Mic,
  MicOff,
  Monitor,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  AUTO_PART_PALETTE,
  COLOR_SWATCHES,
  createDefaultTransform,
  createDefaultWorkbenchState,
  type CameraPreset,
  type DisplaySettings,
  type GestureStatus,
  type HandCursorState,
  type PartInfo,
  type PartOverride,
  type RenderMode,
  type TrackingSettings,
  type TransformState,
  type UploadedModelMeta,
  type WorkbenchState,
} from '../types/workbench';
import { HoloViewport } from '../three/HoloViewport';
import { PrecisionHandTracker } from '../tracking/handTracker';
import { WebcamHud } from '../tracking/WebcamHud';
import { HoloSyncChannel, launchDisplayWindow } from '../sync/syncChannel';
import {
  deleteUploadedModel,
  getUploadedModel,
  listUploadedModels,
  saveUploadedModel,
} from '../utils/modelStorage';
import { WavAudioRecorder } from '../utils/audioRecorder';
import { PartsInspector } from './PartsInspector';

const SUPPORTED_EXTENSIONS = new Set(['glb', 'gltf', 'obj', 'stl', 'fbx', '3mf']);

const DEFAULT_GESTURE_STATUS: GestureStatus = {
  handsDetected: 0,
  gesture: 'none',
  pinchStrengthL: 0,
  pinchStrengthR: 0,
  cursor: { x: 0.5, y: 0.5, visible: false, dwellProgress: 0 },
  fps: 0,
};

function formatCameraError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : '';
  const msg = err instanceof Error ? err.message : '';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera detected on this PC. Plug in a USB webcam or connect a phone camera (Phone Link, DroidCam, or Camo) and click Refresh.';
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Camera access was blocked. Allow camera permission in Windows Privacy settings or launch via Launch Holo Workbench.bat.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Camera is currently in use by another app. Close other video apps and try again.';
  }
  return msg || 'Unable to connect to camera.';
}

export const DashboardApp: React.FC = () => {
  const [state, setState] = useState<WorkbenchState>(() => createDefaultWorkbenchState());
  const [parts, setParts] = useState<PartInfo[]>([]);
  const [isSingleShell, setIsSingleShell] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [uploadedModels, setUploadedModels] = useState<UploadedModelMeta[]>([]);

  const [explodeUi, setExplodeUi] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Camera & Hand Tracking state
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStatusText, setCameraStatusText] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraDevices, setCameraDevices] = useState<MediaDeviceInfo[]>([]);
  const [gestureStatus, setGestureStatus] = useState<GestureStatus>(DEFAULT_GESTURE_STATUS);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const landmarksRef = useRef<NormalizedLandmark[][]>([]);
  const trackerRef = useRef<PrecisionHandTracker | null>(null);

  // Dual-monitor sync state
  const [displayConnected, setDisplayConnected] = useState(false);
  const [monitorCount, setMonitorCount] = useState<number>(1);
  const syncChannelRef = useRef<HoloSyncChannel | null>(null);
  const lastDisplayHeartbeatRef = useRef<number>(0);

  // Voice-to-3D local AI studio state
  const [ollamaRunning, setOllamaRunning] = useState(false);
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [selectedAiModel, setSelectedAiModel] = useState('qwen3.5-4b-fast:latest');
  const [promptText, setPromptText] = useState('');
  const [editMode, setEditMode] = useState(false);
  const [modelScripts, setModelScripts] = useState<Record<string, string>>({});
  const [aiStatusText, setAiStatusText] = useState<string | null>(null);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const recorderRef = useRef<WavAudioRecorder | null>(null);

  // High-frequency 3D refs
  const transformRef = useRef<TransformState>(createDefaultTransform());
  const handCursorRef = useRef<HandCursorState>({
    x: 0.5,
    y: 0.5,
    visible: false,
    dwellProgress: 0,
  });
  const activePartDragRef = useRef<{
    partId: string;
    offset: [number, number, number];
  } | null>(null);
  const [cameraPresetTrigger, setCameraPresetTrigger] = useState<{
    preset: CameraPreset;
    seq: number;
  } | null>(null);

  const stateRef = useRef(state);
  stateRef.current = state;
  const partsRef = useRef(parts);
  partsRef.current = parts;

  const broadcastTransform = useCallback(() => {
    syncChannelRef.current?.post({
      type: 'TRANSFORM_TICK',
      payload: {
        quaternion: transformRef.current.quaternion,
        position: transformRef.current.position,
        scale: transformRef.current.scale,
        explodeFactor: transformRef.current.explodeFactor,
        cursor: handCursorRef.current,
        activePartDrag: activePartDragRef.current,
      },
    });
  }, []);

  // Load saved uploaded models from IndexedDB on mount
  useEffect(() => {
    listUploadedModels()
      .then(setUploadedModels)
      .catch(() => {});
  }, []);

  // Query native monitor count & local Ollama models in Electron desktop mode
  useEffect(() => {
    window.holoDesktop
      ?.getMonitorsInfo()
      .then((info) => setMonitorCount(info.count))
      .catch(() => {});
    window.holoDesktop
      ?.listOllamaModels?.()
      .then((info) => {
        setOllamaRunning(info.running);
        setOllamaModels(info.models);
        if (info.recommended) setSelectedAiModel(info.recommended);
      })
      .catch(() => {});
    return () => {
      recorderRef.current?.cancel();
      recorderRef.current = null;
    };
  }, []);

  // BroadcastChannel dual-monitor sync
  useEffect(() => {
    const channel = new HoloSyncChannel();
    syncChannelRef.current = channel;

    const unsub = channel.subscribe((msg) => {
      if (msg.type === 'DISPLAY_HELLO' || msg.type === 'PONG') {
        lastDisplayHeartbeatRef.current = Date.now();
        setDisplayConnected(true);
        if (msg.type === 'DISPLAY_HELLO') {
          channel.post({ type: 'PONG', timestamp: Date.now() });
          channel.post({ type: 'STATE_SYNC', state: stateRef.current });
          broadcastTransform();
        }
      } else if (msg.type === 'DISPLAY_SETTINGS_PATCH') {
        setState((prev) => ({
          ...prev,
          display: { ...prev.display, ...msg.patch },
        }));
      }
    });

    const pingInterval = window.setInterval(() => {
      channel.post({ type: 'PING', timestamp: Date.now() });
      if (Date.now() - lastDisplayHeartbeatRef.current > 4500) {
        setDisplayConnected(false);
      }
    }, 1800);

    return () => {
      window.clearInterval(pingInterval);
      unsub();
      channel.close();
      syncChannelRef.current = null;
    };
  }, [broadcastTransform]);

  useEffect(() => {
    syncChannelRef.current?.post({ type: 'STATE_SYNC', state });
  }, [state]);

  // Camera enumeration + live hot-plug detection via devicechange
  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const cams = list.filter((d) => d.kind === 'videoinput');
      setCameraDevices(cams);
      if (cams.length > 0) {
        setCameraError((prev) =>
          prev && prev.includes('No camera detected') ? null : prev
        );
      }
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    refreshDevices();
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    md.addEventListener('devicechange', refreshDevices);
    return () => md.removeEventListener('devicechange', refreshDevices);
  }, [refreshDevices]);

  // State patch helpers
  const patchState = useCallback((patch: Partial<WorkbenchState>) => {
    setState((prev) => ({ ...prev, ...patch }));
  }, []);

  const patchDisplay = useCallback((patch: Partial<DisplaySettings>) => {
    setState((prev) => ({ ...prev, display: { ...prev.display, ...patch } }));
  }, []);

  const patchTracking = useCallback((patch: Partial<TrackingSettings>) => {
    setState((prev) => ({ ...prev, tracking: { ...prev.tracking, ...patch } }));
  }, []);

  const updatePartOverride = useCallback(
    (partId: string, patch: Partial<PartOverride>) => {
      setState((prev) => ({
        ...prev,
        partOverrides: {
          ...prev.partOverrides,
          [partId]: {
            ...(prev.partOverrides[partId] ?? {}),
            ...patch,
          },
        },
      }));
    },
    []
  );

  const applyGlobalRenderMode = useCallback((mode: RenderMode) => {
    setState((prev) => {
      const cleaned: Record<string, PartOverride> = {};
      for (const [k, v] of Object.entries(prev.partOverrides)) {
        const { renderMode: _removed, ...rest } = v;
        if (Object.keys(rest).length > 0) cleaned[k] = rest;
      }
      return { ...prev, renderMode: mode, partOverrides: cleaned };
    });
  }, []);

  const handleSetExplode = useCallback(
    (value: number) => {
      const clamped = Math.max(0, Math.min(1, value));
      transformRef.current.explodeFactor = clamped;
      setExplodeUi(clamped);
      broadcastTransform();
    },
    [broadcastTransform]
  );

  const handleReassembleAll = useCallback(() => {
    transformRef.current.explodeFactor = 0;
    setExplodeUi(0);
    activePartDragRef.current = null;
    setState((prev) => {
      const cleaned: Record<string, PartOverride> = {};
      for (const [k, v] of Object.entries(prev.partOverrides)) {
        const { offset: _o, rotation: _r, ...rest } = v;
        if (Object.keys(rest).length > 0) cleaned[k] = rest;
      }
      return { ...prev, partOverrides: cleaned };
    });
    broadcastTransform();
  }, [broadcastTransform]);

  const handleResetView = useCallback(() => {
    const def = createDefaultTransform();
    transformRef.current = def;
    setExplodeUi(0);
    activePartDragRef.current = null;
    trackerRef.current?.resetFilters();
    setState((prev) => ({
      ...prev,
      opacity: 0.42,
      tintColor: '#7DD3FC',
      showEdges: true,
      interactionMode: 'whole',
      selectedPartId: null,
      isolatedPartId: null,
      partOverrides: {},
      display: {
        ...prev.display,
        mirrorX: false,
        mirrorY: false,
      },
    }));
    broadcastTransform();
  }, [broadcastTransform]);

  const handleSelectUploaded = useCallback(
    (meta: UploadedModelMeta) => {
      transformRef.current = createDefaultTransform();
      setExplodeUi(0);
      activePartDragRef.current = null;
      setState((prev) => ({
        ...prev,
        model: {
          id: meta.id,
          name: meta.name,
          fileName: meta.fileName,
        },
        selectedPartId: null,
        isolatedPartId: null,
        partOverrides: {},
      }));
      broadcastTransform();
    },
    [broadcastTransform]
  );

  const handleFilesAdded = useCallback(
    async (files: FileList | File[]) => {
      const file = Array.from(files).find((f) => {
        const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
        return SUPPORTED_EXTENSIONS.has(ext);
      });
      if (!file) {
        setModelError(
          'Unsupported file. Upload a .glb, .gltf, .obj, .stl, .fbx, or .3mf 3D model.'
        );
        return;
      }

      try {
        setModelError(null);
        const meta = await saveUploadedModel(file);
        const updated = await listUploadedModels();
        setUploadedModels(updated);
        syncChannelRef.current?.post({ type: 'MODEL_UPLOADED', meta });
        handleSelectUploaded(meta);
      } catch (err) {
        setModelError(err instanceof Error ? err.message : 'Failed to store uploaded model.');
      }
    },
    [handleSelectUploaded]
  );

  const initialFileCheckedRef = useRef(false);
  useEffect(() => {
    if (initialFileCheckedRef.current) return;
    initialFileCheckedRef.current = true;
    window.holoDesktop
      ?.getInitialModelFile?.()
      .then((res) => {
        if (!res) return;
        const file = new File([new Uint8Array(res.data)], res.fileName);
        handleFilesAdded([file]);
      })
      .catch(() => {});
  }, [handleFilesAdded]);

  const handleDeleteUploaded = useCallback(
    async (id: string) => {
      await deleteUploadedModel(id);
      const updated = await listUploadedModels();
      setUploadedModels(updated);
      if (stateRef.current.model?.id === id) {
        if (updated.length > 0) {
          handleSelectUploaded(updated[0]);
        } else {
          transformRef.current = createDefaultTransform();
          setExplodeUi(0);
          setState((prev) => ({
            ...prev,
            model: null,
            selectedPartId: null,
            isolatedPartId: null,
            partOverrides: {},
          }));
        }
      }
    },
    [handleSelectUploaded]
  );

  const handleSliceSingleMesh = useCallback((axis: 'x' | 'y' | 'z', count: number) => {
    setState((prev) => {
      if (!prev.model) return prev;
      return {
        ...prev,
        model: { ...prev.model, sliceAxis: axis, sliceCount: count },
        selectedPartId: null,
        isolatedPartId: null,
        partOverrides: {},
      };
    });
  }, []);

  const handleAutoColorParts = useCallback(() => {
    setState((prev) => {
      const nextOverrides: Record<string, PartOverride> = { ...prev.partOverrides };
      partsRef.current.forEach((p, idx) => {
        nextOverrides[p.id] = {
          ...(nextOverrides[p.id] ?? {}),
          color: AUTO_PART_PALETTE[idx % AUTO_PART_PALETTE.length],
          renderMode: 'colored',
        };
      });
      return { ...prev, renderMode: 'colored', partOverrides: nextOverrides };
    });
  }, []);

  const handleShowAllParts = useCallback(() => {
    setState((prev) => {
      const next: Record<string, PartOverride> = {};
      for (const [k, v] of Object.entries(prev.partOverrides)) {
        next[k] = { ...v, visible: true };
      }
      return { ...prev, isolatedPartId: null, partOverrides: next };
    });
  }, []);

  // Bulletproof Camera Connect / Disconnect
  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    landmarksRef.current = [];
    handCursorRef.current = { x: 0.5, y: 0.5, visible: false, dwellProgress: 0 };
    setGestureStatus(DEFAULT_GESTURE_STATUS);
    setCameraActive(false);
    setCameraStatusText(null);
    trackerRef.current?.resetFilters();
  }, []);

  const startCamera = useCallback(
    async (deviceIdOverride?: string) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'Camera API is unavailable here. Open the app via Launch Holo Workbench.bat on your PC.'
        );
        return;
      }

      setCameraError(null);
      setCameraStatusText('Starting camera...');

      try {
        const targetId =
          deviceIdOverride !== undefined ? deviceIdOverride : stateRef.current.tracking.deviceId;

        // Request lightweight 480x270 @ 24fps stream (cuts CPU/GPU decode by ~55% with zero loss in tracking accuracy)
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: targetId
              ? {
                  deviceId: { ideal: targetId },
                  width: { ideal: 480 },
                  height: { ideal: 270 },
                  frameRate: { ideal: 24, max: 30 },
                }
              : {
                  width: { ideal: 480 },
                  height: { ideal: 270 },
                  frameRate: { ideal: 24, max: 30 },
                },
            audio: false,
          });
        } catch (innerErr) {
          if (innerErr instanceof DOMException && innerErr.name === 'OverconstrainedError') {
            stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          } else {
            throw innerErr;
          }
        }

        // Stop any prior stream and bind immediately to permanently mounted <video>
        streamRef.current?.getTracks().forEach((t) => t.stop());
        streamRef.current = stream;

        if (videoRef.current) {
          const vid = videoRef.current;
          vid.srcObject = stream;
          await vid.play();
          // Wait cleanly for real non-zero video dimensions from USB/virtual camera
          if (vid.videoWidth === 0 || vid.videoHeight === 0) {
            await new Promise<void>((resolve) => {
              let done = false;
              const finish = () => {
                if (done) return;
                done = true;
                vid.removeEventListener('loadeddata', finish);
                vid.removeEventListener('loadedmetadata', finish);
                window.clearTimeout(timer);
                resolve();
              };
              const timer = window.setTimeout(finish, 1500);
              vid.addEventListener('loadeddata', finish, { once: true });
              vid.addEventListener('loadedmetadata', finish, { once: true });
            });
          }
        }

        await refreshDevices();

        setCameraStatusText('Loading hand tracker...');
        if (!trackerRef.current) {
          trackerRef.current = new PrecisionHandTracker();
        }
        await trackerRef.current.init();

        setCameraActive(true);
        setCameraStatusText(null);
      } catch (err) {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        if (videoRef.current) videoRef.current.srcObject = null;
        setCameraActive(false);
        setCameraStatusText(null);
        setCameraError(formatCameraError(err));
      }
    },
    [refreshDevices]
  );

  const toggleCamera = useCallback(() => {
    if (cameraActive) {
      stopCamera();
    } else {
      setDrawerOpen(true);
      startCamera();
    }
  }, [cameraActive, startCamera, stopCamera]);

  const handleTrackingSettingsChange = useCallback(
    (patch: Partial<TrackingSettings>) => {
      patchTracking(patch);
      if (patch.deviceId !== undefined && cameraActive) {
        startCamera(patch.deviceId);
      }
    },
    [cameraActive, patchTracking, startCamera]
  );

  useEffect(() => {
    return () => {
      stopCamera();
      trackerRef.current?.dispose();
      trackerRef.current = null;
    };
  }, [stopCamera]);

  // Hand Tracking rAF Loop
  useEffect(() => {
    if (!cameraActive) return;

    let rafId = 0;
    let lastUiSyncMs = 0;
    const axisY = new THREE.Vector3(0, 1, 0);
    const axisX = new THREE.Vector3(1, 0, 0);
    const axisZ = new THREE.Vector3(0, 0, 1);

    const tick = (nowMs: number) => {
      rafId = requestAnimationFrame(tick);
      const vid = videoRef.current;
      const tracker = trackerRef.current;
      if (!vid || !tracker) return;

      const st = stateRef.current;
      const out = tracker.processVideoFrame(
        vid,
        nowMs,
        st.tracking,
        st.interactionMode,
        Boolean(st.selectedPartId)
      );
      if (!out) return;

      landmarksRef.current = out.landmarks;
      handCursorRef.current = {
        ...handCursorRef.current,
        x: out.status.cursor.x,
        y: out.status.cursor.y,
        visible: out.status.cursor.visible,
      };

      let mutated = false;
      const d = out.delta;

      if (d.rotateYaw || d.rotatePitch || d.rotateRoll) {
        const q = new THREE.Quaternion(...transformRef.current.quaternion);
        if (d.rotateYaw) q.premultiply(new THREE.Quaternion().setFromAxisAngle(axisY, d.rotateYaw));
        if (d.rotatePitch) q.premultiply(new THREE.Quaternion().setFromAxisAngle(axisX, d.rotatePitch));
        if (d.rotateRoll) q.premultiply(new THREE.Quaternion().setFromAxisAngle(axisZ, d.rotateRoll));
        q.normalize();
        transformRef.current.quaternion = [q.x, q.y, q.z, q.w];
        mutated = true;
      }

      if (d.panX || d.panY) {
        transformRef.current.position = [
          Math.max(-2.8, Math.min(2.8, transformRef.current.position[0] + (d.panX ?? 0))),
          Math.max(-2.2, Math.min(2.2, transformRef.current.position[1] + (d.panY ?? 0))),
          transformRef.current.position[2],
        ];
        mutated = true;
      }

      if (d.scaleMultiplier) {
        transformRef.current.scale = Math.max(
          0.3,
          Math.min(3.6, transformRef.current.scale * d.scaleMultiplier)
        );
        mutated = true;
      }

      if (d.explodeDelta) {
        transformRef.current.explodeFactor = Math.max(
          0,
          Math.min(1, transformRef.current.explodeFactor + d.explodeDelta)
        );
        mutated = true;
      }

      if (d.partDragDelta && st.selectedPartId) {
        const partId = st.selectedPartId;
        if (!activePartDragRef.current || activePartDragRef.current.partId !== partId) {
          const baseOff = st.partOverrides[partId]?.offset ?? [0, 0, 0];
          activePartDragRef.current = { partId, offset: [baseOff[0], baseOff[1], baseOff[2]] };
        }
        const invQ = new THREE.Quaternion(...transformRef.current.quaternion).invert();
        const sc = Math.max(0.25, transformRef.current.scale);
        const worldVec = new THREE.Vector3(...d.partDragDelta)
          .applyQuaternion(invQ)
          .divideScalar(sc);
        const cur = activePartDragRef.current.offset;
        activePartDragRef.current = {
          partId,
          offset: [cur[0] + worldVec.x, cur[1] + worldVec.y, cur[2] + worldVec.z],
        };
        mutated = true;
      }

      if (d.partDragCommit && activePartDragRef.current) {
        const committed = activePartDragRef.current;
        activePartDragRef.current = null;
        updatePartOverride(committed.partId, { offset: committed.offset });
        mutated = true;
      }

      if (d.action) {
        if (d.action === 'toggle-render-mode') {
          applyGlobalRenderMode(st.renderMode === 'transparent' ? 'colored' : 'transparent');
        } else if (d.action === 'toggle-interaction-mode') {
          patchState({ interactionMode: st.interactionMode === 'whole' ? 'part' : 'whole' });
        } else if (d.action === 'toggle-isolate' && st.selectedPartId) {
          patchState({
            isolatedPartId: st.isolatedPartId === st.selectedPartId ? null : st.selectedPartId,
          });
        }
      }

      if (mutated || out.status.cursor.visible) {
        broadcastTransform();
      }

      if (nowMs - lastUiSyncMs > 55) {
        lastUiSyncMs = nowMs;
        setGestureStatus(out.status);
        setExplodeUi(transformRef.current.explodeFactor);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [
    applyGlobalRenderMode,
    broadcastTransform,
    cameraActive,
    patchState,
    updatePartOverride,
  ]);

  const activeModelScript = state.model ? modelScripts[state.model.id] : undefined;

  const handleGenerateFromPrompt = useCallback(
    async (rawPrompt: string) => {
      const prompt = rawPrompt.trim();
      if (!prompt) return;
      if (!window.holoDesktop?.generate3DModel) {
        setModelError('Voice-to-3D generation runs inside the standalone Holo desktop app.');
        return;
      }

      setModelError(null);
      setAiStatusText(`Building "${prompt.slice(0, 32)}${prompt.length > 32 ? '…' : ''}" with ${selectedAiModel}...`);
      try {
        const res = await window.holoDesktop.generate3DModel({
          prompt,
          model: selectedAiModel,
          editCurrentScript: editMode && activeModelScript ? activeModelScript : undefined,
        });
        if (!res.ok || !res.data || !res.fileName) {
          setModelError(res.error || 'Could not generate 3D model.');
          setAiStatusText(null);
          return;
        }
        const file = new File([new Uint8Array(res.data)], res.fileName);
        const meta = await saveUploadedModel(file);
        const updated = await listUploadedModels();
        setUploadedModels(updated);
        if (res.script) {
          setModelScripts((prev) => ({ ...prev, [meta.id]: res.script! }));
        }
        syncChannelRef.current?.post({ type: 'MODEL_UPLOADED', meta });
        handleSelectUploaded(meta);
        setPromptText('');
        setEditMode(true);
        setAiStatusText(null);
      } catch (err) {
        setModelError(err instanceof Error ? err.message : 'Generation failed.');
        setAiStatusText(null);
      }
    },
    [activeModelScript, editMode, handleSelectUploaded, selectedAiModel]
  );

  const handleToggleVoiceCreate = useCallback(async () => {
    if (aiStatusText && !isRecordingVoice) return;

    if (isRecordingVoice) {
      setIsRecordingVoice(false);
      setMicLevel(0);
      setAiStatusText('Transcribing...');
      try {
        const wavBytes = await recorderRef.current?.stop();
        recorderRef.current = null;
        if (!wavBytes || wavBytes.length < 1600) {
          setAiStatusText(null);
          return;
        }
        if (!window.holoDesktop?.transcribeWav) {
          setModelError('Voice transcription runs inside the standalone Holo desktop app.');
          setAiStatusText(null);
          return;
        }
        const tr = await window.holoDesktop.transcribeWav(wavBytes);
        if (!tr.ok || !tr.text) {
          setModelError(tr.error || 'Did not catch clear speech — try again.');
          setAiStatusText(null);
          return;
        }
        setPromptText(tr.text);
        await handleGenerateFromPrompt(tr.text);
      } catch (err) {
        setModelError(err instanceof Error ? err.message : 'Voice capture failed.');
        setAiStatusText(null);
      }
      return;
    }

    try {
      setModelError(null);
      const rec = new WavAudioRecorder();
      recorderRef.current = rec;
      await rec.start((lvl) => setMicLevel(lvl));
      setIsRecordingVoice(true);
      setAiStatusText('Listening — click mic again when done');
    } catch (err) {
      recorderRef.current = null;
      setIsRecordingVoice(false);
      setAiStatusText(null);
      setModelError(err instanceof Error ? err.message : 'Microphone access failed.');
    }
  }, [aiStatusText, handleGenerateFromPrompt, isRecordingVoice]);

  const handleExportActiveModel = useCallback(async () => {
    if (!state.model || !window.holoDesktop?.saveExportFile) return;
    const stored = await getUploadedModel(state.model.id);
    if (!stored) return;
    await window.holoDesktop.saveExportFile({
      defaultName: stored.meta.fileName.endsWith('.glb')
        ? stored.meta.fileName
        : `${stored.meta.name.replace(/\s+/g, '_')}.glb`,
      data: new Uint8Array(stored.buffer),
    });
  }, [state.model]);

  const handleLaunchDisplay = useCallback(async () => {
    await launchDisplayWindow();
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (!stateRef.current.model) return;

      if (e.key === 't' || e.key === 'T') {
        applyGlobalRenderMode(
          stateRef.current.renderMode === 'transparent' ? 'colored' : 'transparent'
        );
      } else if (e.key === 'e' || e.key === 'E') {
        handleSetExplode(transformRef.current.explodeFactor > 0.1 ? 0 : 0.7);
      } else if (e.key === 'r' || e.key === 'R') {
        handleResetView();
      } else if (e.key === 'Escape') {
        patchState({ selectedPartId: null, isolatedPartId: null });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [applyGlobalRenderMode, handleResetView, handleSetExplode, patchState]);

  const selectedPart = useMemo(
    () => parts.find((p) => p.id === state.selectedPartId) ?? null,
    [parts, state.selectedPartId]
  );

  const selectedPartEffectiveMode: RenderMode = selectedPart
    ? state.partOverrides[selectedPart.id]?.renderMode ?? state.renderMode
    : state.renderMode;

  return (
    <div
      className="app-shell"
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDragOver) setIsDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        if (e.dataTransfer?.files?.length) {
          handleFilesAdded(e.dataTransfer.files);
        }
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        aria-label="Upload 3D Model"
        accept=".glb,.gltf,.obj,.stl,.fbx,.3mf"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files?.length) {
            handleFilesAdded(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {isDragOver && (
        <div
          className="drop-scrim"
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragOver(false);
            if (e.dataTransfer?.files?.length) {
              handleFilesAdded(e.dataTransfer.files);
            }
          }}
        >
          <div className="drop-modal">
            <h2 className="serif-heading">Drop model to open</h2>
            <p>GLB, GLTF, OBJ, STL, FBX, or 3MF</p>
          </div>
        </div>
      )}

      {/* MINIMAL TOP BAR */}
      <header className="topbar">
        <div className="topbar-group">
          <span className="brand-wordmark">Holo</span>
          {state.model && <span className="active-filename">{state.model.name}</span>}
          <button
            type="button"
            className="pill-btn subtle"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={13} />
            <span>Upload</span>
          </button>

          {state.model && window.holoDesktop?.saveExportFile && (
            <button
              type="button"
              className="ghost-icon-btn"
              onClick={handleExportActiveModel}
              title="Export current model (.glb)"
            >
              <Download size={14} />
            </button>
          )}
        </div>

        {state.model && (
          <div className="segmented-pill" role="group" aria-label="Render Mode">
            <button
              type="button"
              className={state.renderMode === 'transparent' ? 'active' : ''}
              onClick={() => applyGlobalRenderMode('transparent')}
            >
              Transparent
            </button>
            <button
              type="button"
              className={state.renderMode === 'colored' ? 'active' : ''}
              onClick={() => applyGlobalRenderMode('colored')}
            >
              Colored
            </button>
          </div>
        )}

        <div className="topbar-group">
          <button
            type="button"
            className={`pill-btn ${cameraActive ? 'live' : 'subtle'}`}
            onClick={toggleCamera}
            disabled={Boolean(cameraStatusText)}
          >
            {cameraActive ? <Camera size={13} /> : <CameraOff size={13} />}
            <span>{cameraActive ? 'Camera On' : 'Camera'}</span>
          </button>

          <button
            type="button"
            className={`pill-btn ${displayConnected ? 'live' : 'primary'}`}
            onClick={handleLaunchDisplay}
            title={
              monitorCount > 1
                ? 'Open fullscreen display on 2nd monitor'
                : 'Open clean display window for 2nd monitor'
            }
          >
            <Monitor size={13} />
            <span>{displayConnected ? 'Display Live' : '2nd Monitor'}</span>
          </button>

          <button
            type="button"
            className="ghost-icon-btn"
            onClick={() => setDrawerOpen((v) => !v)}
            title={drawerOpen ? 'Hide inspector' : 'Show inspector'}
          >
            {drawerOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
          </button>
        </div>
      </header>

      {/* 2-ZONE WORKSPACE */}
      <div className="workspace-main">
        {/* EXPANSIVE PURE-BLACK STAGE */}
        <main className="stage-area">
          <HoloViewport
            state={state}
            transformRef={transformRef}
            handCursorRef={handCursorRef}
            activePartDragRef={activePartDragRef}
            cameraPresetTrigger={cameraPresetTrigger}
            onPartsLoaded={(loadedParts, single) => {
              setParts(loadedParts);
              setIsSingleShell(single);
            }}
            onModelError={setModelError}
            onSelectPart={(id) => patchState({ selectedPartId: id })}
            onCommitPartOffset={(partId, offset) => updatePartOverride(partId, { offset })}
            onTransformChanged={broadcastTransform}
          />

          {modelError && <div className="stage-error">{modelError}</div>}

          {/* MINIMAL VOICE-TO-3D CREATE BAR (top-center of stage when model loaded) */}
          {state.model && window.holoDesktop?.generate3DModel && (
            <form
              className={`create-bar ${isRecordingVoice ? 'recording' : ''}`}
              onSubmit={(e) => {
                e.preventDefault();
                handleGenerateFromPrompt(promptText);
              }}
            >
              <button
                type="button"
                className={`mic-circle ${isRecordingVoice ? 'active' : ''}`}
                onClick={handleToggleVoiceCreate}
                title={isRecordingVoice ? 'Stop & build model' : 'Speak a 3D model to create or edit'}
                style={
                  isRecordingVoice
                    ? { boxShadow: `0 0 0 ${Math.round(micLevel * 10)}px rgba(52, 211, 153, 0.25)` }
                    : undefined
                }
              >
                {isRecordingVoice ? <MicOff size={13} /> : <Mic size={13} />}
              </button>

              <input
                type="text"
                className="create-input"
                placeholder={
                  isRecordingVoice
                    ? 'Listening...'
                    : editMode && activeModelScript
                      ? 'Describe a tweak (e.g. "add cooling fins")...'
                      : 'Speak or describe a 3D model to build...'
                }
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                disabled={Boolean(aiStatusText) && !isRecordingVoice}
              />

              {activeModelScript && (
                <button
                  type="button"
                  className={`soft-chip ${editMode ? 'active' : ''}`}
                  onClick={() => setEditMode((v) => !v)}
                  title="Edit current model vs build a brand new one"
                >
                  {editMode ? 'Edit' : 'New'}
                </button>
              )}

              {ollamaModels.length > 0 && (
                <select
                  className="model-chip-select"
                  value={selectedAiModel}
                  onChange={(e) => setSelectedAiModel(e.target.value)}
                  title="Local Ollama model"
                >
                  {ollamaModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              )}

              <button
                type="submit"
                className="pill-btn primary sm"
                disabled={!promptText.trim() || (Boolean(aiStatusText) && !isRecordingVoice)}
              >
                <Sparkles size={12} />
                <span>{editMode && activeModelScript ? 'Update' : 'Build'}</span>
              </button>
            </form>
          )}

          {aiStatusText && <div className="ai-status-pill">{aiStatusText}</div>}

          {/* SERENE EDITORIAL UPLOAD & VOICE-CREATE EMPTY STATE */}
          {!state.model && (
            <div className="empty-stage">
              <h1 className="serif-hero">Create or drop a 3D model</h1>
              <p className="empty-sub">
                Speak to build a multi-part model locally, or upload GLB, GLTF, OBJ, STL, FBX, or
                3MF.
              </p>

              {window.holoDesktop?.generate3DModel && (
                <form
                  className={`create-bar hero ${isRecordingVoice ? 'recording' : ''}`}
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleGenerateFromPrompt(promptText);
                  }}
                >
                  <button
                    type="button"
                    className={`mic-circle ${isRecordingVoice ? 'active' : ''}`}
                    onClick={handleToggleVoiceCreate}
                    title={isRecordingVoice ? 'Stop & build model' : 'Speak a 3D model to create'}
                    style={
                      isRecordingVoice
                        ? { boxShadow: `0 0 0 ${Math.round(micLevel * 12)}px rgba(52, 211, 153, 0.28)` }
                        : undefined
                    }
                  >
                    {isRecordingVoice ? <MicOff size={14} /> : <Mic size={14} />}
                  </button>

                  <input
                    type="text"
                    className="create-input"
                    placeholder={
                      isRecordingVoice
                        ? 'Listening...'
                        : 'e.g. "planetary gearbox with copper housing"'
                    }
                    value={promptText}
                    onChange={(e) => setPromptText(e.target.value)}
                    disabled={Boolean(aiStatusText) && !isRecordingVoice}
                  />

                  <button
                    type="submit"
                    className="pill-btn primary"
                    disabled={!promptText.trim() || (Boolean(aiStatusText) && !isRecordingVoice)}
                  >
                    <Sparkles size={13} />
                    <span>Build</span>
                  </button>
                </form>
              )}

              <div className="empty-actions-row">
                <button
                  type="button"
                  className="pill-btn subtle"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={14} />
                  <span>Upload Model</span>
                </button>
                {window.holoDesktop?.generate3DModel && (
                  <span className="subtle-meta">
                    {ollamaRunning
                      ? `Local AI: ${selectedAiModel}`
                      : 'Start Ollama to enable local AI generation'}
                  </span>
                )}
              </div>

              {uploadedModels.length > 0 && (
                <div className="recent-uploads">
                  <span className="recent-label">Recent models</span>
                  <div className="recent-pills">
                    {uploadedModels.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        className="recent-pill"
                        onClick={() => handleSelectUploaded(m)}
                      >
                        {m.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* CONTEXTUAL SELECTED PART PILL */}
          {state.model && selectedPart && (
            <div className="selected-part-pill">
              <span className="selected-part-name">{selectedPart.name}</span>
              <button
                type="button"
                className="soft-chip"
                onClick={() =>
                  updatePartOverride(selectedPart.id, {
                    renderMode:
                      selectedPartEffectiveMode === 'transparent' ? 'colored' : 'transparent',
                  })
                }
              >
                {selectedPartEffectiveMode === 'transparent'
                  ? 'Make Colored'
                  : 'Make Transparent'}
              </button>
              <button
                type="button"
                className={`soft-chip ${state.isolatedPartId === selectedPart.id ? 'active' : ''}`}
                onClick={() =>
                  patchState({
                    isolatedPartId:
                      state.isolatedPartId === selectedPart.id ? null : selectedPart.id,
                  })
                }
              >
                {state.isolatedPartId === selectedPart.id ? 'Un-Solo' : 'Solo'}
              </button>
              <button
                type="button"
                className="soft-chip"
                onClick={() => patchState({ selectedPartId: null, isolatedPartId: null })}
              >
                Done
              </button>
            </div>
          )}

          {/* MINIMAL BOTTOM FLOATING BAR (ONLY EXPLODE / WHOLE-PART / REASSEMBLE / RESET) */}
          {state.model && (
            <div className="stage-bar">
              <div className="explode-wrap">
                <span className="bar-label">Explode</span>
                <input
                  type="range"
                  aria-label="Explode Assembly"
                  min={0}
                  max={1}
                  step={0.01}
                  value={explodeUi}
                  onChange={(e) => handleSetExplode(parseFloat(e.target.value))}
                />
                <span className="bar-pct">{Math.round(explodeUi * 100)}%</span>
              </div>

              <span className="bar-sep" />

              <div className="segmented-pill compact" role="group" aria-label="Interaction Mode">
                <button
                  type="button"
                  className={state.interactionMode === 'whole' ? 'active' : ''}
                  onClick={() => patchState({ interactionMode: 'whole' })}
                >
                  Whole
                </button>
                <button
                  type="button"
                  className={state.interactionMode === 'part' ? 'active' : ''}
                  onClick={() => patchState({ interactionMode: 'part' })}
                >
                  Part
                </button>
              </div>

              <span className="bar-sep" />

              <button type="button" className="bar-btn" onClick={handleReassembleAll}>
                Reassemble
              </button>
              <button
                type="button"
                className="bar-btn"
                onClick={handleResetView}
                title="Reset everything back to original (R)"
              >
                <RotateCcw size={12} />
                <span>Reset</span>
              </button>
            </div>
          )}
        </main>

        {/* SINGLE CLEAN RIGHT INSPECTOR (kept mounted with CSS collapse so camera video never unmounts) */}
        <aside className={`inspector-drawer ${drawerOpen ? 'open' : 'closed'}`}>
          <div className="inspector-inner">
            <WebcamHud
              videoRef={videoRef}
              landmarksRef={landmarksRef}
              cameraActive={cameraActive}
              cameraStatusText={cameraStatusText}
              cameraError={cameraError}
              devices={cameraDevices}
              gestureStatus={gestureStatus}
              settings={state.tracking}
              onToggleCamera={toggleCamera}
              onRefreshDevices={refreshDevices}
              onChangeSettings={handleTrackingSettingsChange}
            />

            {/* MODEL APPEARANCE & UPLOADS (only when model is loaded) */}
            {state.model && (
              <section className="inspector-section">
                <div className="section-head">
                  <h3 className="section-title">Appearance</h3>
                  <div className="head-actions">
                    <button
                      type="button"
                      className={`ghost-icon-btn sm ${state.display.mirrorX ? 'active' : ''}`}
                      onClick={() => patchDisplay({ mirrorX: !state.display.mirrorX })}
                      title="Mirror 2nd monitor horizontally"
                    >
                      <FlipHorizontal2 size={13} />
                    </button>
                    <button
                      type="button"
                      className={`ghost-icon-btn sm ${state.display.mirrorY ? 'active' : ''}`}
                      onClick={() => patchDisplay({ mirrorY: !state.display.mirrorY })}
                      title="Flip 2nd monitor vertically"
                    >
                      <FlipVertical2 size={13} />
                    </button>
                  </div>
                </div>

                {state.renderMode === 'transparent' && (
                  <>
                    <label className="slider-field">
                      <div className="slider-head">
                        <span>Opacity</span>
                        <span>{Math.round(state.opacity * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0.12}
                        max={0.92}
                        step={0.02}
                        value={state.opacity}
                        onChange={(e) => patchState({ opacity: parseFloat(e.target.value) })}
                      />
                    </label>

                    <div className="tint-row">
                      {COLOR_SWATCHES.map((s) => (
                        <button
                          key={s.hex}
                          type="button"
                          title={s.name}
                          className={`tint-dot ${
                            state.tintColor.toLowerCase() === s.hex.toLowerCase() ? 'selected' : ''
                          }`}
                          style={{ background: s.hex }}
                          onClick={() => patchState({ tintColor: s.hex })}
                        />
                      ))}
                      <label className="tint-custom" title="Custom tint">
                        <input
                          type="color"
                          value={state.tintColor}
                          onChange={(e) => patchState({ tintColor: e.target.value })}
                        />
                        <span>+</span>
                      </label>
                    </div>
                  </>
                )}

                <div className="appearance-row">
                  <button
                    type="button"
                    className={`soft-chip ${state.showEdges ? 'active' : ''}`}
                    onClick={() => patchState({ showEdges: !state.showEdges })}
                  >
                    Crisp Edges
                  </button>
                  <button
                    type="button"
                    className="soft-chip"
                    onClick={() =>
                      setCameraPresetTrigger((p) => ({ preset: 'iso', seq: (p?.seq ?? 0) + 1 }))
                    }
                  >
                    Iso View
                  </button>
                </div>

                {uploadedModels.length > 1 && (
                  <div className="uploads-switcher">
                    <span className="subtle-meta">Uploaded files</span>
                    <div className="uploads-list">
                      {uploadedModels.map((m) => (
                        <div
                          key={m.id}
                          className={`upload-row ${state.model?.id === m.id ? 'active' : ''}`}
                          onClick={() => handleSelectUploaded(m)}
                        >
                          <span className="upload-row-name">{m.name}</span>
                          <button
                            type="button"
                            className="ghost-icon-btn sm"
                            title="Remove file"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteUploaded(m.id);
                            }}
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* SEPARATE PARTS LIST */}
            {state.model && (
              <PartsInspector
                parts={parts}
                globalRenderMode={state.renderMode}
                selectedPartId={state.selectedPartId}
                isolatedPartId={state.isolatedPartId}
                partOverrides={state.partOverrides}
                isSingleUploadedShell={isSingleShell}
                onSelectPart={(id) => patchState({ selectedPartId: id })}
                onIsolatePart={(id) => patchState({ isolatedPartId: id })}
                onUpdatePartOverride={updatePartOverride}
                onResetPartTransform={(partId) =>
                  updatePartOverride(partId, { offset: [0, 0, 0], rotation: undefined })
                }
                onShowAllParts={handleShowAllParts}
                onBulkMode={applyGlobalRenderMode}
                onAutoColorParts={handleAutoColorParts}
                onSliceSingleMesh={handleSliceSingleMesh}
              />
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};
