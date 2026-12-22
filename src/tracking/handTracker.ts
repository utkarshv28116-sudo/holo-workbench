import {
  FilesetResolver,
  GestureRecognizer,
  type Category,
  type Landmark,
  type NormalizedLandmark,
} from '@mediapipe/tasks-vision';
import type {
  GestureName,
  GestureStatus,
  InteractionMode,
  TrackingSettings,
} from '../types/workbench';
import { OneEuroFilter, OneEuroFilter2D } from '../utils/oneEuroFilter';

export type DiscreteGestureAction =
  | 'toggle-render-mode'
  | 'toggle-interaction-mode'
  | 'toggle-isolate';

export interface TrackingDelta {
  rotateYaw?: number;
  rotatePitch?: number;
  rotateRoll?: number;
  panX?: number;
  panY?: number;
  scaleMultiplier?: number;
  explodeDelta?: number;
  partDragDelta?: [number, number, number];
  partDragCommit?: boolean;
  action?: DiscreteGestureAction;
}

export interface HandFrameOutput {
  landmarks: NormalizedLandmark[][];
  status: GestureStatus;
  delta: TrackingDelta;
}

interface TrackedHandSlot {
  palmFilter: OneEuroFilter2D;
  pinchFilter: OneEuroFilter2D;
  indexFilter: OneEuroFilter2D;
  pinchRatioFilter: OneEuroFilter;
  depthSizeFilter: OneEuroFilter;
  lastPalmX: number;
  lastPalmY: number;
  lastSeenMs: number;
  isPinching: boolean;
  pinchDebounce: number;
  isMidPinching: boolean;
}

function createHandSlot(defaultX: number): TrackedHandSlot {
  return {
    palmFilter: new OneEuroFilter2D(1.8, 0.08, 1.0),
    pinchFilter: new OneEuroFilter2D(2.0, 0.1, 1.0),
    indexFilter: new OneEuroFilter2D(1.9, 0.09, 1.0),
    pinchRatioFilter: new OneEuroFilter(3.2, 0.08, 1.0),
    depthSizeFilter: new OneEuroFilter(1.8, 0.07, 1.0),
    lastPalmX: defaultX,
    lastPalmY: 0.5,
    lastSeenMs: -10_000,
    isPinching: false,
    pinchDebounce: 0,
    isMidPinching: false,
  };
}

function dist2D(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dist3D(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number }
): number {
  return Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0));
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * 3D joint straightness cosine: dot(normalize(PIP - MCP), normalize(TIP - PIP)).
 * Invariant to camera perspective tilt when evaluated on worldLandmarks.
 */
function fingerStraightnessCos(
  pts: { x: number; y: number; z: number }[],
  mcpIdx: number,
  pipIdx: number,
  tipIdx: number
): number {
  const mcp = pts[mcpIdx];
  const pip = pts[pipIdx];
  const tip = pts[tipIdx];
  const v1x = pip.x - mcp.x;
  const v1y = pip.y - mcp.y;
  const v1z = (pip.z ?? 0) - (mcp.z ?? 0);
  const v2x = tip.x - pip.x;
  const v2y = tip.y - pip.y;
  const v2z = (tip.z ?? 0) - (pip.z ?? 0);
  const l1 = Math.hypot(v1x, v1y, v1z);
  const l2 = Math.hypot(v2x, v2y, v2z);
  if (l1 < 1e-5 || l2 < 1e-5) return 0;
  return (v1x * v2x + v1y * v2y + v1z * v2z) / (l1 * l2);
}

function isFingerExtended3D(
  pts: { x: number; y: number; z: number }[],
  mcpIdx: number,
  pipIdx: number,
  tipIdx: number
): boolean {
  const wrist = pts[0];
  const dTip = dist3D(wrist, pts[tipIdx]);
  const dPip = dist3D(wrist, pts[pipIdx]);
  const cos = fingerStraightnessCos(pts, mcpIdx, pipIdx, tipIdx);
  return dTip > dPip * 1.12 && cos > 0.32;
}

function isFingerCurled3D(
  pts: { x: number; y: number; z: number }[],
  mcpIdx: number,
  pipIdx: number,
  tipIdx: number
): boolean {
  const wrist = pts[0];
  const dTip = dist3D(wrist, pts[tipIdx]);
  const dPip = dist3D(wrist, pts[pipIdx]);
  const cos = fingerStraightnessCos(pts, mcpIdx, pipIdx, tipIdx);
  return dTip < dPip * 1.08 || cos < 0.16;
}

function computeSmoothingParams(smoothing: number): { minCutoff: number; beta: number } {
  const s = clamp(smoothing, 0, 1);
  return {
    minCutoff: 3.4 - s * 2.1,
    beta: 0.16 - s * 0.09,
  };
}

/**
 * Rigid 4-chord apparent palm size in normalized 2D image coordinates.
 * Grows monotonically as the hand pushes toward the camera and shrinks when pulled back.
 */
