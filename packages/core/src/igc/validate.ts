/**
 * Size of the single-page-app shell that `storage.gliding.app` returns with HTTP 200 for
 * every unknown path. A payload of exactly this size is never accepted as an IGC file.
 */
export const SPA_SHELL_BYTES = 2652;

const A = 0x41; // 'A' — manufacturer record, first line of a well-formed IGC file
const H = 0x48; // 'H' — header record, seen first in some exported files

/** True when a downloaded payload plausibly is an IGC file. Validate before writing. */
export function isIgc(bytes: Uint8Array): boolean {
  if (bytes.byteLength === SPA_SHELL_BYTES) return false;
  const first = bytes[0];
  return first === A || first === H;
}
