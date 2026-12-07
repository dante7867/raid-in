// Pure-JS GIF89a encoder (LZW + adaptive 256-color palette).
// Zero dependencies, works in both browser and Node.

const SEED_HEX = [
  '#080a08', '#0e120e', '#131913', '#2c3e2c', '#496b49',
  '#d8e6d8', '#768f76', '#f8b700', '#4ade80', '#ff8000',
  '#e5cc80', '#3b82f6', '#5c502c', '#6cb4ff', '#f87171',
  '#000000', '#ffffff',
  // WoW class colors
  '#c41e3a', '#ff7c0a', '#aad372', '#3fc7eb', '#00ff98',
  '#f48cba', '#fff468', '#0070dd', '#8788ee', '#c69b6d',
  '#a330c9', '#33937f',
  // WCL parse colors
  '#9d9d9d', '#1eff00', '#a335ee', '#e268a8',
];

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function rgb555(r, g, b) {
  return ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
}

/**
 * Builds a 256-entry RGB palette (Uint8Array of length 768) seeded with exact
 * theme/class/parse colors, then filled with the most frequent quantized colors
 * observed across the sampled RGBA frames.
 */
export function buildPalette(frames, seedHex = SEED_HEX) {
  const palette = new Uint8Array(256 * 3);
  const used = new Set();
  let count = 0;

  const addColor = (r, g, b) => {
    if (count >= 256) return;
    const key = (r << 16) | (g << 8) | b;
    if (used.has(key)) return;
    used.add(key);
    palette[count * 3] = r;
    palette[count * 3 + 1] = g;
    palette[count * 3 + 2] = b;
    count++;
  };

  for (const hex of seedHex) {
    const [r, g, b] = hexToRgb(hex);
    addColor(r, g, b);
  }

  // Count RGB555 bucket frequencies across frames (subsample every 2nd pixel for speed).
  const hist = new Uint32Array(32768);
  const sumR = new Uint32Array(32768);
  const sumG = new Uint32Array(32768);
  const sumB = new Uint32Array(32768);

  const step = Math.max(1, Math.floor(frames.length / 24));
  for (let fi = 0; fi < frames.length; fi += step) {
    const rgba = frames[fi].rgba;
    for (let i = 0; i < rgba.length; i += 8) {
      const r = rgba[i];
      const g = rgba[i + 1];
      const b = rgba[i + 2];
      const bucket = rgb555(r, g, b);
      hist[bucket]++;
      sumR[bucket] += r;
      sumG[bucket] += g;
      sumB[bucket] += b;
    }
  }

  const buckets = [];
  for (let i = 0; i < 32768; i++) {
    if (hist[i] > 0) buckets.push(i);
  }
  buckets.sort((a, b) => hist[b] - hist[a]);

  for (const b of buckets) {
    if (count >= 256) break;
    const n = hist[b];
    addColor(Math.round(sumR[b] / n), Math.round(sumG[b] / n), Math.round(sumB[b] / n));
  }

  return palette;
}

/**
 * Maps an RGBA buffer to 8-bit palette indices using a lazy RGB555 lookup cache.
 */
function mapFrameToIndices(rgba, palette, lut) {
  const len = rgba.length >> 2;
  const out = new Uint8Array(len);
  for (let i = 0, p = 0; i < len; i++, p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const key = rgb555(r, g, b);
    let idx = lut[key];
    if (idx === -1) {
      let best = 0;
      let bestDist = Infinity;
      for (let c = 0; c < 256; c++) {
        const dr = r - palette[c * 3];
        const dg = g - palette[c * 3 + 1];
        const db = b - palette[c * 3 + 2];
        const d = dr * dr + dg * dg + db * db;
        if (d < bestDist) {
          bestDist = d;
          best = c;
          if (d === 0) break;
        }
      }
      idx = best;
      lut[key] = idx;
    }
    out[i] = idx;
  }
  return out;
}

/**
 * LZW-compresses 8-bit palette indices into GIF sub-blocks (including minCodeSize and terminator).
 */
