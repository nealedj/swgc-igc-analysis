import { parseIgc } from '../src/igc/parse.ts';
import { makeEnu } from '../src/geo/enu.ts';
import { toEnuTrack, type EnuTrack } from '../src/geo/segment.ts';
import { FIXTURE_REF } from '../src/fixtures/synthetic.ts';
import type { ParsedIgc } from '../src/types.ts';

export const enu = makeEnu(FIXTURE_REF);

/** Parse a synthetic IGC and project it, using pressure altitude (unbiased in these scenarios). */
export function trackFrom(igc: string): { parsed: ParsedIgc; track: EnuTrack } {
  const parsed = parseIgc(igc);
  return { parsed, track: toEnuTrack(parsed.fixes, enu, parsed.fixes.pressAltM) };
}
