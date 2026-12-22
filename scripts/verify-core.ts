import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Category, NormalizedLandmark } from '@mediapipe/tasks-vision';
import { OneEuroFilter } from '../src/utils/oneEuroFilter';
import { sliceGeometryIntoLayers, splitConnectedComponents } from '../src/utils/meshSplitter';
import { PrecisionHandTracker } from '../src/tracking/handTracker';
import type { TrackingSettings } from '../src/types/workbench';

type SyntheticPose =
  | 'open'
  | 'pinch'
  | 'two-finger-pinch'
  | 'point'
  | 'fist'
  | 'fist-thumb-up'
  | 'peace'
  | 'three-finger'
  | 'horns';

function writeAsciiStl(geometry: THREE.BufferGeometry, outPath: string, solidName = 'assembly') {
  const nonIdx = geometry.index ? geometry.toNonIndexed() : geometry;
  const pos = nonIdx.getAttribute('position');
  const lines: string[] = [`solid ${solidName}`];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const n = new THREE.Vector3();

  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    ab.subVectors(b, a);
    ac.subVectors(c, a);
    n.crossVectors(ab, ac).normalize();
    lines.push(`  facet normal ${n.x.toFixed(5)} ${n.y.toFixed(5)} ${n.z.toFixed(5)}`);
    lines.push('    outer loop');
    lines.push(`      vertex ${a.x.toFixed(5)} ${a.y.toFixed(5)} ${a.z.toFixed(5)}`);
    lines.push(`      vertex ${b.x.toFixed(5)} ${b.y.toFixed(5)} ${b.z.toFixed(5)}`);
    lines.push(`      vertex ${c.x.toFixed(5)} ${c.y.toFixed(5)} ${c.z.toFixed(5)}`);
    lines.push('    endloop');
    lines.push('  endfacet');
  }
  lines.push(`endsolid ${solidName}`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
}

