import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isIgc, SPA_SHELL_BYTES } from '@swgc/core';
import { errorMessage, sleep, type FetchLike } from './client.ts';

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** `data/igc/<year>/<uuid>_<name>.igc`, with the name reduced to safe characters. */
export function igcLocalPath(igcDir: string, date: string, uuid: string, igcKey: string): string {
  const base = path.posix.basename(igcKey).replace(/[^A-Za-z0-9._-]/g, '_') || 'trace.igc';
  return path.join(igcDir, date.slice(0, 4), `${uuid}_${base}`);
}

/** Write via a temp file and rename, so an interrupted run never leaves a half-written file. */
export function writeFileAtomic(dest: string, bytes: Uint8Array): void {
  mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp-${process.pid}`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, dest);
}

/** True when `file` exists and its SHA-256 matches. */
export function hasValidLocalFile(file: string | null, expectedSha256: string | null): boolean {
  if (!file || !expectedSha256 || !existsSync(file)) return false;
  return sha256(readFileSync(file)) === expectedSha256;
}

export type DownloadOutcome =
  | { status: 'downloaded'; sha256: string; bytes: number }
  | { status: 'rejected'; reason: string }
  | { status: 'error'; reason: string };

export interface DownloadOptions {
  fetch?: FetchLike | undefined;
  retries?: number | undefined;
  retryDelayMs?: number | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}

/**
 * Fetch one IGC file and validate it before writing. The media bucket needs no auth.
 *
 * `rejected` = the server answered but the payload is not an IGC file (including the
 * 2,652-byte SPA shell served with HTTP 200, or a missing object). `error` = transient
 * failure that survived retries.
 */
export async function downloadIgc(
  url: string,
  dest: string,
  opts: DownloadOptions = {},
): Promise<DownloadOutcome> {
  const doFetch = opts.fetch ?? fetch;
  const retries = opts.retries ?? 2;
  const wait = opts.sleep ?? sleep;
  let lastReason = 'unknown error';

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await wait((opts.retryDelayMs ?? 2000) * 2 ** (attempt - 1));
    let res: Response;
    try {
      res = await doFetch(url);
    } catch (err) {
      lastReason = `network error (${errorMessage(err)})`;
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      await res.body?.cancel();
      lastReason = `HTTP ${res.status}`;
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      // S3 answers 403 for missing keys when listing is not public.
      return { status: 'rejected', reason: `HTTP ${res.status} (object missing or not public)` };
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!isIgc(bytes)) {
      const why =
        bytes.byteLength === SPA_SHELL_BYTES
          ? `${SPA_SHELL_BYTES}-byte SPA shell, not an IGC file`
          : `not an IGC file (${bytes.byteLength} bytes, first byte 0x${(bytes[0] ?? 0).toString(16).padStart(2, '0')})`;
      return { status: 'rejected', reason: why };
    }
    writeFileAtomic(dest, bytes);
    return { status: 'downloaded', sha256: sha256(bytes), bytes: bytes.byteLength };
  }
  return { status: 'error', reason: lastReason };
}
