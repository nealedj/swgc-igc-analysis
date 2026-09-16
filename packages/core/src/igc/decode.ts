const CHUNK = 0x8000;

/**
 * Decode bytes as ISO-8859-1 (each byte is one code point, U+0000–U+00FF).
 *
 * Deliberately not `TextDecoder('latin1')`: the WHATWG spec maps that label to
 * windows-1252, which remaps 0x80–0x9F. Loggers emit arbitrary bytes in H records.
 */
export function decodeLatin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }
  return out;
}
