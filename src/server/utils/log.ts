import fs from 'node:fs';
import { DEFAULT_MAX_COMPRESSED_BYTES, decompressZstdAllFrames, isZstdBuffer } from './zstd.js';

const BLOCK = 256 * 1024;
const MAX_LINE_BYTES = 16 * 1024 * 1024;

// Stop at a fixed boundary even when a live agent is still appending.
function* blocks(file: string): Generator<Buffer> {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.allocUnsafe(BLOCK);
    for (let pos = 0; pos < size;) {
      const n = fs.readSync(fd, buf, 0, Math.min(size - pos, BLOCK), pos);
      if (!n) break;
      if (!pos && isZstdBuffer(buf.subarray(0,n))) {
        if (size > DEFAULT_MAX_COMPRESSED_BYTES) throw new RangeError('Compressed log too large');
        const compressed = Buffer.allocUnsafe(size);
        for (let read = 0; read < size;) {
          const len = fs.readSync(fd, compressed, read, size - read, read);
          if (!len) return;
          read += len;
        }
        yield decompressZstdAllFrames(compressed).buffer;
        return;
      }
      pos += n;
      yield buf.subarray(0,n);
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function* logLines(file: string): Generator<string> {
  let parts: Buffer[] = [];
  let bytes = 0;
  try {
    for (const buf of blocks(file)) {
      let start = 0;
      while (start < buf.length) {
        const end = buf.indexOf(10, start);
        const part = buf.subarray(start, end < 0 ? buf.length : end);
        bytes += part.length;
        if (end < 0) {
          if (bytes <= MAX_LINE_BYTES) parts.push(Buffer.from(part));
          break;
        }
        if (bytes <= MAX_LINE_BYTES && bytes) {
          yield (parts.length ? Buffer.concat([...parts, part]) : part).toString('utf8');
        }
        start = end + 1;
        parts = [];
        bytes = 0;
      }
    }
    if (bytes && bytes <= MAX_LINE_BYTES) yield Buffer.concat(parts).toString('utf8');
  } catch {
    // Preserve complete records read before a live file rotated.
  }
}

export function parseObject(line: string): Record<string, unknown> | undefined {
  try {
    const obj = JSON.parse(line);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : undefined;
  } catch { return undefined; }
}