function computeApparentPalmSize(lm: NormalizedLandmark[]): number {
  const c1 = dist2D(lm[0], lm[9]);
  const c2 = dist2D(lm[0], lm[5]);
  const c3 = dist2D(lm[0], lm[17]);
  const c4 = dist2D(lm[5], lm[17]);
  return Math.max(0.025, (c1 + c2 + c3 + c4) * 0.25);
}

export class PrecisionHandTracker {
  private recognizer: GestureRecognizer | null = null;
  private visionFileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>> | null = null;
  private delegate: 'GPU' | 'CPU' = 'GPU';
  private fallbackAttempted = false;
  private reinitializing = false;

  private slots: [TrackedHandSlot, TrackedHandSlot] = [
    createHandSlot(0.3),
    createHandSlot(0.7),
  ];

  private spanFilter = new OneEuroFilter(2.5, 0.1, 1.0);
  private rollFilter = new OneEuroFilter(2.5, 0.1, 1.0);
  private explodeSpanFilter = new OneEuroFilter(2.6, 0.1, 1.0);

  private activeGesture: GestureName = 'none';
  private stickyGesture: GestureName = 'none';
  private lastStickySeenMs = 0;

  private prevSingleX: number | null = null;
  private prevSingleY: number | null = null;
  private prevGrabX: number | null = null;
  private prevGrabY: number | null = null;
  private prevTwoSpan: number | null = null;
  private prevTwoAngle: number | null = null;

  // Anchor-based explode state (eliminates per-frame stutter)
  private explodeAnchorSpan: number | null = null;
  private explodeEngaged = false;
  private prevExplodeSpan: number | null = null;
  private openPalmHoldStartMs: number | null = null;

  // Anchor-based depth zoom state (eliminates sluggish slow push/pull)
  private openAnchorPalmSize: number | null = null;
  private depthZoomEngaged = false;
  private prevOpenPalmSize: number | null = null;
  private singleOpenHoldStartMs: number | null = null;

  private fistEntryCount = 0;
  private wasDraggingPart = false;

  // Discrete hold-to-tweak gesture timer & cooldown
  private holdActionName: DiscreteGestureAction | null = null;
  private holdActionStartMs: number | null = null;
  private holdActionFired = false;
  private lastActionTriggerMs = 0;

  private inertiaYaw = 0;
  private inertiaPitch = 0;

  private lastInferMs = 0;
  private lastTimestampMs = 0;
  private frameTimes: number[] = [];
  private currentFps = 0;

  async init(forceDelegate?: 'GPU' | 'CPU'): Promise<'GPU' | 'CPU'> {
    if (this.recognizer && !forceDelegate) return this.delegate;

    if (!this.visionFileset) {
      this.visionFileset = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
    }

    const baseOptions = {
      modelAssetPath: '/mediapipe/gesture_recognizer.task',
    };

    const createWith = async (delegate: 'GPU' | 'CPU') => {
      return GestureRecognizer.createFromOptions(this.visionFileset!, {
        baseOptions: { ...baseOptions, delegate },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.55,
        cannedGesturesClassifierOptions: {
          scoreThreshold: 0.4,
        },
      });
    };

    if (this.recognizer) {
      this.recognizer.close();
      this.recognizer = null;
    }

    if (forceDelegate === 'CPU') {
      this.recognizer = await createWith('CPU');
      this.delegate = 'CPU';
      return this.delegate;
    }

    try {
      this.recognizer = await createWith('GPU');
      this.delegate = 'GPU';
    } catch {
      this.recognizer = await createWith('CPU');
      this.delegate = 'CPU';
    }

    return this.delegate;
  }

  getDelegate(): 'GPU' | 'CPU' {
    return this.delegate;
  }

  dispose(): void {
    if (this.recognizer) {
      this.recognizer.close();
      this.recognizer = null;
    }
    this.resetFilters();
  }

  private resetSlot(slot: TrackedHandSlot): void {
    slot.palmFilter.reset();
    slot.pinchFilter.reset();
    slot.indexFilter.reset();
    slot.pinchRatioFilter.reset();
    slot.depthSizeFilter.reset();
    slot.isPinching = false;
    slot.pinchDebounce = 0;
    slot.isMidPinching = false;
  }

  resetFilters(): void {
    this.slots.forEach((s) => {
      this.resetSlot(s);
      s.lastSeenMs = -10_000;
    });
    this.spanFilter.reset();
    this.rollFilter.reset();
    this.explodeSpanFilter.reset();
    this.activeGesture = 'none';
    this.stickyGesture = 'none';
    this.lastStickySeenMs = 0;
    this.prevSingleX = null;
    this.prevSingleY = null;
    this.prevGrabX = null;
    this.prevGrabY = null;
    this.prevTwoSpan = null;
    this.prevTwoAngle = null;
    this.explodeAnchorSpan = null;
    this.explodeEngaged = false;
    this.prevExplodeSpan = null;
    this.openPalmHoldStartMs = null;
    this.openAnchorPalmSize = null;
    this.depthZoomEngaged = false;
    this.prevOpenPalmSize = null;
    this.singleOpenHoldStartMs = null;
    this.fistEntryCount = 0;
    this.holdActionName = null;
    this.holdActionStartMs = null;
    this.holdActionFired = false;
    this.lastActionTriggerMs = 0;
    this.inertiaYaw = 0;
    this.inertiaPitch = 0;
    this.wasDraggingPart = false;
    this.lastInferMs = 0;
    this.frameTimes = [];
    this.currentFps = 0;
  }

