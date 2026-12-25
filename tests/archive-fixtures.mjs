import { crc32, deflateRawSync, gzipSync } from "node:zlib";

// Independent tiny ZIP fixture writer. Production uses zip.js, not this helper.
export function makeZip(files) {
  const local = [], central = [];
  let offset = 0, centralBytes = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const data = Buffer.from(file.content ?? "");
    const packed = file.deflate ? deflateRawSync(data) : data;
    const method = file.deflate ? 8 : 0;
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x800, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(0x21, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(packed.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    local.push(lh, name, packed);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(0x314, 4); // Unix, ZIP v2.0
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x800, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(0x21, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(packed.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    const directory = file.name.endsWith("/");
    const mode = file.mode ?? (directory ? 0o40755 : 0o100644);
    ch.writeUInt32LE(((mode << 16) | (directory ? 0x10 : 0)) >>> 0, 38);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    centralBytes += ch.length + name.length;
    offset += lh.length + name.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBytes, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

export const sampleArchive = () => makeZip([
  { name: "src/" },
  ...Array.from({ length: 30 }, (_, i) => ({ name: "src/code-" + String(i).padStart(2, "0") + ".js", content: "const PRIVATE_ARCHIVE_FIXTURE = 1;", deflate: i % 2 === 0 })),
  ...Array.from({ length: 90 }, (_, i) => ({ name: "note-" + String(i).padStart(2, "0") + ".pdf", content: "Not source" }))
]);

// Info-ZIP encrypted synthetic fixture; the inventory must never ask for or
// decrypt its password. Kept small and independent of the production reader.
export const encryptedArchive = () => Buffer.from("UEsDBAoACQAAAAwhmV3WnxmTGgAAAA4AAAAMABwAZW5jcnlwdGVkLmpzVVQJAAMn3i1rJ94ta3V4CwABBOgDAAAE6AMAAF6Sm8rv0BR3lqeJtOMrtxqcosDiop58NEcDUEsHCNafGZMaAAAADgAAAFBLAQIeAwoACQAAAAwhmV3WnxmTGgAAAA4AAAAMABgAAAAAAAEAAACkgQAAAABlbmNyeXB0ZWQuanNVVAUAAyfeLWt1eAsAAQToAwAABOgDAABQSwUGAAAAAAEAAQBSAAAAcAAAAAAA", "base64");


// Small independent USTAR fixture writer (not used by production parser).
export function makeTgz(files) {
  const members=files.map(({name,content="",type="0"})=>{
    const data=Buffer.from(content),h=Buffer.alloc(512);
    Buffer.from(name).copy(h,0,0,100);
    h.write("0000644\0",100); h.write("0000000\0",108); h.write("0000000\0",116);
    h.write(data.length.toString(8).padStart(11,"0")+"\0",124);
    h.write("00000000000\0",136); h.write(type,156); h.write("ustar\0"+"00",257);
    h.fill(32,148,156);
    h.write(h.reduce((a,b)=>a+b,0).toString(8).padStart(6,"0")+"\0 ",148);
    return Buffer.concat([h,data,Buffer.alloc((512-data.length%512)%512)]);
  });
  return gzipSync(Buffer.concat([...members,Buffer.alloc(1024)]));
}