function makeSyntheticHand(
  cx: number,
  cy: number,
  pose: SyntheticPose,
  scale = 1.0
): NormalizedLandmark[] {
  const s = scale;
  const lm: NormalizedLandmark[] = Array.from({ length: 21 }, () => ({
    x: cx,
    y: cy,
    z: 0,
    visibility: 1,
  }));

  // Palm reference: wrist (0) -> middle MCP (9), scaled by `s` to simulate depth push-in / pull-back
  lm[0] = { x: cx, y: cy + 0.14 * s, z: 0, visibility: 1 };
  lm[3] = { x: cx - 0.08 * s, y: cy + 0.02 * s, z: 0, visibility: 1 };
  lm[5] = { x: cx - 0.04 * s, y: cy, z: 0, visibility: 1 };
  lm[9] = { x: cx, y: cy, z: 0, visibility: 1 };
  lm[13] = { x: cx + 0.04 * s, y: cy, z: 0, visibility: 1 };
  lm[17] = { x: cx + 0.08 * s, y: cy + 0.02 * s, z: 0, visibility: 1 };

  // PIP joints
  lm[6] = { x: cx - 0.04 * s, y: cy - 0.05 * s, z: 0, visibility: 1 };
  lm[10] = { x: cx, y: cy - 0.05 * s, z: 0, visibility: 1 };
  lm[14] = { x: cx + 0.04 * s, y: cy - 0.05 * s, z: 0, visibility: 1 };
  lm[18] = { x: cx + 0.08 * s, y: cy - 0.03 * s, z: 0, visibility: 1 };

  // Default open tips (straight along MCP->PIP direction so 3D straightness cos ~ 1.0)
  lm[4] = { x: cx - 0.11 * s, y: cy - 0.02 * s, z: 0, visibility: 1 };
  lm[8] = { x: cx - 0.04 * s, y: cy - 0.13 * s, z: 0, visibility: 1 };
  lm[12] = { x: cx, y: cy - 0.14 * s, z: 0, visibility: 1 };
  lm[16] = { x: cx + 0.04 * s, y: cy - 0.13 * s, z: 0, visibility: 1 };
  lm[20] = { x: cx + 0.08 * s, y: cy - 0.11 * s, z: 0, visibility: 1 };

  const curl = (tipIdx: number, xOff: number) => {
    lm[tipIdx] = { x: cx + xOff * s, y: cy + 0.02 * s, z: 0, visibility: 1 };
  };

  if (pose === 'pinch') {
    lm[4] = { x: cx - 0.02 * s, y: cy - 0.07 * s, z: 0, visibility: 1 };
    lm[8] = { x: cx - 0.015 * s, y: cy - 0.07 * s, z: 0, visibility: 1 };
    lm[12] = { x: cx + 0.05 * s, y: cy - 0.13 * s, z: 0, visibility: 1 };
  } else if (pose === 'two-finger-pinch') {
    lm[4] = { x: cx - 0.02 * s, y: cy - 0.07 * s, z: 0, visibility: 1 };
    lm[8] = { x: cx - 0.015 * s, y: cy - 0.07 * s, z: 0, visibility: 1 };
    lm[12] = { x: cx - 0.01 * s, y: cy - 0.075 * s, z: 0, visibility: 1 };
  } else if (pose === 'point') {
    lm[4] = { x: cx - 0.11 * s, y: cy + 0.01 * s, z: 0, visibility: 1 };
    lm[8] = { x: cx - 0.04 * s, y: cy - 0.14 * s, z: 0, visibility: 1 };
    curl(12, 0);
    curl(16, 0.04);
    curl(20, 0.08);
  } else if (pose === 'fist') {
    lm[3] = { x: cx - 0.05 * s, y: cy + 0.03 * s, z: 0, visibility: 1 };
    lm[4] = { x: cx - 0.01 * s, y: cy + 0.03 * s, z: 0, visibility: 1 };
    curl(8, -0.04);
    curl(12, 0);
    curl(16, 0.04);
    curl(20, 0.08);
  } else if (pose === 'fist-thumb-up') {
    // Fist where the user's thumb naturally sticks up — MUST STILL be Grab & Move!
    lm[3] = { x: cx - 0.07 * s, y: cy - 0.03 * s, z: 0, visibility: 1 };
    lm[4] = { x: cx - 0.07 * s, y: cy - 0.11 * s, z: 0, visibility: 1 };
    curl(8, -0.04);
    curl(12, 0);
    curl(16, 0.04);
    curl(20, 0.08);
  } else if (pose === 'peace') {
    lm[4] = { x: cx - 0.08 * s, y: cy + 0.02 * s, z: 0, visibility: 1 };
    curl(16, 0.04);
    curl(20, 0.08);
  } else if (pose === 'three-finger') {
    lm[4] = { x: cx - 0.08 * s, y: cy + 0.02 * s, z: 0, visibility: 1 };
    curl(20, 0.08);
  } else if (pose === 'horns') {
    lm[4] = { x: cx - 0.08 * s, y: cy + 0.02 * s, z: 0, visibility: 1 };
    curl(12, 0);
    curl(16, 0.04);
  }

  return lm;
}

function makeCanned(categoryName: string, score = 0.9): Category[] {
  return [{ categoryName, score, index: -1, displayName: categoryName }];
}

function testOneEuroFilter() {
  const f = new OneEuroFilter(1.0, 0.05, 1.0);
  let rawSumSq = 0;
  let filtSumSq = 0;
  for (let i = 0; i < 120; i++) {
    const noise = (i % 2 === 0 ? 1 : -1) * 0.05;
    const val = 0.5 + noise;
    const out = f.filter(val, i / 60);
    if (i > 20) {
      rawSumSq += (val - 0.5) ** 2;
      filtSumSq += (out - 0.5) ** 2;
    }
  }
  assert(filtSumSq < rawSumSq * 0.15, 'Expected strong jitter suppression');

  f.reset();
  let out = 0;
  for (let i = 0; i < 40; i++) {
    out = f.filter(i < 5 ? 0 : 1, i / 60);
  }
  assert(out > 0.92, `Expected fast step convergence, got ${out}`);
  console.log('PASS: OneEuroFilter jitter suppression & step convergence');
}

