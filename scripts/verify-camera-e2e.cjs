/**
 * Real Electron End-to-End Camera & MediaPipe Hand-Tracking Verification.
 * Boots the compiled dist/ app inside real Electron with Chromium's fake video
 * capture stream (--use-fake-device-for-media-stream), verifies:
 *  1. enumerateDevices detects the camera
 *  2. Clicking Connect binds getUserMedia -> <video> with real non-zero resolution
 *  3. MediaPipe loads local /mediapipe/wasm + /mediapipe/hand_landmarker.task
 *  4. detectForVideo executes continuously (>0 FPS) with 0 console/page errors
 *  5. Mirror, Lock, Stop (track cleanup), and Reconnect all succeed cleanly
 */
const { app, BrowserWindow, ipcMain, screen, session } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
};

function startDistServer(distDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const parsed = new URL(req.url || '/', 'http://127.0.0.1');
      let rel = decodeURIComponent(parsed.pathname);
      if (rel === '/' || !rel) rel = '/index.html';
      let target = path.resolve(distDir, '.' + rel);
      if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        target = path.join(distDir, 'index.html');
      }
      const ext = path.extname(target).toLowerCase();
      const stat = fs.statSync(target);
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': stat.size,
      });
      fs.createReadStream(target).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const distDir = path.resolve(__dirname, '..', 'dist');
  const { server, url } = await startDistServer(distDir);

  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => {
    cb(['media', 'mediaKeySystem', 'fullscreen', 'window-management'].includes(perm));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => {
    return ['media', 'fullscreen', 'window-management'].includes(perm);
  });

  ipcMain.handle('holo:get-monitors', () => ({
    count: screen.getAllDisplays().length,
    hasSecondary: screen.getAllDisplays().length > 1,
  }));

  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    x: 40,
    y: 40,
    webPreferences: {
      preload: path.resolve(__dirname, '..', 'electron', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  const consoleErrors = [];
  win.webContents.on('console-message', (_ev, level, message) => {
    // level 3 = error in Electron; ignore harmless TFLite INFO banner & offline Google Fonts warnings
    if (level >= 3) {
      if (
        !message.includes('fonts.googleapis.com') &&
        !message.startsWith('INFO: Created TensorFlow Lite')
      ) {
        consoleErrors.push(message);
      }
    }
  });
  win.webContents.on('render-process-gone', (_ev, details) => {
    consoleErrors.push(`Renderer crashed: ${JSON.stringify(details)}`);
  });

  try {
    await win.loadURL(url);
    await sleep(600);

    // 1. Check enumerated camera devices
    const devicesCount = await win.webContents.executeJavaScript(`
      (async () => {
        const list = await navigator.mediaDevices.enumerateDevices();
        return list.filter(d => d.kind === 'videoinput').length;
      })()
    `);
    if (devicesCount < 1) {
      throw new Error(`Expected >=1 videoinput device, got ${devicesCount}`);
    }

    // 2. Click the real "Connect" camera button
    const clickedConnect = await win.webContents.executeJavaScript(`
      (() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const btn = btns.find(b => b.textContent && b.textContent.trim() === 'Connect');
        if (!btn) return false;
        btn.click();
        return true;
      })()
    `);
    if (!clickedConnect) throw new Error('Could not find Connect camera button');

    // 3. Wait up to 15s for Camera On + live MediaPipe FPS > 0
    let snap = null;
    const startMs = Date.now();
    while (Date.now() - startMs < 15000) {
      await sleep(400);
      snap = await win.webContents.executeJavaScript(`
        (() => {
          const vid = document.querySelector('video.camera-video');
          const track = vid && vid.srcObject ? vid.srcObject.getVideoTracks()[0] : null;
          const fpsEl = document.querySelector('.section-title-group .subtle-meta');
          const errEl = document.querySelector('.camera-note.error');
          const gestureEl = document.querySelector('.camera-gesture-pill');
          const stopBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent && b.textContent.trim() === 'Stop');
          return {
            hasStopBtn: Boolean(stopBtn),
            videoWidth: vid ? vid.videoWidth : 0,
            videoHeight: vid ? vid.videoHeight : 0,
            readyState: vid ? vid.readyState : 0,
            trackState: track ? track.readyState : null,
            fpsText: fpsEl ? fpsEl.textContent.trim() : null,
            gestureText: gestureEl ? gestureEl.textContent.trim() : null,
            errorText: errEl ? errEl.textContent.trim() : null,
          };
        })()
      `);
      if (snap.errorText) {
        throw new Error(`Camera UI reported error: ${snap.errorText}`);
      }
      const fpsNum = snap.fpsText ? parseInt(snap.fpsText, 10) : 0;
      if (snap.hasStopBtn && snap.videoWidth > 0 && fpsNum > 0) {
        // Wait 1.5s of sustained real-time inference to measure true steady-state FPS
        await sleep(1500);
        snap = await win.webContents.executeJavaScript(`
          (() => {
            const vid = document.querySelector('video.camera-video');
            const track = vid && vid.srcObject ? vid.srcObject.getVideoTracks()[0] : null;
            const fpsEl = document.querySelector('.section-title-group .subtle-meta');
            const errEl = document.querySelector('.camera-note.error');
            const gestureEl = document.querySelector('.camera-gesture-pill');
            const stopBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent && b.textContent.trim() === 'Stop');
            return {
              hasStopBtn: Boolean(stopBtn),
              videoWidth: vid ? vid.videoWidth : 0,
              videoHeight: vid ? vid.videoHeight : 0,
              readyState: vid ? vid.readyState : 0,
              trackState: track ? track.readyState : null,
              fpsText: fpsEl ? fpsEl.textContent.trim() : null,
              gestureText: gestureEl ? gestureEl.textContent.trim() : null,
              errorText: errEl ? errEl.textContent.trim() : null,
            };
          })()
        `);
        break;
      }
    }

    const fps1 = snap && snap.fpsText ? parseInt(snap.fpsText, 10) : 0;
    if (!snap || !snap.hasStopBtn || snap.videoWidth === 0 || snap.trackState !== 'live' || fps1 <= 0) {
      throw new Error(`Camera/MediaPipe did not reach live inference state: ${JSON.stringify(snap)}`);
    }

    // 4. Test Lock toggle, Mirror toggle, Stop (clean track release), and Reconnect
    const stopAndReconnect = await win.webContents.executeJavaScript(`
      (async () => {
        const findBtn = (txt) => Array.from(document.querySelectorAll('button')).find(b => b.textContent && b.textContent.trim() === txt);
        const lockBtn = findBtn('Live');
        if (lockBtn) lockBtn.click();
        await new Promise(r => setTimeout(r, 150));
        const lockedActive = Boolean(findBtn('Locked'));
        const mirrorBtn = findBtn('Mirror');
        if (mirrorBtn) mirrorBtn.click();
        await new Promise(r => setTimeout(r, 100));

        const stopBtn = findBtn('Stop');
        if (!stopBtn) return { ok: false, reason: 'Stop button missing' };
        stopBtn.click();
        await new Promise(r => setTimeout(r, 250));

        const vidAfterStop = document.querySelector('video.camera-video');
        const cleanedUp = !vidAfterStop || vidAfterStop.srcObject === null;

        const reconnectBtn = findBtn('Connect');
        if (!reconnectBtn) return { ok: false, reason: 'Connect button missing after stop' };
        reconnectBtn.click();
        return { ok: true, lockedActive, cleanedUp };
      })()
    `);
    if (!stopAndReconnect.ok || !stopAndReconnect.lockedActive || !stopAndReconnect.cleanedUp) {
      throw new Error(`Lock/Stop/Reconnect check failed: ${JSON.stringify(stopAndReconnect)}`);
    }

    // 5. Wait for live reconnect to resume inference cleanly
    let snap2 = null;
    const t2 = Date.now();
    while (Date.now() - t2 < 10000) {
      await sleep(350);
      snap2 = await win.webContents.executeJavaScript(`
        (() => {
          const vid = document.querySelector('video.camera-video');
          const track = vid && vid.srcObject ? vid.srcObject.getVideoTracks()[0] : null;
          const fpsEl = document.querySelector('.section-title-group .subtle-meta');
          const stopBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent && b.textContent.trim() === 'Stop');
          return {
            hasStopBtn: Boolean(stopBtn),
            videoWidth: vid ? vid.videoWidth : 0,
            trackState: track ? track.readyState : null,
            fpsText: fpsEl ? fpsEl.textContent.trim() : null,
          };
        })()
      `);
      const fps2 = snap2.fpsText ? parseInt(snap2.fpsText, 10) : 0;
      if (snap2.hasStopBtn && snap2.videoWidth > 0 && snap2.trackState === 'live' && fps2 > 0) {
        break;
      }
    }

    const fps2 = snap2 && snap2.fpsText ? parseInt(snap2.fpsText, 10) : 0;
    if (!snap2 || !snap2.hasStopBtn || snap2.trackState !== 'live' || fps2 <= 0) {
      throw new Error(`Reconnect failed to resume live inference: ${JSON.stringify(snap2)}`);
    }

    if (consoleErrors.length > 0) {
      throw new Error(`Console errors occurred during E2E camera run: ${consoleErrors.join(' | ')}`);
    }

    console.log(
      JSON.stringify(
        {
          status: 'PASS',
          devicesCount,
          resolution: `${snap.videoWidth}x${snap.videoHeight}`,
          initialFps: snap.fpsText,
          gestureState: snap.gestureText,
          lockToggleWorked: stopAndReconnect.lockedActive,
          stopCleanedTracks: stopAndReconnect.cleanedUp,
          reconnectFps: snap2.fpsText,
          consoleErrorCount: 0,
        },
        null,
        2
      )
    );

    win.destroy();
    server.close();
    app.exit(0);
  } catch (err) {
    console.error('CAMERA_E2E_FAILED:', err);
    if (consoleErrors.length) console.error('CONSOLE_ERRORS:', consoleErrors);
    win.destroy();
    server.close();
    app.exit(1);
  }
});
