// Use the same strict decoding for direct and archived files. File.text()
// handles UTF-16 BOMs differently between browsers and can replace invalid
// UTF-8 bytes before the parser sees them.
export function decodeSource(bytes) {
  let encoding = "utf-8";
  if (bytes[0] === 255 && bytes[1] === 254) encoding = "utf-16le";
  if (bytes[0] === 254 && bytes[1] === 255) encoding = "utf-16be";
  const source = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  if (source.includes("\u0000")) throw new Error("Source is binary");
  return source;
}
