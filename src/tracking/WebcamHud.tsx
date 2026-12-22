import React, { useEffect, useRef, useState } from 'react';
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import {
  Camera,
  CameraOff,
  ChevronDown,
  ChevronUp,
  Lock,
  RefreshCw,
  SlidersHorizontal,
  Unlock,
} from 'lucide-react';
import type { GestureName, GestureStatus, TrackingSettings } from '../types/workbench';

const HAND_CONNECTIONS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const GESTURE_LABELS: Record<GestureName, string> = {
  none: 'No hands in view',
  open: 'Ready',
  rotate: 'Pinch · Rotate',
  pan: 'Hand · Move',
  'grab-move': 'Grab · Move',
  'zoom-roll': '2-Hand · Scale & Roll',
  'depth-zoom': 'Push / Pull · Zoom',
  explode: '2-Hand · Explode',
  point: 'Point · Select Part',
  'part-grab': 'Pinch · Move Part',
  peace: 'Peace · Glass / Color',
  'three-finger': '3-Finger · Whole / Part',
  horns: 'Horns · Solo Part',
  locked: 'Tracking Locked',
};

interface WebcamHudProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  landmarksRef: React.RefObject<NormalizedLandmark[][]>;
  cameraActive: boolean;
  cameraStatusText: string | null;
  cameraError: string | null;
  devices: MediaDeviceInfo[];
  gestureStatus: GestureStatus;
  settings: TrackingSettings;
  onToggleCamera: () => void;
  onRefreshDevices: () => void;
  onChangeSettings: (patch: Partial<TrackingSettings>) => void;
}

