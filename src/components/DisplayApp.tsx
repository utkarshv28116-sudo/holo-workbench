import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FlipHorizontal2, FlipVertical2, Maximize2, Minimize2 } from 'lucide-react';
import {
  createDefaultTransform,
  createDefaultWorkbenchState,
  type CameraPreset,
  type HandCursorState,
  type TransformState,
  type WorkbenchState,
} from '../types/workbench';
import { HoloViewport } from '../three/HoloViewport';
import { HoloSyncChannel } from '../sync/syncChannel';

export const DisplayApp: React.FC = () => {
  const [state, setState] = useState<WorkbenchState>(() => createDefaultWorkbenchState());
  const [connected, setConnected] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [cameraPresetTrigger, setCameraPresetTrigger] = useState<{
    preset: CameraPreset;
    seq: number;
  } | null>(null);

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

  const channelRef = useRef<HoloSyncChannel | null>(null);

  useEffect(() => {
    document.title = 'Holo Display';
    const channel = new HoloSyncChannel();
    channelRef.current = channel;

    const unsub = channel.subscribe((msg) => {
      if (msg.type === 'STATE_SYNC') {
        setConnected(true);
        setState(msg.state);
      } else if (msg.type === 'TRANSFORM_TICK') {
        setConnected(true);
        transformRef.current.quaternion = msg.payload.quaternion;
        transformRef.current.position = msg.payload.position;
        transformRef.current.scale = msg.payload.scale;
        transformRef.current.explodeFactor = msg.payload.explodeFactor;
        if (msg.payload.cursor) {
          handCursorRef.current = msg.payload.cursor;
        }
        activePartDragRef.current = msg.payload.activePartDrag ?? null;
      } else if (msg.type === 'CAMERA_PRESET') {
        setCameraPresetTrigger((prev) => ({
          preset: msg.preset,
          seq: (prev?.seq ?? 0) + 1,
        }));
      } else if (msg.type === 'PING') {
        setConnected(true);
        channel.post({ type: 'PONG', timestamp: Date.now() });
      }
    });

    channel.post({ type: 'DISPLAY_HELLO', timestamp: Date.now() });

    const hb = window.setInterval(() => {
      channel.post({ type: 'PONG', timestamp: Date.now() });
    }, 2000);

    return () => {
      window.clearInterval(hb);
      unsub();
      channel.close();
      channelRef.current = null;
    };
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'f' || e.key === 'F') toggleFullscreen();
    };
    document.addEventListener('fullscreenchange', onFs);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      window.removeEventListener('keydown', onKey);
    };
  }, [toggleFullscreen]);

  const patchDisplay = (patch: Partial<WorkbenchState['display']>) => {
    setState((prev) => ({ ...prev, display: { ...prev.display, ...patch } }));
    channelRef.current?.post({ type: 'DISPLAY_SETTINGS_PATCH', patch });
  };

  return (
    <div className="display-root" onDoubleClick={toggleFullscreen}>
      <HoloViewport
        state={state}
        transformRef={transformRef}
        handCursorRef={handCursorRef}
        activePartDragRef={activePartDragRef}
        cameraPresetTrigger={cameraPresetTrigger}
        isDisplayWindow
      />

      <div className="display-hover-bar">
        <span
          className={`live-dot ${connected ? 'on' : ''}`}
          title={connected ? 'Synced' : 'Waiting for main window'}
        />
        <button
          type="button"
          className={state.display.mirrorX ? 'active' : ''}
          onClick={() => patchDisplay({ mirrorX: !state.display.mirrorX })}
          title="Mirror Horizontally"
        >
          <FlipHorizontal2 size={14} />
        </button>
        <button
          type="button"
          className={state.display.mirrorY ? 'active' : ''}
          onClick={() => patchDisplay({ mirrorY: !state.display.mirrorY })}
          title="Flip Vertically"
        >
          <FlipVertical2 size={14} />
        </button>
        <button type="button" onClick={toggleFullscreen} title="Toggle Fullscreen (F)">
          {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
      </div>
    </div>
  );
};