function testMeshSplitterAndGenerateSampleStl() {
  const prep = (g: THREE.BufferGeometry) => {
    const ni = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(ni.attributes)) {
      if (k !== 'position') ni.deleteAttribute(k);
    }
    return ni;
  };

  const outerRing = prep(new THREE.TorusGeometry(1.1, 0.22, 16, 40));
  const coreHub = prep(new THREE.CylinderGeometry(0.45, 0.45, 0.55, 24).rotateX(Math.PI / 2));
  const frontCap = prep(
    new THREE.CylinderGeometry(0.28, 0.34, 0.16, 20).rotateX(Math.PI / 2).translate(0, 0, 0.48)
  );

  const merged = mergeGeometries([outerRing, coreHub, frontCap], false);
  assert(merged, 'Merged multi-part geometry should exist');

  const parts = splitConnectedComponents(merged, 'AssemblyPart');
  assert.equal(parts.length, 3, `Expected 3 disconnected parts, got ${parts.length}`);
  parts.forEach((p) => p.geometry.dispose());

  const outStl = process.env.SAMPLE_STL_OUT;
  if (outStl) {
    writeAsciiStl(merged, outStl, 'sample_assembly');
    console.log(`PASS: Generated 3-part test STL -> ${outStl}`);
  }

  const tall = new THREE.BoxGeometry(1, 4, 1, 1, 8, 1).toNonIndexed();
  const sliced = sliceGeometryIntoLayers(tall, 'y', 4, 'TallPart');
  assert.equal(sliced.length, 4, `Expected 4 Y-layers, got ${sliced.length}`);
  sliced.forEach((s) => s.geometry.dispose());

  merged.dispose();
  outerRing.dispose();
  coreHub.dispose();
  frontCap.dispose();
  tall.dispose();
  console.log('PASS: MeshSplitter connected-component splitting & spatial slicing');
}