function lzwEncode(indices, table) {
  const minCodeSize = 8;
  const clearCode = 1 << minCodeSize; // 256
  const eoiCode = clearCode + 1;      // 257

  const chunks = [];
  const sub = new Uint8Array(256);
  let subLen = 0;
  let bitBuf = 0;
  let bitCount = 0;

  const flushSub = () => {
    if (subLen === 0) return;
    const copy = new Uint8Array(subLen + 1);
    copy[0] = subLen;
    copy.set(sub.subarray(0, subLen), 1);
    chunks.push(copy);
    subLen = 0;
  };

  const emit = (code, size) => {
    bitBuf |= code << bitCount;
    bitCount += size;
    while (bitCount >= 8) {
      sub[subLen++] = bitBuf & 0xff;
      bitBuf >>= 8;
      bitCount -= 8;
      if (subLen === 255) flushSub();
    }
  };

  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  table.fill(-1);

  emit(clearCode, codeSize);

  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const slot = (prefix << 8) | k;
    const child = table[slot];
    if (child !== -1) {
      prefix = child;
    } else {
      emit(prefix, codeSize);
      if (nextCode < 4096) {
        if (nextCode === (1 << codeSize) && codeSize < 12) codeSize++;
        table[slot] = nextCode++;
      } else {
        emit(clearCode, codeSize);
        table.fill(-1);
        codeSize = minCodeSize + 1;
        nextCode = eoiCode + 1;
      }
      prefix = k;
    }
  }

  emit(prefix, codeSize);
  emit(eoiCode, codeSize);
  if (bitCount > 0) {
    sub[subLen++] = bitBuf & 0xff;
    if (subLen === 255) flushSub();
  }
  flushSub();

  let total = 2; // minCodeSize + 0x00 terminator
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  out[0] = minCodeSize;
  let pos = 1;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  out[pos] = 0x00;
  return out;
}

/**
 * Encodes an array of `{ rgba: Uint8ClampedArray, delayMs: number }` frames
 * into a GIF89a Uint8Array. Calls `onProgress(done, total)` asynchronously so
 * the browser UI stays responsive.
 */
export async function encodeGif(width, height, frames, { loop = 0, onProgress = null } = {}) {
  if (!frames?.length) throw new Error('encodeGif requires at least one frame');

  const palette = buildPalette(frames);
  const lut = new Int16Array(32768).fill(-1);
  const lzwTable = new Int16Array(4096 * 256);

  const parts = [];

  // Header + Logical Screen Descriptor (13 bytes)
  const header = new Uint8Array(13);
  header.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]); // "GIF89a"
  header[6] = width & 0xff;
  header[7] = (width >> 8) & 0xff;
  header[8] = height & 0xff;
  header[9] = (height >> 8) & 0xff;
  header[10] = 0xf7; // Global Color Table, 8-bit color res, 256 colors
  header[11] = 0x00;
  header[12] = 0x00;
  parts.push(header);

  // Global Color Table (768 bytes)
  parts.push(palette);

  // Netscape 2.0 Application Extension (looping)
  if (loop >= 0) {
    parts.push(new Uint8Array([
      0x21, 0xff, 0x0b,
      0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30, // NETSCAPE2.0
      0x03, 0x01, loop & 0xff, (loop >> 8) & 0xff, 0x00,
    ]));
  }

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const delayCs = Math.max(2, Math.round((f.delayMs ?? 66) / 10));

    // Graphic Control Extension (8 bytes)
    parts.push(new Uint8Array([
      0x21, 0xf9, 0x04,
      0x04, // disposal = 1 (do not dispose)
      delayCs & 0xff, (delayCs >> 8) & 0xff,
      0x00, 0x00,
    ]));

    // Image Descriptor (10 bytes)
    parts.push(new Uint8Array([
      0x2c,
      0x00, 0x00, 0x00, 0x00,
      width & 0xff, (width >> 8) & 0xff,
      height & 0xff, (height >> 8) & 0xff,
      0x00,
    ]));

    const indices = mapFrameToIndices(f.rgba, palette, lut);
    parts.push(lzwEncode(indices, lzwTable));

    if (onProgress) {
      onProgress(i + 1, frames.length);
      if (i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
    }
  }

  // Trailer
  parts.push(new Uint8Array([0x3b]));

  let totalLen = 0;
  for (const p of parts) totalLen += p.length;
  const result = new Uint8Array(totalLen);
  let offset = 0;
  for (const p of parts) {
    result.set(p, offset);
    offset += p.length;
  }
  return result;
}