  private clearGestureAnchors(): void {
    this.prevSingleX = null;
    this.prevSingleY = null;
    this.prevGrabX = null;
    this.prevGrabY = null;
    this.prevTwoSpan = null;
    this.prevTwoAngle = null;
    this.explodeAnchorSpan = null;
    this.explodeEngaged = false;
    this.prevExplodeSpan = null;
    this.openAnchorPalmSize = null;
    this.depthZoomEngaged = false;
    this.prevOpenPalmSize = null;
    this.singleOpenHoldStartMs = null;
    this.openPalmHoldStartMs = null;
    this.fistEntryCount = 0;
    this.spanFilter.reset();
    this.rollFilter.reset();
    this.explodeSpanFilter.reset();
  }

  private clearHoldAction(): void {
    this.holdActionName = null;
    this.holdActionStartMs = null;
    this.holdActionFired = false;
  }

  private updateHoldAction(
    action: DiscreteGestureAction,
    holdRequiredMs: number,
    nowMs: number,
    delta: TrackingDelta
  ): void {
    if (this.holdActionName !== action) {
      this.holdActionName = action;
      this.holdActionStartMs = nowMs;
      this.holdActionFired = false;
      return;
    }

    if (
      !this.holdActionFired &&
      this.holdActionStartMs !== null &&
      nowMs - this.holdActionStartMs >= holdRequiredMs &&
      nowMs - this.lastActionTriggerMs >= 1100
    ) {
      this.holdActionFired = true;
      this.lastActionTriggerMs = nowMs;
      delta.action = action;
    }
  }

  private triggerRuntimeCpuFallback(err: unknown): void {
    if (this.fallbackAttempted || this.reinitializing || this.delegate === 'CPU') return;
    console.warn('[Holo HandTracker] GPU inference error, switching to CPU delegate:', err);
    this.fallbackAttempted = true;
    this.reinitializing = true;
    this.init('CPU')
      .catch((fallbackErr) => {
        console.warn('[Holo HandTracker] CPU fallback failed:', fallbackErr);
      })
      .finally(() => {
        this.reinitializing = false;
      });
  }

  processVideoFrame(
    video: HTMLVideoElement,
    nowMs: number,
    settings: TrackingSettings,
    interactionMode: InteractionMode,
    hasSelectedPart: boolean
  ): HandFrameOutput | null {
    if (
      !this.recognizer ||
      this.reinitializing ||
      video.readyState < 2 ||
      video.videoWidth === 0 ||
      video.videoHeight === 0
    ) {
      return null;
    }

    // Crisp ~30 Hz cadence (32ms min interval) for snappy response with low resource use
    if (nowMs - this.lastInferMs < 32) {
      return null;
    }
    this.lastInferMs = nowMs;

    const tsMs = Math.max(Math.round(nowMs), this.lastTimestampMs + 1);
    this.lastTimestampMs = tsMs;

    let landmarks: NormalizedLandmark[][];
    let worldLandmarks: Landmark[][];
    let gestures: Category[][];

    try {
      const result = this.recognizer.recognizeForVideo(video, tsMs);
      landmarks = result.landmarks ?? [];
      worldLandmarks = result.worldLandmarks ?? [];
      gestures = result.gestures ?? [];
    } catch (err) {
      if (this.delegate === 'GPU') {
        this.triggerRuntimeCpuFallback(err);
      } else {
        console.warn('[Holo HandTracker] Inference frame error:', err);
      }
      return null;
    }

    return this.evaluateHands(
      landmarks,
      worldLandmarks,
      gestures,
      tsMs,
      settings,
      interactionMode,
      hasSelectedPart
    );
  }

