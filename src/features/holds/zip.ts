// Just enough of a zip to change one file in a 3MF: every other file keeps
// its bytes as they are packed, so nothing else in a project can be lost.
import { pipeBytes } from "@/lib/pipe-bytes";

export interface ZipEntry {
  name: string;
  // The file's record in the zip's directory, without its extra fields.
  record: Uint8Array;
  method: number;
  packed: Uint8Array;
}

const DIRECTORY_END = 0x06054b50;
const DIRECTORY_END_64 = 0x06064b50;
const LOCATOR_64 = 0x07064b50;
const RECORD = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_32 = 0xffffffff;
const MAX_16 = 0xffff;

const viewOf = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export function openZip(data: ArrayBuffer): ZipEntry[] {
  const view = new DataView(data);
  const bytes = new Uint8Array(data);
  let end = data.byteLength - 22;
  const lowest = Math.max(0, end - MAX_16);
  while (end >= lowest && view.getUint32(end, true) !== DIRECTORY_END) end--;
  if (end < lowest || end < 0) throw new Error("This is not a zip.");
  let count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  // Slicers write the 64-bit records even for small files.
  if (end >= 20 && view.getUint32(end - 20, true) === LOCATOR_64) {
    const end64 = Number(view.getBigUint64(end - 12, true));
    if (view.getUint32(end64, true) !== DIRECTORY_END_64)
      throw new Error("This zip is damaged.");
    count = Number(view.getBigUint64(end64 + 32, true));
    at = Number(view.getBigUint64(end64 + 48, true));
  }
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(at, true) !== RECORD)
      throw new Error("This zip is damaged.");
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const extra = at + 46 + nameLength;
    let packedSize = view.getUint32(at + 20, true);
    let size = view.getUint32(at + 24, true);
    let offset = view.getUint32(at + 42, true);
    for (let field = extra; field + 4 <= extra + extraLength;) {
      if (view.getUint16(field, true) === 1) {
        // The values that did not fit in 32 bits, in this order.
        let next = field + 4;
        const wide = (value: number) => {
          if (value !== MAX_32) return value;
          next += 8;
          return Number(view.getBigUint64(next - 8, true));
        };
        size = wide(size);
        packedSize = wide(packedSize);
        offset = wide(offset);
      }
      field += 4 + view.getUint16(field + 2, true);
    }
    if (view.getUint16(at + 8, true) & 1)
      throw new Error("This zip is locked with a password.");
    if (view.getUint32(offset, true) !== LOCAL)
      throw new Error("This zip is damaged.");
    const start =
      offset +
      30 +
      view.getUint16(offset + 26, true) +
      view.getUint16(offset + 28, true);
    if (start + packedSize > data.byteLength)
      throw new Error("This zip is damaged.");
    const record = bytes.slice(at, extra);
    const fields = viewOf(record);
    fields.setUint32(20, packedSize, true);
    fields.setUint32(24, size, true);
    entries.push({
      name: new TextDecoder().decode(bytes.subarray(at + 46, extra)),
      record,
      method: view.getUint16(at + 10, true),
      packed: bytes.subarray(start, start + packedSize),
    });
    at = extra + extraLength + view.getUint16(at + 32, true);
  }
  return entries;
}

export async function readEntry(entry: ZipEntry): Promise<Uint8Array> {
  if (entry.method === 0) return entry.packed;
  if (entry.method !== 8) throw new Error("This zip's packing is unknown.");
  return pipeBytes(entry.packed, new DecompressionStream("deflate-raw"));
}

// The same entry holding other bytes.
export async function repack(
  entry: ZipEntry,
  bytes: Uint8Array,
): Promise<ZipEntry> {
  const packed = await pipeBytes(bytes, new CompressionStream("deflate-raw"));
  const record = entry.record.slice();
  const fields = viewOf(record);
  fields.setUint16(10, 8, true);
  fields.setUint32(16, crc32(bytes), true);
  fields.setUint32(20, packed.length, true);
  fields.setUint32(24, bytes.length, true);
  return { ...entry, record, method: 8, packed };
}

export function writeZip(entries: ZipEntry[]): ArrayBuffer {
  const total = entries.reduce(
    (sum, { record, packed }) =>
      sum + record.length + (record.length - 16) + packed.length,
    22,
  );
  if (total >= MAX_32 || entries.length >= MAX_16)
    throw new Error("This zip is too large.");
  const result = new Uint8Array(total);
  const view = viewOf(result);
  let at = 0;
  const records = entries.map(({ record, packed }) => {
    const entry = record.slice();
    const fields = viewOf(entry);
    // Bit 3 says the sizes follow the data; here they always come first.
    fields.setUint16(8, fields.getUint16(8, true) & ~8, true);
    fields.setUint16(30, 0, true);
    fields.setUint16(32, 0, true);
    fields.setUint16(34, 0, true);
    fields.setUint32(42, at, true);
    // A file's own header repeats its record from the version it needs to
    // the lengths of its name and extra fields, then gives the name.
    view.setUint32(at, LOCAL, true);
    result.set(entry.subarray(6, 32), at + 4);
    result.set(entry.subarray(46), at + 30);
    at += entry.length - 16;
    result.set(packed, at);
    at += packed.length;
    return entry;
  });
  const directory = at;
  for (const record of records) {
    result.set(record, at);
    at += record.length;
  }
  view.setUint32(at, DIRECTORY_END, true);
  view.setUint16(at + 8, records.length, true);
  view.setUint16(at + 10, records.length, true);
  view.setUint32(at + 12, at - directory, true);
  view.setUint32(at + 16, directory, true);
  return result.buffer;
}

const CRC = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++)
    value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});

function crc32(bytes: Uint8Array) {
  let crc = -1;
  for (const byte of bytes) crc = CRC[(crc ^ byte) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}
