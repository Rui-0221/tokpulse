import zlib from 'node:zlib';

const ZSTD_MAGIC = 0xfd2fb528;
const ZSTD_SKIPPABLE_MASK = 0xfffffff0;
const ZSTD_SKIPPABLE_BASE = 0x184d2a50;

/** Default safety caps to prevent decompression bombs (256 MB decompressed, 192 MB compressed). */
export const DEFAULT_MAX_COMPRESSED_BYTES = 192 * 1024 * 1024;
export const DEFAULT_MAX_DECOMPRESSED_BYTES = 256 * 1024 * 1024;

export function isZstdBuffer(buf: Buffer): boolean {
  if (buf.length < 4) return false;
  const magic = buf.readUInt32LE(0);
  return magic === ZSTD_MAGIC || (magic & ZSTD_SKIPPABLE_MASK) === ZSTD_SKIPPABLE_BASE;
}

/**
 * RFC 8878-compliant multi-frame Zstandard decompressor built purely on Node.js
 * `zlib.zstdDecompressSync`.
 *
 * Why this exists:
 * Node.js `zlib.zstdDecompressSync` and `createZstdDecompress` stop after the
 * first Zstd frame, silently truncating append-only multi-frame transcripts such
 * as DeepSeek Harness (`session*.jsonl.zstd`, which may contain thousands of
 * concatenated frames). Walking exact RFC 8878 frame + block headers guarantees
 * byte-exact framing with zero false positives on payload bytes and strict
 * memory bounds.
 */
export function decompressZstdAllFrames(
  buf: Buffer,
  maxOutputBytes: number = DEFAULT_MAX_DECOMPRESSED_BYTES,
): { buffer: Buffer; frames: number; truncated: boolean } {
  if (buf.length > DEFAULT_MAX_COMPRESSED_BYTES) {
    throw new Error(`Compressed file exceeds safety cap (${DEFAULT_MAX_COMPRESSED_BYTES} bytes)`);
  }

  const chunks: Buffer[] = [];
  let totalOut = 0;
  let pos = 0;
  let frames = 0;
  let truncated = false;

  while (pos + 4 <= buf.length) {
    const magic = buf.readUInt32LE(pos);

    // RFC 8878 Skippable Frame: 0x184D2A50 .. 0x184D2A5F
    if ((magic & ZSTD_SKIPPABLE_MASK) === ZSTD_SKIPPABLE_BASE) {
      if (pos + 8 > buf.length) {
        truncated = true;
        break;
      }
      const skipSize = buf.readUInt32LE(pos + 4);
      const nextPos = pos + 8 + skipSize;
      if (nextPos > buf.length || skipSize < 0) {
        truncated = true;
        break;
      }
      pos = nextPos;
      continue;
    }

    if (magic !== ZSTD_MAGIC) {
      truncated = pos < buf.length;
      break;
    }

    const frameStart = pos;
    let p = pos + 4;
    if (p >= buf.length) {
      truncated = true;
      break;
    }

    const fhd = buf[p++]!;
    const fcsFlag = (fhd >> 6) & 3;
    const singleSeg = (fhd >> 5) & 1;
    const contentChecksum = (fhd >> 2) & 1;
    const dictIdFlag = fhd & 3;

    if (!singleSeg) p += 1; // Window_Descriptor
    const dictSizes = [0, 1, 2, 4] as const;
    p += dictSizes[dictIdFlag]!;
    const fcsSizes = [singleSeg ? 1 : 0, 2, 4, 8] as const;
    p += fcsSizes[fcsFlag]!;

    if (p > buf.length) {
      truncated = true;
      break;
    }

    // Walk blocks until Last_Block === 1
    let frameValid = false;
    while (p + 3 <= buf.length) {
      const bh = buf[p]! | (buf[p + 1]! << 8) | (buf[p + 2]! << 16);
      p += 3;
      const lastBlock = bh & 1;
      const blockType = (bh >> 1) & 3;
      const blockSize = bh >> 3;
      if (blockType === 3) {
        // Reserved block type -> corrupted frame
        frameValid = false;
        break;
      }
      // Block types: 0 = Raw (blockSize), 1 = RLE (1 byte), 2 = Compressed (blockSize)
      const payloadBytes = blockType === 1 ? 1 : blockSize;
      p += payloadBytes;
      if (p > buf.length) {
        frameValid = false;
        break;
      }
      if (lastBlock === 1) {
        frameValid = true;
        break;
      }
    }

    if (!frameValid) {
      truncated = true;
      break;
    }

    if (contentChecksum === 1) {
      p += 4;
      if (p > buf.length) {
        truncated = true;
        break;
      }
    }

    const frameSlice = buf.subarray(frameStart, p);
    let decoded: Buffer;
    try {
      decoded = zlib.zstdDecompressSync(frameSlice, {maxOutputLength: Math.max(1, maxOutputBytes - totalOut)});
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw error;
      truncated = true;
      break;
    }
    totalOut += decoded.length;
    if (totalOut > maxOutputBytes) {
      throw new Error(`Decompressed Zstd stream exceeded limit (${maxOutputBytes} bytes)`);
    }
    chunks.push(decoded);
    frames += 1;
    pos = p;
  }

  return {
    buffer: chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks),
    frames,
    truncated: truncated || pos < buf.length,
  };
}