  private assignSlots(
    rawHands: {
      lm: NormalizedLandmark[];
      wlm: Landmark[] | null;
      cannedName: string;
      cannedScore: number;
      rawPalmX: number;
      rawPalmY: number;
    }[],
    nowMs: number
  ): {
    slot: TrackedHandSlot;
    item: (typeof rawHands)[number];
  }[] {
    if (rawHands.length === 0) return [];

    for (const s of this.slots) {
      if (nowMs - s.lastSeenMs > 180) {
        this.resetSlot(s);
      }
    }

    if (rawHands.length === 1) {
      const h = rawHands[0];
      const d0 = Math.hypot(h.rawPalmX - this.slots[0].lastPalmX, h.rawPalmY - this.slots[0].lastPalmY);
      const d1 = Math.hypot(h.rawPalmX - this.slots[1].lastPalmX, h.rawPalmY - this.slots[1].lastPalmY);
      const active0 = nowMs - this.slots[0].lastSeenMs <= 180;
      const active1 = nowMs - this.slots[1].lastSeenMs <= 180;

      let chosen: TrackedHandSlot;
      if (active0 && !active1) chosen = this.slots[0];
      else if (active1 && !active0) chosen = this.slots[1];
      else chosen = d0 <= d1 ? this.slots[0] : this.slots[1];

      chosen.lastPalmX = h.rawPalmX;
      chosen.lastPalmY = h.rawPalmY;
      chosen.lastSeenMs = nowMs;
      return [{ slot: chosen, item: h }];
    }

    const [h0, h1] = rawHands;
    const costDirect =
      Math.hypot(h0.rawPalmX - this.slots[0].lastPalmX, h0.rawPalmY - this.slots[0].lastPalmY) +
      Math.hypot(h1.rawPalmX - this.slots[1].lastPalmX, h1.rawPalmY - this.slots[1].lastPalmY);
    const costSwap =
      Math.hypot(h0.rawPalmX - this.slots[1].lastPalmX, h0.rawPalmY - this.slots[1].lastPalmY) +
      Math.hypot(h1.rawPalmX - this.slots[0].lastPalmX, h1.rawPalmY - this.slots[0].lastPalmY);

    const assigned =
      costDirect <= costSwap
        ? [
            { slot: this.slots[0], item: h0 },
            { slot: this.slots[1], item: h1 },
          ]
        : [
            { slot: this.slots[1], item: h0 },
            { slot: this.slots[0], item: h1 },
          ];

    for (const a of assigned) {
      a.slot.lastPalmX = a.item.rawPalmX;
      a.slot.lastPalmY = a.item.rawPalmY;
      a.slot.lastSeenMs = nowMs;
    }

    assigned.sort((a, b) => a.item.rawPalmX - b.item.rawPalmX);
    return assigned;
  }

  evaluateLandmarks(
    rawHands: NormalizedLandmark[][],
    nowMs: number,
    settings: TrackingSettings,
    interactionMode: InteractionMode,
    hasSelectedPart: boolean
  ): HandFrameOutput {
    return this.evaluateHands(
      rawHands,
      [],
      [],
      nowMs,
      settings,
      interactionMode,
      hasSelectedPart
    );
  }

