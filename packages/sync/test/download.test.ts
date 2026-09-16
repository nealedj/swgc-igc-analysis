import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { synthetic } from '@swgc/core';
import { downloadIgc, hasValidLocalFile, igcLocalPath, sha256 } from '../src/download.ts';

const SPA_SHELL = readFileSync(new URL('../../core/test/fixtures/spa-shell.html', import.meta.url));
const IGC = new TextEncoder().encode(synthetic.circuit().igc);
const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(path.join(tmpdir(), 'swgc-dl-'));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const serve =
  (body: Uint8Array | string, status = 200) =>
  async () =>
    new Response(body, { status });

describe('downloadIgc', () => {
  it('writes a valid IGC atomically and returns its hash', async () => {
    const dest = path.join(tmp(), 'igc', '2026', 'u_a.igc');
    const out = await downloadIgc('https://x/igc', dest, { fetch: serve(IGC) });
    expect(out).toEqual({ status: 'downloaded', sha256: sha256(IGC), bytes: IGC.byteLength });
    expect(new Uint8Array(readFileSync(dest))).toEqual(IGC);
    expect(hasValidLocalFile(dest, sha256(IGC))).toBe(true);
  });

  it('rejects the 2,652-byte SPA shell served with HTTP 200 and writes nothing', async () => {
    const dest = path.join(tmp(), 'shell.igc');
    const out = await downloadIgc('https://storage.gliding.app/igc/x', dest, {
      fetch: serve(SPA_SHELL),
    });
    expect(out).toEqual({ status: 'rejected', reason: '2652-byte SPA shell, not an IGC file' });
    expect(existsSync(dest)).toBe(false);
  });

  it('rejects other non-IGC payloads and missing objects', async () => {
    await expect(
      downloadIgc('u', path.join(tmp(), 'a'), { fetch: serve('<?xml version="1.0"?><Error/>') }),
    ).resolves.toMatchObject({
      status: 'rejected',
      reason: expect.stringMatching(/first byte 0x3c/),
    });
    await expect(
      downloadIgc('u', path.join(tmp(), 'b'), { fetch: serve('', 403) }),
    ).resolves.toMatchObject({ status: 'rejected' });
  });

  it('retries server errors and reports a persistent failure as an error', async () => {
    let calls = 0;
    const out = await downloadIgc('u', path.join(tmp(), 'c'), {
      fetch: async () => {
        calls++;
        return new Response('', { status: 503 });
      },
      sleep: async () => {},
    });
    expect(out).toEqual({ status: 'error', reason: 'HTTP 503' });
    expect(calls).toBe(3);
  });
});

describe('local files', () => {
  it('builds year-partitioned paths with a sanitised name', () => {
    expect(igcLocalPath('/d/igc', '2026-06-14', 'abc', 'igc/abc/96E ÉX1.igc')).toBe(
      '/d/igc/2026/abc_96E__X1.igc',
    );
  });

  it('detects missing and corrupted files', () => {
    const file = path.join(tmp(), 'f.igc');
    expect(hasValidLocalFile(file, sha256(IGC))).toBe(false);
    writeFileSync(file, IGC);
    expect(hasValidLocalFile(file, sha256(IGC))).toBe(true);
    writeFileSync(file, 'AXXX corrupted');
    expect(hasValidLocalFile(file, sha256(IGC))).toBe(false);
    expect(hasValidLocalFile(file, null)).toBe(false);
  });
});
