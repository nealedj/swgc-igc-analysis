import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isIgc, SPA_SHELL_BYTES } from '../src/igc/validate.ts';
import { circuit } from '../src/fixtures/synthetic.ts';

const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(new URL(`fixtures/${name}`, import.meta.url)));
const ascii = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('isIgc', () => {
  it('rejects the 2,652-byte SPA shell served with HTTP 200', () => {
    const shell = fixture('spa-shell.html');
    expect(shell.byteLength).toBe(SPA_SHELL_BYTES);
    expect(isIgc(shell)).toBe(false);
  });

  it('rejects a payload of exactly the shell size even if it starts with A', () => {
    const buf = new Uint8Array(SPA_SHELL_BYTES).fill(0x20);
    buf[0] = 0x41;
    expect(isIgc(buf)).toBe(false);
  });

  it('accepts files starting with an A or H record', () => {
    expect(isIgc(ascii(circuit().igc))).toBe(true);
    expect(isIgc(ascii('HFDTE140626\r\nB1200005142000N00254000WA0038000431\r\n'))).toBe(true);
  });

  it('rejects empty, HTML and JSON payloads', () => {
    expect(isIgc(new Uint8Array())).toBe(false);
    expect(isIgc(ascii('<!doctype html><html></html>'))).toBe(false);
    expect(isIgc(ascii('{"detail":"Not found"}'))).toBe(false);
  });
});