  evaluateHands(
    landmarks: NormalizedLandmark[][],
    worldLandmarks: Landmark[][],
    gestures: Category[][],
    nowMs: number,
    settings: TrackingSettings,
    interactionMode: InteractionMode,
    hasSelectedPart: boolean
  ): HandFrameOutput {
    this.frameTimes.push(nowMs);
    while (this.frameTimes.length > 0 && nowMs - this.frameTimes[0] > 1000) {
      this.frameTimes.shift();
    }
    this.currentFps = this.frameTimes.length;

    const { minCutoff, beta } = computeSmoothingParams(settings.smoothing);
    for (const slot of this.slots) {
      slot.palmFilter.setParams(minCutoff, beta);
      slot.pinchFilter.setParams(minCutoff * 1.15, beta * 1.2);
      slot.indexFilter.setParams(minCutoff * 1.1, beta * 1.15);
    }

    const nowSec = nowMs / 1000;
    const mapX = (x: number) => (settings.mirrorCamera ? 1 - x : x);
    const delta: TrackingDelta = {};
    const cursor = { x: 0.5, y: 0.5, visible: false, dwellProgress: 0 };

    const GRACE_MS = 150;

    if (landmarks.length === 0) {
      if (nowMs - this.lastStickySeenMs <= GRACE_MS && this.stickyGesture !== 'none') {
        return {
          landmarks: [],
          status: {
            handsDetected: 0,
            gesture: settings.locked ? 'locked' : this.stickyGesture,
            pinchStrengthL: 0,
            pinchStrengthR: 0,
            cursor,
            fps: this.currentFps,
            delegate: this.delegate,
          },
          delta,
        };
      }

      this.stickyGesture = 'none';
      this.clearGestureAnchors();
      this.clearHoldAction();

      if (this.wasDraggingPart) {
        delta.partDragCommit = true;
        this.wasDraggingPart = false;
      }

      if (
        !settings.locked &&
        (Math.abs(this.inertiaYaw) > 0.0004 || Math.abs(this.inertiaPitch) > 0.0004)
      ) {
        delta.rotateYaw = clamp(this.inertiaYaw, -0.32, 0.32);
        delta.rotatePitch = clamp(this.inertiaPitch, -0.32, 0.32);
        this.inertiaYaw *= 0.87;
        this.inertiaPitch *= 0.87;
      } else {
        this.inertiaYaw = 0;
        this.inertiaPitch = 0;
      }

      this.activeGesture = settings.locked ? 'locked' : 'none';
      return {
        landmarks: [],
        status: {
          handsDetected: 0,
          gesture: this.activeGesture,
          pinchStrengthL: 0,
          pinchStrengthR: 0,
          cursor,
          fps: this.currentFps,
          delegate: this.delegate,
        },
        delta,
      };
    }

    const packed = landmarks.slice(0, 2).map((lm, i) => ({
      lm,
      wlm: worldLandmarks[i] && worldLandmarks[i].length === 21 ? worldLandmarks[i] : null,
      cannedName: gestures[i]?.[0]?.categoryName ?? 'None',
      cannedScore: gestures[i]?.[0]?.score ?? 0,
      rawPalmX: mapX((lm[0].x + lm[5].x + lm[9].x + lm[17].x) * 0.25),
      rawPalmY: (lm[0].y + lm[5].y + lm[9].y + lm[17].y) * 0.25,
    }));

    const assigned = this.assignSlots(packed, nowMs);

    const evaluated = assigned.map(({ slot, item }) => {
      const { lm, wlm, cannedName, cannedScore } = item;
      const pts3D = wlm ?? lm;

      const idxExt = isFingerExtended3D(pts3D, 5, 6, 8);
      const midExt = isFingerExtended3D(pts3D, 9, 10, 12);
      const ringExt = isFingerExtended3D(pts3D, 13, 14, 16);
      const pinkyExt = isFingerExtended3D(pts3D, 17, 18, 20);

      const idxCurled = isFingerCurled3D(pts3D, 5, 6, 8);
      const midCurled = isFingerCurled3D(pts3D, 9, 10, 12);
      const ringCurled = isFingerCurled3D(pts3D, 13, 14, 16);
      const pinkyCurled = isFingerCurled3D(pts3D, 17, 18, 20);

      const all4Curled3D = idxCurled && midCurled && ringCurled && pinkyCurled;
      const all4Extended3D = idxExt && midExt && ringExt && pinkyExt;
      const extendedCount = [idxExt, midExt, ringExt, pinkyExt].filter(Boolean).length;

      // Closed fist ALWAYS maps to Grab & Move — even if neural classifier calls a raised thumb Thumb_Up!
      const highConfFist = cannedName === 'Closed_Fist' && cannedScore >= 0.55;
      const isClosedFist =
        (cannedName === 'Closed_Fist' && cannedScore >= 0.45) ||
        (cannedName === 'Thumb_Up' && all4Curled3D) ||
        all4Curled3D;

      // Razor-sharp 2D normalized pinch distance (avoids noisy monocular Z jitter!)
      const palmSize2D = Math.max(0.025, dist2D(lm[0], lm[9]));
      const rawPinchRatio = dist2D(lm[4], lm[8]) / palmSize2D;
      const filteredRatio = slot.pinchRatioFilter.filter(rawPinchRatio, nowSec);

      // ONLY block pinch on a tight Closed_Fist (never block natural pinches labeled Open_Palm!)
      if (isClosedFist) {
        slot.isPinching = false;
        slot.pinchDebounce = 0;
      } else if (!slot.isPinching) {
        if (filteredRatio < 0.24) {
          // Ultra-tight pinch engages immediately on frame 1
          slot.isPinching = true;
          slot.pinchDebounce = 0;
        } else if (filteredRatio < 0.33) {
          slot.pinchDebounce++;
          if (slot.pinchDebounce >= 2) {
            slot.isPinching = true;
            slot.pinchDebounce = 0;
          }
        } else {
          slot.pinchDebounce = 0;
        }
      } else {
        if (filteredRatio > 0.47) {
          slot.pinchDebounce++;
          if (slot.pinchDebounce >= 2) {
            slot.isPinching = false;
            slot.pinchDebounce = 0;
          }
        } else {
          slot.pinchDebounce = 0;
        }
      }

      const midPinchRatio = dist2D(lm[4], lm[12]) / palmSize2D;
      slot.isMidPinching = slot.isPinching && midPinchRatio < 0.44;

      const [fxPalm, fyPalm] = slot.palmFilter.filter(item.rawPalmX, item.rawPalmY, nowSec);

      const pinchMidX = mapX((lm[4].x + lm[8].x) * 0.5);
      const pinchMidY = (lm[4].y + lm[8].y) * 0.5;
      const [fxPinch, fyPinch] = slot.pinchFilter.filter(pinchMidX, pinchMidY, nowSec);

      const [fxIndex, fyIndex] = slot.indexFilter.filter(mapX(lm[8].x), lm[8].y, nowSec);

      const rawApparentSize = computeApparentPalmSize(lm);
      const smoothPalmSize = slot.depthSizeFilter.filter(rawApparentSize, nowSec);

      const isOpenPalm =
        !isClosedFist &&
        !slot.isPinching &&
        ((cannedName === 'Open_Palm' && cannedScore >= 0.45) || all4Extended3D);

      const isOpenForExplode =
        !isClosedFist &&
        !slot.isPinching &&
        ((cannedName === 'Open_Palm' && cannedScore >= 0.4) || extendedCount >= 3);

      const isIndexPoint =
        !isClosedFist &&
        !slot.isPinching &&
        ((cannedName === 'Pointing_Up' && cannedScore >= 0.55) ||
          (idxExt && !midExt && !ringExt && !pinkyExt));

      const isPeace =
        !isClosedFist &&
        !slot.isPinching &&
        ((cannedName === 'Victory' && cannedScore >= 0.6) ||
          (idxExt && midExt && !ringExt && !pinkyExt));

      const isHorns =
        !isClosedFist &&
        !slot.isPinching &&
        ((cannedName === 'ILoveYou' && cannedScore >= 0.6) ||
          (idxExt && !midExt && !ringExt && pinkyExt));

      const isThreeFinger =
        !isClosedFist &&
        !slot.isPinching &&
        idxExt &&
        midExt &&
        ringExt &&
        !pinkyExt &&
        cannedName === 'None';

      const pinchStrength = isClosedFist
        ? 0
        : clamp(1 - (filteredRatio - 0.16) / 0.52, 0, 1);

      return {
        lm,
        palm: [fxPalm, fyPalm] as [number, number],
        pinch: [fxPinch, fyPinch] as [number, number],
        index: [fxIndex, fyIndex] as [number, number],
        smoothPalmSize,
        highConfFist,
        isClosedFist,
        isPinching: slot.isPinching,
        isMidPinching: slot.isMidPinching,
        isOpenPalm,
        isOpenForExplode,
        isIndexPoint,
        isPeace,
        isThreeFinger,
        isHorns,
        pinchStrength,
      };
    });

    const orderedLandmarks = evaluated.map((e) => e.lm);
    const pinchStrengthL = evaluated[0]?.pinchStrength ?? 0;
    const pinchStrengthR = evaluated[1]?.pinchStrength ?? 0;

    if (settings.locked) {
      this.stickyGesture = 'none';
      this.clearGestureAnchors();
      this.clearHoldAction();
      this.activeGesture = 'locked';
      return {
        landmarks: orderedLandmarks,
        status: {
          handsDetected: evaluated.length,
          gesture: 'locked',
          pinchStrengthL,
          pinchStrengthR,
          cursor,
          fps: this.currentFps,
          delegate: this.delegate,
        },
        delta,
      };
    }

    const sens = clamp(settings.sensitivity, 0.3, 2.5);
    let nextGesture: GestureName = 'open';

    // 1. Two-Hand Pinch -> Fine Scale & Roll
    if (evaluated.length === 2 && evaluated[0].isPinching && evaluated[1].isPinching) {
      nextGesture = 'zoom-roll';
      this.stickyGesture = 'zoom-roll';
      this.lastStickySeenMs = nowMs;
      this.openPalmHoldStartMs = null;
      this.explodeAnchorSpan = null;
      this.explodeEngaged = false;
      this.prevExplodeSpan = null;
      this.singleOpenHoldStartMs = null;
      this.openAnchorPalmSize = null;
      this.depthZoomEngaged = false;
      this.prevOpenPalmSize = null;
      this.prevSingleX = null;
      this.prevSingleY = null;
      this.prevGrabX = null;
      this.prevGrabY = null;
      this.fistEntryCount = 0;
      this.clearHoldAction();
      this.inertiaYaw = 0;
      this.inertiaPitch = 0;

      const dx = evaluated[1].pinch[0] - evaluated[0].pinch[0];
      const dy = evaluated[1].pinch[1] - evaluated[0].pinch[1];
      const rawSpan = Math.hypot(dx, dy);
      const rawAngle = Math.atan2(dy, dx);

      const smoothSpan = this.spanFilter.filter(rawSpan, nowSec);
      const smoothAngle = this.rollFilter.filter(rawAngle, nowSec);

      if (this.prevTwoSpan !== null && this.prevTwoSpan > 0.03) {
        const spanRatio = smoothSpan / this.prevTwoSpan;
        delta.scaleMultiplier = clamp(Math.pow(spanRatio, 1.45 * sens), 0.88, 1.14);
      }
      if (this.prevTwoAngle !== null) {
        let dAngle = smoothAngle - this.prevTwoAngle;
        if (dAngle > Math.PI) dAngle -= Math.PI * 2;
        if (dAngle < -Math.PI) dAngle += Math.PI * 2;
        if (Math.abs(dAngle) < 0.35) {
          delta.rotateRoll = clamp(-dAngle * sens * 1.15, -0.32, 0.32);
        }
      }

      this.prevTwoSpan = smoothSpan;
      this.prevTwoAngle = smoothAngle;
    }
    // 2. Two-Hand Spread -> Smooth Anchor-Based Explode / Reassemble
    else if (
      settings.enablePalmExplode &&
      evaluated.length === 2 &&
      evaluated[0].isOpenForExplode &&
      evaluated[1].isOpenForExplode
    ) {
      this.prevSingleX = null;
      this.prevSingleY = null;
      this.prevGrabX = null;
      this.prevGrabY = null;
      this.prevTwoSpan = null;
      this.prevTwoAngle = null;
      this.singleOpenHoldStartMs = null;
      this.openAnchorPalmSize = null;
      this.depthZoomEngaged = false;
      this.prevOpenPalmSize = null;
      this.fistEntryCount = 0;
      this.clearHoldAction();
      this.inertiaYaw = 0;
      this.inertiaPitch = 0;

      if (this.openPalmHoldStartMs === null) {
        this.openPalmHoldStartMs = nowMs;
      }

      const rawSpan = Math.hypot(
        evaluated[1].palm[0] - evaluated[0].palm[0],
        evaluated[1].palm[1] - evaluated[0].palm[1]
      );
      const smoothSpan = this.explodeSpanFilter.filter(rawSpan, nowSec);

      if (this.explodeAnchorSpan === null) {
        this.explodeAnchorSpan = smoothSpan;
      }

      if (nowMs - this.openPalmHoldStartMs >= 80) {
        if (!this.explodeEngaged && Math.abs(smoothSpan - this.explodeAnchorSpan) > 0.014) {
          this.explodeEngaged = true;
        }
        nextGesture = 'explode';
        this.stickyGesture = 'explode';
        this.lastStickySeenMs = nowMs;

        if (this.explodeEngaged && this.prevExplodeSpan !== null) {
          const dSpan = smoothSpan - this.prevExplodeSpan;
          delta.explodeDelta = clamp(dSpan * 3.2 * sens, -0.14, 0.14);
        }
      }
      this.prevExplodeSpan = smoothSpan;
    }
    // 3. Closed Fist -> Instant, Glued 1:1 Grab & Move (L / R / U / D)
    else if (evaluated.some((h) => h.isClosedFist)) {
      const grabHand = evaluated.find((h) => h.isClosedFist)!;
      this.openPalmHoldStartMs = null;
      this.explodeAnchorSpan = null;
      this.explodeEngaged = false;
      this.prevExplodeSpan = null;
      this.singleOpenHoldStartMs = null;
      this.openAnchorPalmSize = null;
      this.depthZoomEngaged = false;
      this.prevOpenPalmSize = null;
      this.prevSingleX = null;
      this.prevSingleY = null;
      this.prevTwoSpan = null;
      this.prevTwoAngle = null;
      this.clearHoldAction();
      this.inertiaYaw = 0;
      this.inertiaPitch = 0;

      this.fistEntryCount++;
      const [gx, gy] = grabHand.palm;
      const shouldEngage =
        grabHand.highConfFist ||
        this.fistEntryCount >= 2 ||
        this.stickyGesture === 'grab-move';

      if (shouldEngage) {
        nextGesture = 'grab-move';
        this.stickyGesture = 'grab-move';
        this.lastStickySeenMs = nowMs;
        if (this.prevGrabX !== null && this.prevGrabY !== null) {
          const dx = gx - this.prevGrabX;
          const dy = gy - this.prevGrabY;
          if (Math.hypot(dx, dy) > 0.0008) {
            delta.panX = clamp(dx * 4.8 * sens, -0.32, 0.32);
            delta.panY = clamp(-dy * 4.8 * sens, -0.32, 0.32);
          }
        }
      } else {
        nextGesture = 'open';
      }
      this.prevGrabX = gx;
      this.prevGrabY = gy;
    }
    // 4. One-Hand Pinch -> Rotate (Whole), 2-Finger Pan, or Grab Single Part
    else if (evaluated.some((h) => h.isPinching)) {
      const activeHand = evaluated.find((h) => h.isPinching)!;
      this.openPalmHoldStartMs = null;
      this.explodeAnchorSpan = null;
      this.explodeEngaged = false;
      this.prevExplodeSpan = null;
      this.singleOpenHoldStartMs = null;
      this.openAnchorPalmSize = null;
      this.depthZoomEngaged = false;
      this.prevOpenPalmSize = null;
      this.prevGrabX = null;
      this.prevGrabY = null;
      this.prevTwoSpan = null;
      this.prevTwoAngle = null;
      this.fistEntryCount = 0;
      this.clearHoldAction();

      const [px, py] = activeHand.pinch;

      if (interactionMode === 'part' && hasSelectedPart) {
        nextGesture = 'part-grab';
        this.stickyGesture = 'part-grab';
        this.lastStickySeenMs = nowMs;
        this.wasDraggingPart = true;
        if (this.prevSingleX !== null && this.prevSingleY !== null) {
          delta.partDragDelta = [
            clamp((px - this.prevSingleX) * 4.5 * sens, -0.32, 0.32),
            clamp(-(py - this.prevSingleY) * 4.5 * sens, -0.32, 0.32),
            0,
          ];
        }
      } else if (activeHand.isMidPinching) {
        nextGesture = 'pan';
        this.stickyGesture = 'pan';
        this.lastStickySeenMs = nowMs;
        this.inertiaYaw = 0;
        this.inertiaPitch = 0;
        if (this.prevSingleX !== null && this.prevSingleY !== null) {
          delta.panX = clamp((px - this.prevSingleX) * 4.4 * sens, -0.32, 0.32);
          delta.panY = clamp(-(py - this.prevSingleY) * 4.4 * sens, -0.32, 0.32);
        }
      } else {
        nextGesture = 'rotate';
        this.stickyGesture = 'rotate';
        this.lastStickySeenMs = nowMs;
        if (this.prevSingleX !== null && this.prevSingleY !== null) {
          const yaw = clamp((px - this.prevSingleX) * Math.PI * 2.25 * sens, -0.34, 0.34);
          const pitch = clamp((py - this.prevSingleY) * Math.PI * 2.0 * sens, -0.34, 0.34);
          delta.rotateYaw = yaw;
          delta.rotatePitch = pitch;
          this.inertiaYaw = this.inertiaYaw * 0.55 + yaw * 0.45;
          this.inertiaPitch = this.inertiaPitch * 0.55 + pitch * 0.45;
        }
      }

      this.prevSingleX = px;
      this.prevSingleY = py;
    }
    // 5. Discrete Hold-to-Tweak Gestures (Peace / 3-Finger / Horns)
    else if (evaluated.length === 1 && evaluated[0].isPeace) {
      nextGesture = 'peace';
      this.stickyGesture = 'none';
      this.clearGestureAnchors();
      this.updateHoldAction('toggle-render-mode', 550, nowMs, delta);
    } else if (evaluated.length === 1 && evaluated[0].isThreeFinger) {
      nextGesture = 'three-finger';
      this.stickyGesture = 'none';
      this.clearGestureAnchors();
      this.updateHoldAction('toggle-interaction-mode', 550, nowMs, delta);
    } else if (evaluated.length === 1 && evaluated[0].isHorns) {
      nextGesture = 'horns';
      this.stickyGesture = 'none';
      this.clearGestureAnchors();
      this.updateHoldAction('toggle-isolate', 550, nowMs, delta);
    }
    // 6. Single Index Point -> Raycast Pointer & Dwell Select
    else if (evaluated.some((h) => h.isIndexPoint)) {
      const pointerHand = evaluated.find((h) => h.isIndexPoint)!;
      nextGesture = 'point';
      this.stickyGesture = 'none';
      this.clearGestureAnchors();
      this.clearHoldAction();
      cursor.x = clamp(pointerHand.index[0], 0, 1);
      cursor.y = clamp(pointerHand.index[1], 0, 1);
      cursor.visible = true;
    }
    // 7. One Fully Open Hand -> Smooth Anchor-Based Push-In / Pull-Back Depth Zoom
    else if (evaluated.length === 1 && evaluated[0].isOpenPalm) {
      if (
        this.stickyGesture === 'grab-move' &&
        nowMs - this.lastStickySeenMs <= GRACE_MS
      ) {
        nextGesture = 'grab-move';
      } else {
        this.openPalmHoldStartMs = null;
        this.explodeAnchorSpan = null;
        this.explodeEngaged = false;
        this.prevExplodeSpan = null;
        this.prevSingleX = null;
        this.prevSingleY = null;
        this.prevGrabX = null;
        this.prevGrabY = null;
        this.prevTwoSpan = null;
        this.prevTwoAngle = null;
        this.fistEntryCount = 0;
        this.clearHoldAction();

        if (this.singleOpenHoldStartMs === null) {
          this.singleOpenHoldStartMs = nowMs;
        }

        const palmSize = evaluated[0].smoothPalmSize;
        if (this.openAnchorPalmSize === null) {
          this.openAnchorPalmSize = palmSize;
        }

        nextGesture = 'open';
        if (nowMs - this.singleOpenHoldStartMs >= 90 && this.openAnchorPalmSize > 0.02) {
          const driftFromAnchor = Math.abs(palmSize / this.openAnchorPalmSize - 1);
          if (!this.depthZoomEngaged && driftFromAnchor > 0.035) {
            this.depthZoomEngaged = true;
          }

          if (this.depthZoomEngaged && this.prevOpenPalmSize !== null && this.prevOpenPalmSize > 0.02) {
            const stepRatio = palmSize / this.prevOpenPalmSize;
            nextGesture = 'depth-zoom';
            this.stickyGesture = 'depth-zoom';
            this.lastStickySeenMs = nowMs;
            this.inertiaYaw = 0;
            this.inertiaPitch = 0;
            // Zero per-frame deadzone once engaged -> silky smooth even on slow pushes/pulls!
            delta.scaleMultiplier = clamp(Math.pow(stepRatio, 1.85 * sens), 0.88, 1.14);
          }
        }
        this.prevOpenPalmSize = palmSize;
      }
    } else {
      if (
        this.stickyGesture !== 'none' &&
        nowMs - this.lastStickySeenMs <= GRACE_MS
      ) {
        nextGesture = this.stickyGesture;
      } else {
        nextGesture = 'open';
        this.stickyGesture = 'none';
        this.clearGestureAnchors();
        this.clearHoldAction();
      }
    }

    if (this.wasDraggingPart && nextGesture !== 'part-grab') {
      delta.partDragCommit = true;
      this.wasDraggingPart = false;
    }

    if (
      nextGesture === 'open' &&
      (Math.abs(this.inertiaYaw) > 0.0004 || Math.abs(this.inertiaPitch) > 0.0004)
    ) {
      delta.rotateYaw = clamp(this.inertiaYaw, -0.32, 0.32);
      delta.rotatePitch = clamp(this.inertiaPitch, -0.32, 0.32);
      this.inertiaYaw *= 0.87;
      this.inertiaPitch *= 0.87;
    }

    this.activeGesture = nextGesture;

    return {
      landmarks: orderedLandmarks,
      status: {
        handsDetected: evaluated.length,
        gesture: nextGesture,
        pinchStrengthL,
        pinchStrengthR,
        cursor,
        fps: this.currentFps,
        delegate: this.delegate,
      },
      delta,
    };
  }
}
