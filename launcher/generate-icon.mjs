import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outIcoPath = path.join(__dirname, 'tokpulse.ico');

// CRC32 table for valid PNG chunks
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq > 0 ? ((px - x1) * dx + (py - y1) * dy) / lenSq : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = x1 + t * dx;
  const cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Render an anti-aliased squircle sapphire-to-sky gradient icon with glowing white pulse waveform.
 */
function renderIconRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  const margin = size * 0.06;
  const half = size * 0.5;
  const boxHalf = half - margin;
  const cornerR = size * 0.24;

  // Normalized pulse polyline points (0..1)
  const pts = [
    [0.18, 0.56],
    [0.31, 0.56],
    [0.40, 0.30],
    [0.52, 0.72],
    [0.63, 0.44],
    [0.71, 0.56],
    [0.82, 0.56],
  ].map(([x, y]) => [x * size, y * size]);

  const strokeHalf = Math.max(1.0, size * 0.044);
  const glowHalf = Math.max(2.0, size * 0.11);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;

      // Signed distance to rounded rectangle
      const qx = Math.abs(px - half) - (boxHalf - cornerR);
      const qy = Math.abs(py - half) - (boxHalf - cornerR);
      const sdf = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - cornerR;

      const bgAlpha = clamp(0.5 - sdf, 0, 1);
      if (bgAlpha <= 0) continue;

      // Diagonal rich gradient: Royal Sapphire (#2563EB) -> Sky (#0EA5E9) -> Cyan (#06B6D4)
      const u = clamp((px + py) / (2 * size), 0, 1);
      let r, g, b;
      if (u < 0.55) {
        const t = u / 0.55;
        r = lerp(37, 14, t);
        g = lerp(99, 165, t);
        b = lerp(235, 233, t);
      } else {
        const t = (u - 0.55) / 0.45;
        r = lerp(14, 6, t);
        g = lerp(165, 182, t);
        b = lerp(233, 212, t);
      }

      // Subtle glossy upper-left specular sheen
      const sheenDist = Math.hypot((px - size * 0.3) / size, (py - size * 0.22) / size);
      const sheen = Math.max(0, 1 - sheenDist * 1.9) * 0.24;
      r = lerp(r, 255, sheen);
      g = lerp(g, 255, sheen);
      b = lerp(b, 255, sheen);

      // Distance to pulse waveform segments
      let minD = Infinity;
      for (let i = 0; i < pts.length - 1; i++) {
        const d = distToSegment(px, py, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
        if (d < minD) minD = d;
      }

      // Soft ambient glow behind waveform
      const glow = clamp(1 - minD / glowHalf, 0, 1);
      if (glow > 0) {
        const gAmt = glow * glow * 0.34;
        r = lerp(r, 240, gAmt);
        g = lerp(g, 252, gAmt);
        b = lerp(b, 255, gAmt);
      }

      // Crisp white waveform stroke
      const lineAlpha = clamp(strokeHalf + 0.65 - minD, 0, 1);
      r = lerp(r, 255, lineAlpha);
      g = lerp(g, 255, lineAlpha);
      b = lerp(b, 255, lineAlpha);

      // Subtle inner rim highlight
      const rim = clamp(1 - Math.abs(sdf + 1.2) / 1.4, 0, 1) * 0.22;
      r = lerp(r, 255, rim);
      g = lerp(g, 255, rim);
      b = lerp(b, 255, rim);

      const idx = (y * size + x) * 4;
      buf[idx] = Math.round(clamp(r, 0, 255));
      buf[idx + 1] = Math.round(clamp(g, 0, 255));
      buf[idx + 2] = Math.round(clamp(b, 0, 255));
      buf[idx + 3] = Math.round(bgAlpha * 255);
    }
  }
  return buf;
}

function buildIco(sizes) {
  const pngs = sizes.map((sz) => ({
    size: sz,
    data: encodePngRgba(sz, sz, renderIconRgba(sz)),
  }));

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(pngs.length, 4);

  const dirEntries = [];
  let offset = 6 + pngs.length * 16;

  for (const item of pngs) {
    const entry = Buffer.alloc(16);
    entry[0] = item.size >= 256 ? 0 : item.size;
    entry[1] = item.size >= 256 ? 0 : item.size;
    entry[2] = 0; // palette
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(item.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += item.data.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngs.map((p) => p.data)]);
}

const ico = buildIco([256, 64, 48, 32, 16]);
fs.writeFileSync(outIcoPath, ico);
console.log(`Generated ${outIcoPath} (${ico.length} bytes)`);
