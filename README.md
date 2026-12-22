# Holo

A standalone Windows desktop **Voice-to-3D Modeling & Hand-Tracked Hologram Studio** built with **Electron**, **React + TypeScript**, **Three.js**, **MediaPipe `GestureRecognizer`**, **Blender 5.2**, and local **Ollama**.

## Features
- **Voice-to-3D Creation & Editing (Local AI + Blender)**: Click the mic (or type) to describe a 3D model, generate multi-part PBR `.glb` assemblies locally with **Ollama (`qwen3.5-4b-fast:latest`) + headless Blender 5.2**, and iteratively tweak them with **Edit** mode (`"add a gold mounting ring"`).
- **Real-Time Hand Tracking** (MediaPipe `GestureRecognizer`, local GPU/CPU):
  - **Closed Fist & Move** → Grab & move model (left / right / up / down)
  - **Open Hand Push / Pull** → Smooth depth zoom in / out
  - **1-Hand Pinch** → Rotate whole model (or move a single selected part in **Part** mode)
  - **Spread Both Hands** → Explode into separate parts / reassemble
  - **2-Hand Pinch** → Fine scale & roll
  - **Index Point** → Aim cursor & hold to select a part
  - **Peace Sign (hold)** → Toggle Transparent ↔ Colored
  - **3 Fingers (hold)** → Toggle Whole ↔ Part mode
  - **Horns / ILY (hold)** → Solo / Un-Solo selected part
- **Separate Parts Inspector**: Global and per-part **Transparent (Glass)** / **Colored (Solid PBR)** modes, custom colors, visibility, solo isolation, connected-component auto-splitting for multi-body STLs, and X/Y/Z section slicing.
- **Native 2nd Monitor Display**: One-click fullscreen pure-black `#000000` display synced at 60 Hz over `BroadcastChannel`, with hover-only Mirror, Flip, and Fullscreen controls.
- **Universal 3D Import / Export**: Drag & drop `.glb`, `.gltf`, `.obj`, `.stl`, `.fbx`, or `.3mf`, or drop a file directly onto the desktop shortcut. Export models as `.glb` via the native Save dialog.

## Tech Stack
- **Desktop Shell**: Electron (serves `dist/` locally on `127.0.0.1`, manages camera/mic permissions, native 2nd monitor display, and Python/Blender IPC)
- **UI**: React 19, TypeScript, Vite, Newsreader & Google Sans
- **3D Engine**: Three.js (`RoomEnvironment`, ACES Filmic, `EdgesGeometry`)
- **Hand Vision**: `@mediapipe/tasks-vision` (`gesture_recognizer.task` float16 + One-Euro adaptive filter + 3D world-landmark angles)
- **Local 3D Generation**: Ollama (`qwen3.5-4b-fast:latest`) + `scripts/holo_cad_lib.py` + headless Blender 5.2

## Quick Start
1. Ensure **Node.js**, **Python 3**, **Blender 5.2**, and **Ollama** (`ollama pull qwen3.5-4b-fast` or another local coder model) are installed.
2. Install dependencies (automatically sets up local MediaPipe WASM & `gesture_recognizer.task`):
   ```bash
   npm install
   ```
3. Build & launch the standalone desktop app:
   ```bash
   npm run app
   ```
   Or double-click `Launch Holo Workbench.bat` on Windows.

## Tests
```bash
npm run test:logic
npm run build
```
