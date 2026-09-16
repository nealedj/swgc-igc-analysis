import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fixEpochSeconds, parseBRecord, parseIgc } from '../src/igc/parse.ts';
import { decodeLatin1 } from '../src/igc/decode.ts';
import { generateIgc, midnightCrossing, FIXTURE_REF } from '../src/fixtures/synthetic.ts';

describe('parseBRecord', () => {
  it('reads the fixed-width fields', () => {
    const r = parseBRecord('B1101355206343N00006198WA0058700558');
    expect(r).not.toBeNull();
    expect(r!.timeS).toBe(11 * 3600 + 1 * 60 + 35);
    expect(r!.lat).toBeCloseTo(52 + 6.343 / 60, 9);
    expect(r!.lon).toBeCloseTo(-(0 + 6.198 / 60), 9);
    expect(r!.validity).toBe('A');
    expect(r!.pressAltM).toBe(587);
    expect(r!.gnssAltM).toBe(558);
  });

  it('handles southern/eastern hemispheres and negative altitudes', () => {
    const r = parseBRecord('B0000003345123S15112345EA-0012-0003');
    expect(r!.lat).toBeCloseTo(-(33 + 45.123 / 60), 9);
    expect(r!.lon).toBeCloseTo(151 + 12.345 / 60, 9);
    expect(r!.pressAltM).toBe(-12);
    expect(r!.gnssAltM).toBe(-3);
  });

  it('ignores trailing extension fields', () => {
    expect(parseBRecord('B1101355206343N00006198WA0058700558012345')).not.toBeNull();
  });

  it.each([
    ['too short', 'B1101355206343N00006198WA00587'],
    ['non-digit time', 'B11X1355206343N00006198WA0058700558'],
    ['hour out of range', 'B2501355206343N00006198WA0058700558'],
    ['minutes ≥ 60', 'B1101355260000N00006198WA0058700558'],
    ['bad hemisphere', 'B1101355206343X00006198WA0058700558'],
    ['latitude > 90', 'B1101359106343N00006198WA0058700558'],
    ['bad validity', 'B1101355206343N00006198WX0058700558'],
    ['non-numeric altitude', 'B1101355206343N00006198WA00X8700558'],
  ])('rejects %s', (_, line) => {
    expect(parseBRecord(line)).toBeNull();
  });
});

describe('parseIgc', () => {
  it('drops V fixes and counts them', () => {
    const igc = generateIgc({
      ref: FIXTURE_REF,
      date: '2026-06-14',
      startUtcS: 43200,
      intervalS: 1,
      keyframes: [
        [0, 0, 0, 100],
        [9, 100, 0, 100],
      ],
      vFixIndices: [2, 3, 7],
    });
    const p = parseIgc(igc);
    expect(p.stats.bRecords).toBe(10);
    expect(p.stats.vFixes).toBe(3);
    expect(p.fixes.length).toBe(7);
    expect(Array.from(p.fixes.tUtcS)).toEqual([0, 1, 4, 5, 6, 8, 9].map((s) => 43200 + s));
  });

  it('skips malformed B records with line-numbered warnings and keeps going', () => {
    const igc = generateIgc({
      ref: FIXTURE_REF,
      date: '2026-06-14',
      startUtcS: 43200,
      intervalS: 1,
      keyframes: [
        [0, 0, 0, 100],
        [4, 100, 0, 100],
      ],
      insertAfterFix: [
        [1, 'B120001'],
        [3, 'B1200035142000N00254000WA00X8000431'],
      ],
    });
    const p = parseIgc(igc);
    expect(p.fixes.length).toBe(5);
    expect(p.stats.malformed).toBe(2);
    const malformed = p.warnings.filter((w) => w.code === 'malformed-b-record');
    // A record + 3 H records, then fixes: line 5 = fix 0, 6 = fix 1, 7 = inserted, …
    expect(malformed.map((w) => w.line)).toEqual([7, 10]);
  });

  it('handles midnight rollover with strictly increasing time', () => {
    const p = parseIgc(midnightCrossing().igc);
    expect(p.stats.rollovers).toBe(1);
    const t = p.fixes.tUtcS;
    for (let i = 1; i < t.length; i++) expect(t[i]!).toBeGreaterThan(t[i - 1]!);
    expect(t[0]).toBe(23 * 3600 + 58 * 60);
    expect(t[t.length - 1]).toBe(86_400 + 5 * 60);
    expect(p.date).toBe('2026-06-14');
  });

  it('skips duplicate and slightly backwards fixes without triggering a rollover', () => {
    const lines = [
      'HFDTE140626',
      'B1200005142000N00254000WA0038000431',
      'B1200005142000N00254000WA0038000431',
      'B1200105142000N00254000WA0038000431',
      'B1200055142000N00254000WA0038000431',
      'B1200115142000N00254000WA0038000431',
    ];
    const p = parseIgc(lines.join('\n'));
    expect(Array.from(p.fixes.tUtcS)).toEqual([43200, 43210, 43211]);
    expect(p.stats.rollovers).toBe(0);
    expect(p.stats.backwards).toBe(2);
    expect(p.warnings.filter((w) => w.code === 'time-went-backwards')).toHaveLength(1);
  });

  it('decodes non-UTF-8 header bytes as latin-1 without breaking the parse', () => {
    const bytes = new Uint8Array(
      readFileSync(new URL('fixtures/latin1-header.igc', import.meta.url)),
    );
    expect(() => new TextDecoder('utf-8', { fatal: true }).decode(bytes)).toThrow();
    const p = parseIgc(bytes);
    expect(p.headers['PLT']).toBe('René Müller');
    expect(p.headers['GTY']).toBe('Discus bT');
    expect(p.date).toBe('2026-06-14');
    expect(p.fixes.length).toBe(3);
  });

  it('decodes 0x80–0x9F as their latin-1 code points, not windows-1252', () => {
    expect(decodeLatin1(new Uint8Array([0x80, 0x9f, 0xff]))).toBe(
      String.fromCharCode(0x80, 0x9f, 0xff),
    );
  });

  it.each([
    ['HFDTE140626', '2026-06-14'],
    ['HFDTEDATE:140626,01', '2026-06-14'],
    ['HFDTEDATE:310226,01', null],
  ])('reads date header %s', (header, expected) => {
    expect(parseIgc(`${header}\r\nB1200005142000N00254000WA0038000431\r\n`).date).toBe(expected);
  });

  it('reports missing date and no fixes', () => {
    const p = parseIgc('AXXX\r\n');
    expect(p.warnings.map((w) => w.code)).toEqual(['missing-date', 'no-fixes']);
    expect(p.fixes.length).toBe(0);
  });

  it('converts fix times to epoch seconds using the flight date', () => {
    const p = parseIgc(midnightCrossing().igc);
    const epoch = fixEpochSeconds(p.date!, p.fixes.tUtcS);
    expect(new Date(epoch[0]! * 1000).toISOString()).toBe('2026-06-14T23:58:00.000Z');
    expect(new Date(epoch[epoch.length - 1]! * 1000).toISOString()).toBe(
      '2026-06-15T00:05:00.000Z',
    );
  });
});
