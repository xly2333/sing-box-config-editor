import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[i] = c >>> 0;
}

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

export function walkFiles(dir, base = '') {
  const out = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push({ rel: `${rel}/`, full, directory: true });
      out.push(...walkFiles(full, rel));
    }
    else out.push({ rel, full });
  }
  return out;
}

export function buildZip(files, outZipPath) {
  if (!Array.isArray(files) || files.length > 0xffff) throw new Error('ZIP32 entry count exceeds 65535');
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const names = new Set();
  let centralSize = 0;
  const sorted = files.map(f => ({ ...f, rel: f.rel.replace(/\\/g, '/') }))
    .sort((a, b) => a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0);

  for (const { rel: cleanRel, full, directory = false } of sorted) {
    const name = directory ? cleanRel.slice(0, -1) : cleanRel;
    if (directory !== cleanRel.endsWith('/') || /[:\0]/.test(name) ||
        name.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error('Invalid ZIP path or directory marker');
    }
    const nameBuf = Buffer.from(cleanRel, 'utf8');
    if (!nameBuf.length || nameBuf.length > 0xffff || names.has(name)) throw new Error('Invalid or duplicate ZIP entry');
    names.add(name);
    if (!directory && fs.statSync(full).size > 0xffffffff) throw new Error('ZIP32 file is too large');
    const data = directory ? Buffer.alloc(0) : fs.readFileSync(full);
    if (data.length > 0xffffffff) throw new Error(`ZIP32 file is too large: ${cleanRel}`);
    const compressed = directory ? data : zlib.deflateRawSync(data, { level: 9 });
    if (compressed.length > 0xffffffff || offset > 0xffffffff) throw new Error(`ZIP32 limit exceeded at ${cleanRel}`);
    centralSize += 46 + nameBuf.length;
    if (offset + 30 + nameBuf.length + compressed.length + centralSize + 22 > 0xffffffff) {
      throw new Error('ZIP32 archive size exceeds 4 GiB');
    }
    const crc = crc32(data);
    const method = directory ? 0 : 8;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x0021, 12); // deterministic DOS date 1980-01-01
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);

    localParts.push(localHeader, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x0021, 14); // DOS date 1980-01-01
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    const unixMode = directory ? 0o40755 : ((cleanRel.endsWith('.sh') || path.basename(cleanRel) === 'sb-edit') ? 0o100755 : 0o100644);
    central.writeUInt32LE(((unixMode << 16) | (directory ? 0x10 : 0)) >>> 0, 38);
    central.writeUInt32LE(offset, 42);

    centralParts.push(central, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);

  fs.writeFileSync(outZipPath, Buffer.concat([...localParts, ...centralParts, eocd]));
}
