import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const outPath = path.resolve(__dirname, '..', 'electron', 'holo.ico');

// Minimalist 256x256 PNG encoder (zero external dependencies)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createPng256() {
  const W = 256;
  const H = 256;
  const raw = Buffer.alloc((W * 4 + 1) * H);

  const cx = W / 2;
  const cy = H / 2;
  const cornerR = 54;
  const margin = 10;

  const setPixel = (x, y, r, g, b, a) => {
    const idx = y * (W * 4 + 1) + 1 + x * 4;
    raw[idx] = Math.max(0, Math.min(255, Math.round(r)));
    raw[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
    raw[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
    raw[idx + 3] = Math.max(0, Math.min(255, Math.round(a)));
  };

  for (let y = 0; y < H; y++) {
    raw[y * (W * 4 + 1)] = 0; // Filter type None
    for (let x = 0; x < W; x++) {
      // Rounded-square SDF for sleek Windows app icon
      const dx = Math.abs(x + 0.5 - cx) - (W / 2 - margin - cornerR);
      const dy = Math.abs(y + 0.5 - cy) - (H / 2 - margin - cornerR);
      const sdf =
        Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - cornerR;

      if (sdf > 1.2) {
        setPixel(x, y, 0, 0, 0, 0);
        continue;
      }

      const edgeAlpha = sdf > -0.5 ? Math.max(0, Math.min(1, (1.0 - sdf) / 1.5)) : 1;

      // Warm obsidian base (#141413) with subtle radial depth
      const rDist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      let r = 20 + Math.max(0, (1 - rDist / 140) * 10);
      let g = 20 + Math.max(0, (1 - rDist / 140) * 10);
      let b = 19 + Math.max(0, (1 - rDist / 140) * 12);

      // Subtle hairline outer border
      if (sdf > -3.2 && sdf < -0.4) {
        r += 26;
        g += 26;
        b += 24;
      }

      // Crisp geometric concentric holographic rings (outer ivory ring + tilted inner ellipse + luminous core dot)
      const outerRing = Math.abs(rDist - 74);
      if (outerRing < 5.5) {
        const k = Math.max(0, 1 - outerRing / 5.5);
        r = r * (1 - k) + 244 * k;
        g = g * (1 - k) + 243 * k;
        b = b * (1 - k) + 238 * k;
      }

      // Inner translucent ice ring (elliptical perspective)
      const ex = (x + 0.5 - cx) * 0.88 + (y + 0.5 - cy) * 0.48;
      const ey = -(x + 0.5 - cx) * 0.48 + (y + 0.5 - cy) * 0.88;
      const eDist = Math.hypot(ex / 52, ey / 26);
      const ellipseBand = Math.abs(eDist - 1.0) * 34;
      if (ellipseBand < 4.5) {
        const k = Math.max(0, 1 - ellipseBand / 4.5) * 0.85;
        r = r * (1 - k) + 125 * k;
        g = g * (1 - k) + 211 * k;
        b = b * (1 - k) + 252 * k;
      }

      // Luminous core sphere
      if (rDist < 19) {
        const k = Math.max(0, 1 - rDist / 19);
        const core = Math.pow(k, 0.55);
        r = r * (1 - core) + 244 * core;
        g = g * (1 - core) + 246 * core;
        b = b * (1 - core) + 250 * core;
      }

      setPixel(x, y, r, g, b, edgeAlpha * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function wrapPngAsIco(pngBuf) {
  // ICONDIR (6 bytes) + ICONDIRENTRY (16 bytes) + PNG payload
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(1, 4); // count = 1
  header[6] = 0; // width 0 = 256px
  header[7] = 0; // height 0 = 256px
  header[8] = 0; // color palette
  header[9] = 0; // reserved
  header.writeUInt16LE(1, 10); // color planes
  header.writeUInt16LE(32, 12); // bpp
  header.writeUInt32LE(pngBuf.length, 14); // image size
  header.writeUInt32LE(22, 18); // offset to image data
  return Buffer.concat([header, pngBuf]);
}

const png = createPng256();
const ico = wrapPngAsIco(png);
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, ico);
console.log(`[make-icon] Generated ${outPath} (${ico.length} bytes)`);
