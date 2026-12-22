import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const wasmSrc = path.join(projectRoot, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm');
const publicMediaPipeDir = path.join(projectRoot, 'public', 'mediapipe');
const wasmDest = path.join(publicMediaPipeDir, 'wasm');
const oldLandmarkerPath = path.join(publicMediaPipeDir, 'hand_landmarker.task');
const modelDest = path.join(publicMediaPipeDir, 'gesture_recognizer.task');
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task';

async function main() {
  fs.mkdirSync(wasmDest, { recursive: true });

  // Clean up obsolete hand_landmarker.task and unused ~36 MB mask_tracker_wasm_* files
  if (fs.existsSync(oldLandmarkerPath)) {
    fs.unlinkSync(oldLandmarkerPath);
    console.log('[setup-mediapipe] Removed legacy hand_landmarker.task');
  }
  for (const existing of fs.readdirSync(wasmDest)) {
    if (existing.startsWith('mask_tracker_')) {
      fs.unlinkSync(path.join(wasmDest, existing));
    }
  }

  // Copy ONLY vision_wasm_* assets needed by GestureRecognizer
  if (fs.existsSync(wasmSrc)) {
    const entries = fs.readdirSync(wasmSrc);
    let copied = 0;
    for (const entry of entries) {
      if (!entry.startsWith('vision_wasm_')) continue;
      const srcPath = path.join(wasmSrc, entry);
      const dstPath = path.join(wasmDest, entry);
      if (fs.statSync(srcPath).isFile()) {
        fs.copyFileSync(srcPath, dstPath);
        copied++;
      }
    }
    console.log(`[setup-mediapipe] Copied ${copied} vision WASM asset(s) to public/mediapipe/wasm`);
  } else {
    console.warn(`[setup-mediapipe] Warning: WASM source directory not found at ${wasmSrc}`);
  }

  const MIN_MODEL_BYTES = 5 * 1024 * 1024;
  if (fs.existsSync(modelDest) && fs.statSync(modelDest).size > MIN_MODEL_BYTES) {
    const sizeMB = (fs.statSync(modelDest).size / (1024 * 1024)).toFixed(2);
    console.log(`[setup-mediapipe] gesture_recognizer.task already present (${sizeMB} MB)`);
    return;
  }

  console.log('[setup-mediapipe] Downloading gesture_recognizer.task (float16)...');
  const res = await fetch(MODEL_URL);
  if (!res.ok) {
    throw new Error(`Failed to download gesture_recognizer.task: HTTP ${res.status}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length <= MIN_MODEL_BYTES) {
    throw new Error(`Downloaded gesture_recognizer.task unexpectedly small (${buffer.length} bytes)`);
  }
  fs.writeFileSync(modelDest, buffer);
  console.log(
    `[setup-mediapipe] Saved gesture_recognizer.task (${(buffer.length / (1024 * 1024)).toFixed(2)} MB)`
  );
}

main().catch((err) => {
  console.error('[setup-mediapipe] Error:', err);
  process.exit(1);
});
