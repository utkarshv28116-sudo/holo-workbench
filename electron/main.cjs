const { app, BrowserWindow, dialog, ipcMain, screen, session } = require('electron');
const { execFile } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.woff2': 'font/woff2',
};

const SUPPORTED_MODEL_EXTS = new Set(['.glb', '.gltf', '.obj', '.stl', '.fbx', '.3mf']);

let mainWindow = null;
let displayWindow = null;
let staticServer = null;
let baseUrl = '';
let pendingModelFilePath = null;

for (const arg of process.argv.slice(1)) {
  if (!arg || arg.startsWith('-')) continue;
  const ext = path.extname(arg).toLowerCase();
  if (SUPPORTED_MODEL_EXTS.has(ext) && fs.existsSync(arg)) {
    pendingModelFilePath = path.resolve(arg);
    break;
  }
}

function startStaticServer(distDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const parsed = new URL(req.url || '/', 'http://127.0.0.1');
        let relPath = decodeURIComponent(parsed.pathname);
        if (relPath === '/' || !relPath) relPath = '/index.html';

        const fullPath = path.resolve(distDir, '.' + relPath);
        if (!fullPath.startsWith(distDir)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }

        let target = fullPath;
        if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
          target = path.join(distDir, 'index.html');
        }

        const ext = path.extname(target).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        const stat = fs.statSync(target);

        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Length': stat.size,
          'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
        });

        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(target).pipe(res);
      } catch (err) {
        res.writeHead(500);
        res.end('Internal server error');
      }
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function setupPermissions() {
  const allowed = new Set([
    'media',
    'audioCapture',
    'microphone',
    'mediaKeySystem',
    'fullscreen',
    'window-management',
  ]);
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(allowed.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    return allowed.has(permission);
  });
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    title: 'Holo',
    icon: path.join(__dirname, 'holo.ico'),
    backgroundColor: '#111110',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.loadURL(baseUrl);

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (displayWindow && !displayWindow.isDestroyed()) {
      displayWindow.close();
    }
  });
}