function testHandGestureFSM() {
  const tracker = new PrecisionHandTracker();
  const baseSettings: TrackingSettings = {
    deviceId: '',
    sensitivity: 1.0,
    smoothing: 0.4,
    mirrorCamera: true,
    locked: false,
    showSkeleton: true,
    enablePalmExplode: true,
  };

  let t = 5000;
  const step = (dt = 42) => {
    t += dt;
    return t;
  };

  // 1. Open Hand Push-In (Zoom In) & Pull-Back (Zoom Out)
  for (let i = 0; i < 5; i++) {
    tracker.evaluateHands(
      [makeSyntheticHand(0.5, 0.5, 'open', 1.0)],
      [],
      [makeCanned('Open_Palm', 0.9)],
      step(),
      baseSettings,
      'whole',
      false
    );
  }
  let zoomInFactor = 1.0;
  let sawPushZoom = false;
  for (let i = 1; i <= 4; i++) {
    const out = tracker.evaluateHands(
      [makeSyntheticHand(0.5, 0.5, 'open', 1.0 + i * 0.14)],
      [],
      [makeCanned('Open_Palm', 0.9)],
      step(),
      baseSettings,
      'whole',
      false
    );
    if (out.status.gesture === 'depth-zoom') sawPushZoom = true;
    zoomInFactor *= out.delta.scaleMultiplier ?? 1;
  }
  assert(sawPushZoom && zoomInFactor > 1.08, `Pushing open hand toward camera should zoom in (got ${zoomInFactor})`);

  // Settle at close range, then pull hand back away from camera
  for (let i = 0; i < 5; i++) {
    tracker.evaluateHands(
      [makeSyntheticHand(0.5, 0.5, 'open', 1.56)],
      [],
      [makeCanned('Open_Palm', 0.9)],
      step(),
      baseSettings,
      'whole',
      false
    );
  }
  let zoomOutFactor = 1.0;
  let sawPullZoom = false;
  for (let i = 1; i <= 4; i++) {
    const out = tracker.evaluateHands(
      [makeSyntheticHand(0.5, 0.5, 'open', 1.56 - i * 0.14)],
      [],
      [makeCanned('Open_Palm', 0.9)],
      step(),
      baseSettings,
      'whole',
      false
    );
    if (out.status.gesture === 'depth-zoom') sawPullZoom = true;
    zoomOutFactor *= out.delta.scaleMultiplier ?? 1;
  }
  assert(sawPullZoom && zoomOutFactor < 0.92, `Pulling open hand back should zoom out (got ${zoomOutFactor})`);

  // 2. Fist Grab & Move — EVEN when thumb sticks up and neural classifier says Thumb_Up!
  tracker.resetFilters();
  tracker.evaluateHands(
    [makeSyntheticHand(0.5, 0.5, 'fist-thumb-up')],
    [],
    [makeCanned('Thumb_Up', 0.85)],
    step(),
    baseSettings,
    'whole',
    false
  );
  const fEnter = tracker.evaluateHands(
    [makeSyntheticHand(0.5, 0.5, 'fist-thumb-up')],
    [],
    [makeCanned('Thumb_Up', 0.85)],
    step(),
    baseSettings,
    'whole',
    false
  );
  assert.equal(fEnter.status.gesture, 'grab-move', 'Fist with raised thumb must ALWAYS enter grab-move');
  assert.equal(fEnter.delta.action, undefined, 'Fist must NEVER trigger a reset action');

  const fRight = tracker.evaluateHands(
    [makeSyntheticHand(0.4, 0.5, 'fist')],
    [],
    [makeCanned('Closed_Fist', 0.9)],
    step(),
    baseSettings,
    'whole',
    false
  );
  assert.equal(fRight.status.gesture, 'grab-move');
  assert((fRight.delta.panX ?? 0) > 0.05, 'Fist moving right should emit +panX');

  // Test 1-frame dropout grace (brief empty frame should hold grab-move without dropping)
  const fGrace = tracker.evaluateHands([], [], [], step(42), baseSettings, 'whole', false);
  assert.equal(fGrace.status.gesture, 'grab-move', '1-frame blink should hold active grab-move grace');

  const fUp = tracker.evaluateHands(
    [makeSyntheticHand(0.4, 0.38, 'fist')],
    [],
    [makeCanned('Closed_Fist', 0.9)],
    step(),
    baseSettings,
    'whole',
    false
  );
  assert.equal(fUp.status.gesture, 'grab-move');
  assert((fUp.delta.panY ?? 0) > 0.05, 'Fist moving up should emit +panY');

  // 3. 1-Hand Pinch Rotate (MUST work even if neural classifier reports Open_Palm!)
  tracker.resetFilters();
  const pInstant = tracker.evaluateHands(
    [makeSyntheticHand(0.5, 0.5, 'pinch')],
    [],
    [makeCanned('Open_Palm', 0.8)],
    step(),
    baseSettings,
    'whole',
    false
  );
  assert.equal(pInstant.status.gesture, 'rotate', 'Tight 2D pinch must engage even if neural says Open_Palm');
  const p3 = tracker.evaluateHands(
    [makeSyntheticHand(0.4, 0.45, 'pinch')],
    [],
    [makeCanned('Open_Palm', 0.8)],
    step(),
    baseSettings,
    'whole',
    false
  );
  assert((p3.delta.rotateYaw ?? 0) > 0 && (p3.delta.rotatePitch ?? 0) < 0);

  // 4. 2-Hand Spread Explode & Reassemble
  tracker.resetFilters();
  for (let i = 0; i < 4; i++) {
    tracker.evaluateHands(
      [makeSyntheticHand(0.38, 0.5, 'open'), makeSyntheticHand(0.62, 0.5, 'open')],
      [],
      [makeCanned('Open_Palm', 0.9), makeCanned('Open_Palm', 0.9)],
      step(),
      baseSettings,
      'whole',
      false
    );
  }
  let expTotal = 0;
  for (let i = 0; i < 3; i++) {
    const out = tracker.evaluateHands(
      [makeSyntheticHand(0.32 - i * 0.04, 0.5, 'open'), makeSyntheticHand(0.68 + i * 0.04, 0.5, 'open')],
      [],
      [makeCanned('Open_Palm', 0.9), makeCanned('Open_Palm', 0.9)],
      step(),
      baseSettings,
      'whole',
      false
    );
    assert.equal(out.status.gesture, 'explode');
    expTotal += out.delta.explodeDelta ?? 0;
  }
  assert(expTotal > 0.05, `Spreading both hands should explode (got ${expTotal})`);

  // Settle wide, then push hands inward to reassemble
  for (let i = 0; i < 6; i++) {
    tracker.evaluateHands(
      [makeSyntheticHand(0.24, 0.5, 'open'), makeSyntheticHand(0.76, 0.5, 'open')],
      [],
      [makeCanned('Open_Palm', 0.9), makeCanned('Open_Palm', 0.9)],
      step(),
      baseSettings,
      'whole',
      false
    );
  }
  let reasmTotal = 0;
  for (let i = 0; i < 5; i++) {
    const out = tracker.evaluateHands(
      [makeSyntheticHand(0.32 + i * 0.03, 0.5, 'open'), makeSyntheticHand(0.68 - i * 0.03, 0.5, 'open')],
      [],
      [makeCanned('Open_Palm', 0.9), makeCanned('Open_Palm', 0.9)],
      step(),
      baseSettings,
      'whole',
      false
    );
    assert.equal(out.status.gesture, 'explode');
    reasmTotal += out.delta.explodeDelta ?? 0;
  }
  assert(reasmTotal < -0.05, `Bringing both hands together should reassemble (got ${reasmTotal})`);

  // 5. 2-Hand Pinch Scale & Roll
  tracker.resetFilters();
  const z1 = tracker.evaluateLandmarks(
    [makeSyntheticHand(0.35, 0.5, 'pinch'), makeSyntheticHand(0.65, 0.5, 'pinch')],
    step(),
    baseSettings,
    'whole',
    false
  );
  assert.equal(z1.status.gesture, 'zoom-roll');
  const z3 = tracker.evaluateLandmarks(
    [makeSyntheticHand(0.25, 0.54, 'pinch'), makeSyntheticHand(0.75, 0.46, 'pinch')],
    step(),
    baseSettings,
    'whole',
    false
  );
  assert((z3.delta.scaleMultiplier ?? 1) > 1.01 && Math.abs(z3.delta.rotateRoll ?? 0) > 0.005);

  // 6. Index Point & Individual Part Grab
  tracker.resetFilters();
  const ptOut = tracker.evaluateHands(
    [makeSyntheticHand(0.3, 0.4, 'point')],
    [],
    [makeCanned('Pointing_Up', 0.9)],
    step(),
    baseSettings,
    'whole',
    false
  );
  assert.equal(ptOut.status.gesture, 'point');
  assert.equal(ptOut.status.cursor.visible, true);

  tracker.resetFilters();
  tracker.evaluateLandmarks([makeSyntheticHand(0.5, 0.5, 'pinch')], step(), baseSettings, 'part', true);
  tracker.evaluateLandmarks([makeSyntheticHand(0.5, 0.5, 'pinch')], step(), baseSettings, 'part', true);
  const grabMove = tracker.evaluateLandmarks([makeSyntheticHand(0.4, 0.45, 'pinch')], step(), baseSettings, 'part', true);
  assert.equal(grabMove.status.gesture, 'part-grab');
  assert(Boolean(grabMove.delta.partDragDelta));

  // 7. Discrete Hold-to-Tweak Gestures (Peace, 3-Finger, Horns)
  const verifyHold = (pose: SyntheticPose, canned: string, expectedGesture: string, expectedAction: string) => {
    tracker.resetFilters();
    t += 2000;
    let fired = 0;
    let lastG = '';
    for (let i = 0; i < 12; i++) {
      const out = tracker.evaluateHands(
        [makeSyntheticHand(0.5, 0.5, pose)],
        [],
        [makeCanned(canned, 0.9)],
        step(80),
        baseSettings,
        'whole',
        true
      );
      lastG = out.status.gesture;
      if (out.delta.action === expectedAction) fired++;
    }
    assert.equal(lastG, expectedGesture);
    assert.equal(fired, 1, `Expected ${expectedAction} to fire once, fired ${fired}`);
  };

  verifyHold('peace', 'Victory', 'peace', 'toggle-render-mode');
  verifyHold('three-finger', 'None', 'three-finger', 'toggle-interaction-mode');
  verifyHold('horns', 'ILoveYou', 'horns', 'toggle-isolate');

  // 8. Locked Mode suppresses all transforms
  tracker.resetFilters();
  const lockOut = tracker.evaluateLandmarks(
    [makeSyntheticHand(0.4, 0.4, 'fist')],
    step(),
    { ...baseSettings, locked: true },
    'whole',
    false
  );
  assert.equal(lockOut.status.gesture, 'locked');
  assert.equal(Object.keys(lockOut.delta).length, 0);

  console.log('PASS: Upgraded GestureRecognizer + 3D FSM (Push/Pull Zoom, Bulletproof Fist Move, Explode, Hold Tweaks)');
}

testOneEuroFilter();
testMeshSplitterAndGenerateSampleStl();
testHandGestureFSM();
console.log('ALL CORE LOGIC TESTS PASSED.');
