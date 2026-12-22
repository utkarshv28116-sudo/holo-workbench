export type RenderMode = 'transparent' | 'colored';
export type InteractionMode = 'whole' | 'part';
export type CameraPreset = 'iso' | 'front' | 'top' | 'side';

export interface UploadedModelSource {
  id: string;
  name: string;
  fileName: string;
  sliceAxis?: 'x' | 'y' | 'z';
  sliceCount?: number;
}

export interface UploadedModelMeta {
  id: string;
  name: string;
  fileName: string;
  size: number;
  createdAt: number;
}

export interface PartInfo {
  id: string;
  name: string;
  defaultColor: string;
  triangleCount: number;
}

export interface PartOverride {
  visible?: boolean;
  renderMode?: RenderMode;
  color?: string;
  opacity?: number;
  offset?: [number, number, number];
  rotation?: [number, number, number];
}

export interface TransformState {
  quaternion: [number, number, number, number];
  position: [number, number, number];
  scale: number;
  explodeFactor: number;
}

export interface TrackingSettings {
  deviceId: string;
  sensitivity: number;
  smoothing: number;
  mirrorCamera: boolean;
  locked: boolean;
  showSkeleton: boolean;
  enablePalmExplode: boolean;
}

export interface DisplaySettings {
  mirrorX: boolean;
  mirrorY: boolean;
  showHandCursor: boolean;
}

export interface WorkbenchState {
  model: UploadedModelSource | null;
  renderMode: RenderMode;
  opacity: number;
  tintColor: string;
  showEdges: boolean;
  interactionMode: InteractionMode;
  selectedPartId: string | null;
  isolatedPartId: string | null;
  partOverrides: Record<string, PartOverride>;
  display: DisplaySettings;
  tracking: TrackingSettings;
}

export type GestureName =
  | 'none'
  | 'open'
  | 'rotate'
  | 'pan'
  | 'grab-move'
  | 'zoom-roll'
  | 'depth-zoom'
  | 'explode'
  | 'point'
  | 'part-grab'
  | 'peace'
  | 'three-finger'
  | 'horns'
  | 'locked';

export interface HandCursorState {
  x: number;
  y: number;
  visible: boolean;
  dwellProgress: number;
  hoveredPartName?: string | null;
}

export interface GestureStatus {
  handsDetected: number;
  gesture: GestureName;
  pinchStrengthL: number;
  pinchStrengthR: number;
  cursor: HandCursorState;
  fps: number;
  delegate?: 'GPU' | 'CPU';
}

export interface TransformTickPayload {
  quaternion: [number, number, number, number];
  position: [number, number, number];
  scale: number;
  explodeFactor: number;
  cursor?: HandCursorState;
  activePartDrag?: {
    partId: string;
    offset: [number, number, number];
  } | null;
}

export type SyncMessage =
  | { type: 'STATE_SYNC'; state: WorkbenchState }
  | { type: 'TRANSFORM_TICK'; payload: TransformTickPayload }
  | { type: 'CAMERA_PRESET'; preset: CameraPreset }
  | { type: 'MODEL_UPLOADED'; meta: UploadedModelMeta }
  | { type: 'DISPLAY_HELLO'; timestamp: number }
  | { type: 'PING'; timestamp: number }
  | { type: 'PONG'; timestamp: number }
  | { type: 'DISPLAY_SETTINGS_PATCH'; patch: Partial<DisplaySettings> };

export interface OllamaModelsInfo {
  running: boolean;
  models: string[];
  recommended: string;
}

export interface Generate3DResult {
  ok: boolean;
  fileName?: string;
  data?: Uint8Array;
  script?: string;
  partCount?: number;
  modelUsed?: string;
  retried?: boolean;
  error?: string;
}

export interface TranscribeResult {
  ok: boolean;
  text?: string;
  error?: string;
}

export interface HoloDesktopBridge {
  isDesktop: boolean;
  openDisplayMonitor: () => Promise<{ opened: boolean; placedOnSecondary: boolean }>;
  closeDisplayMonitor: () => Promise<{ closed: boolean }>;
  getMonitorsInfo: () => Promise<{ count: number; hasSecondary: boolean }>;
  getInitialModelFile?: () => Promise<{ fileName: string; data: Uint8Array } | null>;
  listOllamaModels?: () => Promise<OllamaModelsInfo>;
  transcribeWav?: (wavBytes: Uint8Array) => Promise<TranscribeResult>;
  generate3DModel?: (payload: {
    prompt: string;
    model?: string;
    editCurrentScript?: string;
  }) => Promise<Generate3DResult>;
  saveExportFile?: (payload: {
    defaultName: string;
    data: Uint8Array;
  }) => Promise<{ saved: boolean; path?: string; error?: string }>;
}

declare global {
  interface Window {
    holoDesktop?: HoloDesktopBridge;
  }
}

export const COLOR_SWATCHES = [
  { name: 'Ice Cyan', hex: '#7DD3FC' },
  { name: 'Warm Ivory', hex: '#F4F3EE' },
  { name: 'Amber Gold', hex: '#F59E0B' },
  { name: 'Sage Emerald', hex: '#34D399' },
  { name: 'Soft Coral', hex: '#FB7185' },
  { name: 'Lavender', hex: '#C084FC' },
];

export const AUTO_PART_PALETTE = [
  '#7DD3FC',
  '#F59E0B',
  '#34D399',
  '#FB7185',
  '#C084FC',
  '#60A5FA',
  '#FBBF24',
  '#2DD4BF',
  '#F97316',
  '#A78BFA',
  '#4ADE80',
  '#E879F9',
];

export function createDefaultTransform(): TransformState {
  return {
    quaternion: [0, 0, 0, 1],
    position: [0, 0, 0],
    scale: 1,
    explodeFactor: 0,
  };
}

export function createDefaultWorkbenchState(): WorkbenchState {
  return {
    model: null,
    renderMode: 'transparent',
    opacity: 0.42,
    tintColor: '#7DD3FC',
    showEdges: true,
    interactionMode: 'whole',
    selectedPartId: null,
    isolatedPartId: null,
    partOverrides: {},
    display: {
      mirrorX: false,
      mirrorY: false,
      showHandCursor: true,
    },
    tracking: {
      deviceId: '',
      sensitivity: 1.0,
      smoothing: 0.5,
      mirrorCamera: true,
      locked: false,
      showSkeleton: true,
      enablePalmExplode: true,
    },
  };
}
