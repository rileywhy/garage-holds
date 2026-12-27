import { inflateRawSync, deflateRawSync, crc32 } from "node:zlib";

// A zip read and written without the site's own code, to check that code.

export function unzip(data: ArrayBuffer | Uint8Array): Map<string, Buffer> {
  const bytes = Buffer.from(data as Uint8Array);
  const end = bytes.lastIndexOf("PK\x05\x06", undefined, "latin1");
  const files = new Map<string, Buffer>();
  let at = bytes.readUInt32LE(end + 16);
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i++) {
    const nameEnd = at + 46 + bytes.readUInt16LE(at + 28);
    const name = bytes.toString("utf8", at + 46, nameEnd);
    const local = bytes.readUInt32LE(at + 42);
    const start =
      local +
      30 +
      bytes.readUInt16LE(local + 26) +
      bytes.readUInt16LE(local + 28);
    const packed = bytes.subarray(start, start + bytes.readUInt32LE(at + 20));
    const file =
      bytes.readUInt16LE(at + 10) === 8 ? inflateRawSync(packed) : packed;
    if (crc32(file) !== bytes.readUInt32LE(at + 16))
      throw new Error(`${name} does not match its checksum.`);
    files.set(name, file);
    at = nameEnd + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
  }
  return files;
}

// `wide` writes 64-bit records and sizes after the data, as slicers do.
export function zip(files: Record<string, string>, wide = false): ArrayBuffer {
  const parts: Buffer[] = [];
  const records: Buffer[] = [];
  let offset = 0;
  const add = (part: Buffer) => {
    parts.push(part);
    offset += part.length;
  };
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const packed = wide ? deflateRawSync(data) : data;
    const label = Buffer.from(name);
    const record = Buffer.alloc(46 + label.length + (wide ? 28 : 0));
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(45, 4);
    record.writeUInt16LE(45, 6);
    record.writeUInt16LE(wide ? 8 : 0, 8);
    record.writeUInt16LE(wide ? 8 : 0, 10);
    record.writeUInt32LE(crc32(data), 16);
    record.writeUInt32LE(wide ? 0xffffffff : packed.length, 20);
    record.writeUInt32LE(wide ? 0xffffffff : data.length, 24);
    record.writeUInt16LE(label.length, 28);
    record.writeUInt16LE(wide ? 28 : 0, 30);
    record.writeUInt32LE(wide ? 0xffffffff : offset, 42);
    label.copy(record, 46);
    if (wide) {
      const extra = 46 + label.length;
      record.writeUInt16LE(1, extra);
      record.writeUInt16LE(24, extra + 2);
      record.writeBigUInt64LE(BigInt(data.length), extra + 4);
      record.writeBigUInt64LE(BigInt(packed.length), extra + 12);
      record.writeBigUInt64LE(BigInt(offset), extra + 20);
    }
    records.push(record);
    const local = Buffer.alloc(30 + label.length);
    local.writeUInt32LE(0x04034b50, 0);
    record.copy(local, 4, 6, 28);
    if (wide) local.fill(0, 14, 26);
    local.writeUInt16LE(label.length, 26);
    label.copy(local, 30);
    add(local);
    add(packed);
    if (wide) add(Buffer.from("PK\x07\x08".padEnd(24, "\0"), "latin1"));
  }
  const directory = offset;
  records.forEach(add);
  const size = offset - directory;
  if (wide) {
    const end64 = Buffer.alloc(76);
    end64.writeUInt32LE(0x06064b50, 0);
    end64.writeBigUInt64LE(44n, 4);
    end64.writeBigUInt64LE(BigInt(records.length), 24);
    end64.writeBigUInt64LE(BigInt(records.length), 32);
    end64.writeBigUInt64LE(BigInt(size), 40);
    end64.writeBigUInt64LE(BigInt(directory), 48);
    end64.writeUInt32LE(0x07064b50, 56);
    end64.writeBigUInt64LE(BigInt(offset), 64);
    end64.writeUInt32LE(1, 72);
    add(end64);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(wide ? 0xffff : records.length, 8);
  end.writeUInt16LE(wide ? 0xffff : records.length, 10);
  end.writeUInt32LE(wide ? 0xffffffff : size, 12);
  end.writeUInt32LE(wide ? 0xffffffff : directory, 16);
  add(end);
  return new Uint8Array(Buffer.concat(parts)).buffer;
}

const START = "http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel";

// A 3MF whose build holds the given items.
export function threeMf(
  build: string,
  extra: Record<string, string> = {},
  wide = false,
) {
  return zip(
    {
      "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/Metadata/plate_1.png" Id="rel1" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/><Relationship Target="/3D/hold.model" Id="rel0" Type="${START}"/></Relationships>`,
      "3D/hold.model": `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="20" z="0"/><vertex x="0" y="0" z="30"/></vertices><triangles><triangle v1="0" v2="2" v3="1" paint_supports="4"/><triangle v1="0" v2="1" v3="3"/><triangle v1="0" v2="3" v3="2"/><triangle v1="1" v2="2" v3="3"/></triangles></mesh></object></resources><build>${build}</build></model>`,
      ...extra,
    },
    wide,
  );
}