function openDisplayMonitor() {
  if (displayWindow && !displayWindow.isDestroyed()) {
    displayWindow.focus();
    return { opened: true, placedOnSecondary: screen.getAllDisplays().length > 1 };
  }

  const primary = screen.getPrimaryDisplay();
  const displays = screen.getAllDisplays();
  const secondary = displays.find((d) => d.id !== primary.id);

  if (secondary) {
    displayWindow = new BrowserWindow({
      x: secondary.bounds.x,
      y: secondary.bounds.y,
      width: secondary.bounds.width,
      height: secondary.bounds.height,
      fullscreen: true,
      title: 'Holo Display',
      icon: path.join(__dirname, 'holo.ico'),
      backgroundColor: '#000000',
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
  } else {
    displayWindow = new BrowserWindow({
      width: 1180,
      height: 720,
      title: 'Holo Display',
      icon: path.join(__dirname, 'holo.ico'),
      backgroundColor: '#000000',
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
  }

  displayWindow.loadURL(`${baseUrl}/?mode=display`);
  displayWindow.on('closed', () => {
    displayWindow = null;
  });

  return { opened: true, placedOnSecondary: Boolean(secondary) };
}

ipcMain.handle('holo:open-display', () => openDisplayMonitor());
ipcMain.handle('holo:close-display', () => {
  if (displayWindow && !displayWindow.isDestroyed()) {
    displayWindow.close();
  }
  return { closed: true };
});
ipcMain.handle('holo:get-monitors', () => {
  const displays = screen.getAllDisplays();
  return {
    count: displays.length,
    hasSecondary: displays.length > 1,
  };
});
function getPythonBin() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python314', 'python.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python313', 'python.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python312', 'python.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python311', 'python.exe'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return 'py';
}

function slugifyPrompt(prompt) {
  const clean = String(prompt || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
  return clean || `model_${Date.now()}`;
}

ipcMain.handle('holo:get-initial-file', () => {
  if (!pendingModelFilePath || !fs.existsSync(pendingModelFilePath)) {
    return null;
  }
  const target = pendingModelFilePath;
  pendingModelFilePath = null;
  const buf = fs.readFileSync(target);
  return {
    fileName: path.basename(target),
    data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
  };
});

ipcMain.handle('holo:list-ollama-models', async () => {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2000);
    const resp = await fetch('http://127.0.0.1:11434/api/tags', { signal: ctrl.signal });
    clearTimeout(timer);
    if (!resp.ok) return { running: false, models: [], recommended: 'qwen2.5-coder:3b' };
    const json = await resp.json();
    const rawNames = (json.models || []).map((m) => m.name).filter(Boolean);
    const preferredOrder = [
      'qwen3.5-4b-fast:latest',
      'qwen3.5:4b',
      'qwen2.5:7b',
      'qwen3.5:2b',
      'qwen2.5-coder:3b',
      'qwen3:1.7b',
      'qwen2.5:3b',
      'llama3.2:latest',
    ];
    rawNames.sort((a, b) => {
      const ia = preferredOrder.indexOf(a);
      const ib = preferredOrder.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });
    return {
      running: true,
      models: rawNames,
      recommended: rawNames[0] || 'qwen3.5-4b-fast:latest',
    };
  } catch {
    return { running: false, models: [], recommended: 'qwen3.5-4b-fast:latest' };
  }
});

ipcMain.handle('holo:transcribe-wav', async (_event, wavBytes) => {
  const tmpWav = path.join(os.tmpdir(), `holo_voice_${Date.now()}.wav`);
  try {
    fs.writeFileSync(tmpWav, Buffer.from(wavBytes));
    const scriptPath = path.resolve(__dirname, '..', 'scripts', 'voice_to_text.py');
    const pyBin = getPythonBin();
    return await new Promise((resolve) => {
      execFile(pyBin, [scriptPath, '--wav', tmpWav], { timeout: 30000 }, (err, stdout, stderr) => {
        try { fs.unlinkSync(tmpWav); } catch {}
        const txt = String(stdout || '').trim();
        try {
          const parsed = JSON.parse(txt.split(/\r?\n/).pop() || '{}');
          resolve(parsed);
        } catch {
          resolve({ ok: false, error: (stderr || (err && err.message) || 'Transcription failed').trim() });
        }
      });
    });
  } catch (e) {
    try { fs.unlinkSync(tmpWav); } catch {}
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
});

ipcMain.handle('holo:generate-3d', async (_event, payload) => {
  const prompt = String(payload?.prompt || '').trim();
  const model = String(payload?.model || 'qwen3.5-4b-fast:latest').trim();
  const editCurrentScript = typeof payload?.editCurrentScript === 'string' ? payload.editCurrentScript : '';
  if (!prompt) return { ok: false, error: 'Prompt is empty.' };

  const genDir = path.resolve(__dirname, '..', 'models', 'generated');
  fs.mkdirSync(genDir, { recursive: true });
  const slug = slugifyPrompt(prompt);
  const stamp = Date.now().toString(36);
  const outGlb = path.join(genDir, `${slug}_${stamp}.glb`);
  const outPy = path.join(genDir, `${slug}_${stamp}.py`);
  let prevPyPath = '';

  if (editCurrentScript.trim()) {
    prevPyPath = path.join(os.tmpdir(), `holo_prev_${stamp}.py`);
    fs.writeFileSync(prevPyPath, editCurrentScript, 'utf-8');
  }

  const scriptPath = path.resolve(__dirname, '..', 'scripts', 'generate_model.py');
  const pyBin = getPythonBin();
  const args = [scriptPath, '--prompt', prompt, '--out', outGlb, '--model', model, '--save-script', outPy];
  if (prevPyPath) {
    args.push('--prev-script', prevPyPath);
  }

  return await new Promise((resolve) => {
    execFile(pyBin, args, { timeout: 180000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (prevPyPath) {
        try { fs.unlinkSync(prevPyPath); } catch {}
      }
      const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
      let parsed = null;
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          parsed = JSON.parse(lines[i]);
          break;
        } catch {}
      }
      if (!parsed || !parsed.ok || !fs.existsSync(outGlb)) {
        resolve({
          ok: false,
          error: (parsed && parsed.error) || String(stderr || (err && err.message) || '3D generation failed.').trim(),
        });
        return;
      }
      const buf = fs.readFileSync(outGlb);
      const scriptText = fs.existsSync(outPy) ? fs.readFileSync(outPy, 'utf-8') : '';
      resolve({
        ok: true,
        fileName: path.basename(outGlb),
        data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
        script: scriptText,
        partCount: parsed.partCount || 1,
        modelUsed: parsed.modelUsed || model,
        retried: Boolean(parsed.retried),
      });
    });
  });
});

ipcMain.handle('holo:save-export', async (_event, payload) => {
  try {
    const defaultName = String(payload?.defaultName || 'holo_model.glb');
    const result = await dialog.showSaveDialog(mainWindow || undefined, {
      title: 'Export 3D Model',
      defaultPath: path.join(app.getPath('desktop'), defaultName),
      filters: [{ name: 'GLB 3D Model', extensions: ['glb'] }],
    });
    if (result.canceled || !result.filePath) {
      return { saved: false };
    }
    fs.writeFileSync(result.filePath, Buffer.from(payload.data));
    return { saved: true, path: result.filePath };
  } catch (e) {
    return { saved: false, error: e instanceof Error ? e.message : String(e) };
  }
});

app.whenReady().then(async () => {
  setupPermissions();

  if (process.env.ELECTRON_DEV_URL) {
    baseUrl = process.env.ELECTRON_DEV_URL.replace(/\/$/, '');
  } else {
    const distDir = path.resolve(__dirname, '..', 'dist');
    const started = await startStaticServer(distDir);
    staticServer = started.server;
    baseUrl = started.url;
  }

  console.log(`[Holo Desktop] Serving UI at ${baseUrl}`);
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (staticServer) {
    staticServer.close();
    staticServer = null;
  }
});