export const WebcamHud: React.FC<WebcamHudProps> = ({
  videoRef,
  landmarksRef,
  cameraActive,
  cameraStatusText,
  cameraError,
  devices,
  gestureStatus,
  settings,
  onToggleCamera,
  onRefreshDevices,
  onChangeSettings,
}) => {
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [tuneOpen, setTuneOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);

  // Only run skeleton overlay loop while camera is actively streaming (zero idle CPU/GPU overhead)
  useEffect(() => {
    const canvas = overlayCanvasRef.current;
    if (!cameraActive || !settings.showSkeleton) {
      if (canvas) {
        const ctx = canvas.getContext('2d');
        ctx?.clearRect(0, 0, canvas.width, canvas.height);
      }
      return;
    }

    let rafId = 0;
    const renderSkeleton = () => {
      const c = overlayCanvasRef.current;
      if (c) {
        const ctx = c.getContext('2d');
        if (ctx) {
          const w = c.width;
          const h = c.height;
          ctx.clearRect(0, 0, w, h);

          const hands = landmarksRef.current ?? [];
          hands.forEach((lm, handIdx) => {
            const strokeColor =
              handIdx === 0 ? 'rgba(244, 243, 238, 0.85)' : 'rgba(245, 158, 11, 0.85)';
            const mapX = (x: number) => (settings.mirrorCamera ? (1 - x) * w : x * w);
            const mapY = (y: number) => y * h;

            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = 1.75;
            ctx.beginPath();
            for (const [a, b] of HAND_CONNECTIONS) {
              ctx.moveTo(mapX(lm[a].x), mapY(lm[a].y));
              ctx.lineTo(mapX(lm[b].x), mapY(lm[b].y));
            }
            ctx.stroke();

            ctx.strokeStyle = '#34D399';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(mapX(lm[4].x), mapY(lm[4].y));
            ctx.lineTo(mapX(lm[8].x), mapY(lm[8].y));
            ctx.stroke();

            for (let i = 0; i < lm.length; i++) {
              const isPinchTip = i === 4 || i === 8;
              ctx.fillStyle = isPinchTip ? '#34D399' : '#F4F3EE';
              ctx.beginPath();
              ctx.arc(mapX(lm[i].x), mapY(lm[i].y), isPinchTip ? 3.5 : 2, 0, Math.PI * 2);
              ctx.fill();
            }
          });
        }
      }
      rafId = requestAnimationFrame(renderSkeleton);
    };

    rafId = requestAnimationFrame(renderSkeleton);
    return () => cancelAnimationFrame(rafId);
  }, [cameraActive, landmarksRef, settings.mirrorCamera, settings.showSkeleton]);

  const isBusy = Boolean(cameraStatusText);

  return (
    <section className="inspector-section">
      <div className="section-head">
        <div className="section-title-group">
          <span className={`live-dot ${cameraActive ? 'on' : ''}`} />
          <h3 className="section-title">Camera</h3>
          {cameraActive && (
            <span className="subtle-meta">
              {gestureStatus.fps} fps
            </span>
          )}
        </div>

        <div className="head-actions">
          <button
            type="button"
            className="ghost-icon-btn"
            onClick={onRefreshDevices}
            title="Refresh connected cameras"
          >
            <RefreshCw size={13} />
          </button>
          <button
            type="button"
            className={`pill-btn ${cameraActive ? 'subtle' : 'primary'}`}
            onClick={onToggleCamera}
            disabled={isBusy}
          >
            {cameraActive ? <CameraOff size={12} /> : <Camera size={12} />}
            <span>{isBusy ? 'Connecting...' : cameraActive ? 'Stop' : 'Connect'}</span>
          </button>
        </div>
      </div>

      {/* Camera Device Selector */}
      <div className="camera-select-row">
        <select
          className="clean-select"
          aria-label="Camera Device"
          value={settings.deviceId}
          onChange={(e) => onChangeSettings({ deviceId: e.target.value })}
        >
          {devices.length === 0 ? (
            <option value="">No camera detected yet</option>
          ) : (
            <>
              <option value="">Default camera ({devices.length})</option>
              {devices.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || `Camera ${i + 1}`}
                </option>
              ))}
            </>
          )}
        </select>
      </div>

      {/* Permanently mounted <video> so srcObject never drops on panel state changes */}
      <div className={`camera-preview-box ${cameraActive || isBusy ? 'expanded' : 'collapsed'}`}>
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`camera-video ${settings.mirrorCamera ? 'mirrored' : ''}`}
        />
        <canvas ref={overlayCanvasRef} width={320} height={180} className="camera-canvas" />

        {isBusy && (
          <div className="camera-status-overlay">
            <div className="spinner" />
            <span>{cameraStatusText}</span>
          </div>
        )}

        {cameraActive && !isBusy && (
          <div className="camera-gesture-pill">
            <span>{GESTURE_LABELS[gestureStatus.gesture]}</span>
          </div>
        )}
      </div>

      {cameraError && <p className="camera-note error">{cameraError}</p>}

      {!cameraActive && !cameraError && devices.length === 0 && (
        <p className="camera-note">
          Plug in a USB webcam or connect a phone camera (Windows Phone Link, DroidCam, or Camo),
          then click Refresh.
        </p>
      )}

      {/* Compact Essential Camera Controls */}
      {cameraActive && (
        <div className="camera-controls-bar">
          <button
            type="button"
            className={`soft-chip ${settings.locked ? 'warn' : ''}`}
            onClick={() => onChangeSettings({ locked: !settings.locked })}
          >
            {settings.locked ? <Lock size={11} /> : <Unlock size={11} />}
            <span>{settings.locked ? 'Locked' : 'Live'}</span>
          </button>

          <button
            type="button"
            className={`soft-chip ${settings.mirrorCamera ? 'active' : ''}`}
            onClick={() => onChangeSettings({ mirrorCamera: !settings.mirrorCamera })}
          >
            Mirror
          </button>

          <button
            type="button"
            className={`soft-chip ${settings.enablePalmExplode ? 'active' : ''}`}
            onClick={() =>
              onChangeSettings({ enablePalmExplode: !settings.enablePalmExplode })
            }
          >
            Palm Explode
          </button>

          <button
            type="button"
            className={`soft-chip ${guideOpen ? 'active' : ''}`}
            onClick={() => setGuideOpen((v) => !v)}
            title="Show hand gestures"
          >
            Gestures
          </button>

          <button
            type="button"
            className="soft-chip"
            onClick={() => setTuneOpen((v) => !v)}
            title="Tracking sensitivity & smoothing"
          >
            <SlidersHorizontal size={11} />
            {tuneOpen ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
          </button>
        </div>
      )}

      {cameraActive && guideOpen && (
        <div className="gesture-ref">
          <div><span>Fist & Move</span><span>Move model</span></div>
          <div><span>Open Hand Push / Pull</span><span>Zoom in / out</span></div>
          <div><span>1-Hand Pinch</span><span>Rotate / drag part</span></div>
          <div><span>Spread Both Hands</span><span>Explode / reassemble</span></div>
          <div><span>2-Hand Pinch</span><span>Scale & roll</span></div>
          <div><span>Index Point</span><span>Hover & select part</span></div>
          <div><span>Peace (hold)</span><span>Transparent / Colored</span></div>
          <div><span>3 Fingers (hold)</span><span>Whole / Part mode</span></div>
          <div><span>Horns / ILY (hold)</span><span>Solo selected part</span></div>
        </div>
      )}

      {cameraActive && tuneOpen && (
        <div className="tune-drawer">
          <label className="slider-field">
            <div className="slider-head">
              <span>Sensitivity</span>
              <span>{settings.sensitivity.toFixed(1)}×</span>
            </div>
            <input
              type="range"
              min={0.4}
              max={2.2}
              step={0.1}
              value={settings.sensitivity}
              onChange={(e) => onChangeSettings({ sensitivity: parseFloat(e.target.value) })}
            />
          </label>

          <label className="slider-field">
            <div className="slider-head">
              <span>Smoothing</span>
              <span>{Math.round(settings.smoothing * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings.smoothing}
              onChange={(e) => onChangeSettings({ smoothing: parseFloat(e.target.value) })}
            />
          </label>
        </div>
      )}
    </section>
  );
};
