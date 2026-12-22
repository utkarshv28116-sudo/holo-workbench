import type { SyncMessage } from '../types/workbench';

const CHANNEL_NAME = 'holo-workbench-sync';

export class HoloSyncChannel {
  private channel: BroadcastChannel | null = null;
  private listeners = new Set<(msg: SyncMessage) => void>();

  constructor() {
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(CHANNEL_NAME);
      this.channel.onmessage = (ev: MessageEvent<SyncMessage>) => {
        if (!ev.data || typeof ev.data !== 'object') return;
        this.listeners.forEach((fn) => fn(ev.data));
      };
    }
  }

  post(msg: SyncMessage): void {
    try {
      this.channel?.postMessage(msg);
    } catch {
      // Ignore closed channel
    }
  }

  subscribe(handler: (msg: SyncMessage) => void): () => void {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }

  close(): void {
    this.listeners.clear();
    this.channel?.close();
    this.channel = null;
  }
}

interface ScreenDetailedLike {
  isPrimary?: boolean;
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
}

/**
 * Opens the crystal-clear 2nd Monitor Display window.
 * In Electron desktop mode, uses native screen.getAllDisplays() to open directly
 * in fullscreen on a connected 2nd monitor. In a browser, falls back to popup/Window Management API.
 */
export async function launchDisplayWindow(): Promise<{
  opened: boolean;
  placedOnSecondary: boolean;
}> {
  if (typeof window !== 'undefined' && window.holoDesktop?.isDesktop) {
    return window.holoDesktop.openDisplayMonitor();
  }

  const url = `${window.location.origin}${window.location.pathname}?mode=display`;
  let features = 'popup=yes,width=1280,height=760';
  let placedOnSecondary = false;

  try {
    const winWithDetails = window as unknown as {
      getScreenDetails?: () => Promise<{ screens: ScreenDetailedLike[] }>;
    };
    if (typeof winWithDetails.getScreenDetails === 'function') {
      const details = await winWithDetails.getScreenDetails();
      const secondary = details.screens.find((s) => !s.isPrimary);
      if (secondary) {
        features = `popup=yes,left=${Math.round(secondary.availLeft)},top=${Math.round(
          secondary.availTop
        )},width=${Math.round(secondary.availWidth)},height=${Math.round(secondary.availHeight)}`;
        placedOnSecondary = true;
      }
    }
  } catch {
    // Fallback to standard popup
  }

  const win = window.open(url, 'holo-workbench-display', features);
  win?.focus();
  return { opened: Boolean(win), placedOnSecondary };
}
