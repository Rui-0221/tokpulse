/**
 * Zero-dependency, bounds-checked Protobuf wire-format reader.
 * Used exclusively to read Antigravity local SQLite `gen_metadata`, `steps`,
 * and `trajectory_metadata_blob` protobuf blobs without invoking any RPC or
 * needing `.proto` compilation.
 */

export type ProtoWireValue = bigint | Buffer;

export function readVarint(buf: Buffer, offset: number): { value: bigint; next: number } | null {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length && shift < 70n) {
    const b = BigInt(buf[pos++]!);
    result |= (b & 0x7fn) << shift;
    if ((b & 0x80n) === 0n) {
      return { value: result, next: pos };
    }
    shift += 7n;
  }
  return null;
}

export function iterProtoFields(
  buf: Buffer,
  visitor: (fieldNum: number, wireType: number, value: ProtoWireValue) => boolean | void,
): void {
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    if (!tag || tag.value <= 0n) break;
    pos = tag.next;
    const fieldNum = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);

    if (wireType === 0) {
      const v = readVarint(buf, pos);
      if (!v) break;
      pos = v.next;
      if (visitor(fieldNum, wireType, v.value) === false) break;
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) break;
      const slice = buf.subarray(pos, pos + 8);
      pos += 8;
      if (visitor(fieldNum, wireType, slice) === false) break;
    } else if (wireType === 2) {
      const len = readVarint(buf, pos);
      if (!len) break;
      if (len.value < 0n || len.value > BigInt(buf.length)) break;
      const n = Number(len.value);
      pos = len.next;
      if (pos + n > buf.length) break;
      const slice = buf.subarray(pos, pos + n);
      pos += n;
      if (visitor(fieldNum, wireType, slice) === false) break;
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) break;
      const slice = buf.subarray(pos, pos + 4);
      pos += 4;
      if (visitor(fieldNum, wireType, slice) === false) break;
    } else {
      // Unknown or deprecated group wire type -> stop safely
      break;
    }
  }
}

export function getProtoMessage(buf: Buffer, targetField: number): Buffer | null {
  let found: Buffer | null = null;
  iterProtoFields(buf, (f, w, val) => {
    if (f === targetField && w === 2 && Buffer.isBuffer(val)) {
      found = val;
      return false;
    }
  });
  return found;
}

export function getProtoString(buf: Buffer, targetField: number): string | null {
  const raw = getProtoMessage(buf, targetField);
  if (!raw) return null;
  const s = raw.toString('utf8').trim();
  return s.length > 0 ? s : null;
}

export function getProtoVarint(buf: Buffer, targetField: number): bigint | null {
  let found: bigint | null = null;
  iterProtoFields(buf, (f, w, val) => {
    if (f === targetField && w === 0 && typeof val === 'bigint') {
      found = val;
      return false;
    }
  });
  return found;
}

/** Clamp an untrusted protobuf varint into a safe non-negative JS integer. */
export function clampProtoCount(v: bigint | null): number {
  if (v === null || v <= 0n) return 0;
  // Reject unsigned negative sentinels (e.g. int64 -1 encoded as u64::MAX)
  if (v >= 0x8000000000000000n) return 0;
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
  return Number(v);
}

/** Decode a protobuf google.protobuf.Timestamp `{#1: seconds, #2: nanos}` -> epoch ms. */
export function decodeProtoTimestampMs(buf: Buffer | null): number | null {
  if (!buf) return null;
  const sec = getProtoVarint(buf, 1);
  if (sec === null || sec <= 0n || sec >= 0x8000000000000000n) return null;
  const nanos = getProtoVarint(buf, 2) ?? 0n;
  const secNum = Number(sec);
  // Sanity window: 2020-01-01 .. 2100-01-01
  if (!Number.isFinite(secNum) || secNum < 1577836800 || secNum > 4102444800) return null;
  const nanoMs = nanos >= 0n && nanos < 1_000_000_000n ? Math.floor(Number(nanos) / 1_000_000) : 0;
  return secNum * 1000 + nanoMs;
}
