import { deflateRawSync } from 'node:zlib';
import { crc32 } from '../../../scripts/zip-utils.mjs';

// Write independent ZIP32 records in memory. Both headers can deliberately
// agree on the wrong size or CRC, so checking only header consistency fails.
export function zip(...entries) {
  const chunks = [], records = [];
  let offset = 0;
  for (const [path, text, declared, crc, method = 8] of entries) {
    const name = Buffer.from(path), raw = Buffer.from(text);
    const body = method ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc ?? crc32(raw), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(declared ?? raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50);
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    chunks.push(local, name, body);
    records.push(central, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(records), tail = Buffer.alloc(22);
  tail.writeUInt32LE(0x06054b50);
  tail.writeUInt16LE(entries.length, 8);
  tail.writeUInt16LE(entries.length, 10);
  tail.writeUInt32LE(cd.length, 12);
  tail.writeUInt32LE(offset, 16);
  return Uint8Array.from(Buffer.concat([...chunks, cd, tail])).buffer;
}
