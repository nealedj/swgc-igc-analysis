import type { FastifyInstance } from 'fastify';
import {
  CORRIDOR_DEFAULTS,
  corridorBinCount,
  corridorPass,
  makeEnu,
  percentilesOf,
  summariseCorridor,
  type CorridorPass,
  type LatLon,
  type Percentiles,
} from '@swgc/core';
import type { RunwayStripMeta } from '@swgc/db';
import { z } from 'zod';
import { mayIdentify } from './access.ts';
import { ApiError, resolveRunways, type AppContext } from './context.ts';
import { checkFilters, filterShape, requireField, selectFlights } from './flights.ts';
import { evaluateGate, segmentGeometry, type CrossingJson, type GateSegment } from './gate.ts';
import { flightPathOf, proximityDefinition } from './proximity.ts';
import { qEnum, qNumber, qNumberOrOff, qSegment, qString, round1 } from './query.ts';

/** Runway presets start this far out on the extended centreline: final approach and base turn. */
export const APPROACH_LENGTH_M = 3000;
/**
 * Runway presets count a pass only when it ends at or below this height above the field: a
 * landing. On the 2026 season the 5th–95th percentile 250 m before the runway centre is 3–29 m,
 * while the reciprocal runway's downwind leg, flown the same way within the corridor, is at 150 m+.
 */
export const APPROACH_END_BELOW_M = 60;
/** Axes and gates longer than this are not local analysis. */
export const MAX_SEGMENT_M = 20_000;

export interface AxisPreset {
  id: string;
  designator: string;
  /** True direction of travel when landing on this runway. */
  landingBearingDeg: number;
  /** Share of all ground-roll distance on this strip in this direction: how often it is in use. */
  usage: number;
  label: string;
  /** Middle of the strip's rolled length. */
  centre: LatLon;
  a: LatLon;
  b: LatLon;
  /** Metres along A→B of the runway centre. */
  referenceAlongM: number;
}

/**
 * A final-approach axis for every runway direction the club names, busiest first: from
 * `APPROACH_LENGTH_M` out on the extended centreline of the landing end to the far end of the
 * strip's rolled length.
 * Each designator lands along its strip in whichever direction is nearer its number: club
 * designators are magnetic and rounded, and at Usk "28" is a 290° true strip.
 */
export function runwayPresets(strips: readonly RunwayStripMeta[]): AxisPreset[] {
  return strips
    .flatMap((r) => {
      const enu = makeEnu({ lat: r.lat, lon: r.lon });
      const ll = (e: number, n: number): LatLon => {
        const p = enu.fromEnu(e, n);
        return { lat: Number(p.lat.toFixed(7)), lon: Number(p.lon.toFixed(7)) };
      };
      const cross = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);
      return r.designators.map((designator): AxisPreset => {
        const towards = cross(Number(designator) * 10, r.axisDeg) < 90;
        const along = towards ? r.axisDeg : r.axisDeg + 180;
        const usage = r.share * (towards ? r.towardsAxisShare : 1 - r.towardsAxisShare);
        // Landing along `axisDeg` touches down at the end behind it, lined up on that end's
        // heading: on a curved strip, not the chord.
        const end = r.ends?.[towards ? 0 : 1];
        const local = end?.axisDeg ?? r.axisDeg;
        const bearing = cross(local, along) < 90 ? local : local + 180;
        const ue = Math.sin((bearing * Math.PI) / 180);
        const un = Math.cos((bearing * Math.PI) / 180);
        const half = r.lengthM / 2;
        // On the approach line, level with the middle of the runway (a straight strip's centre).
        let re = 0;
        let rn = 0;
        if (end) {
          const [te, tn] = enu.toEnu(end.lat, end.lon);
          re = te + half * ue;
          rn = tn + half * un;
        }
        return {
          id: `rwy${designator}`,
          designator,
          landingBearingDeg: round1(bearing % 360)!,
          usage: Math.round(usage * 1000) / 1000,
          label: `Runway ${designator} final approach`,
          centre: end ? ll(re, rn) : { lat: r.lat, lon: r.lon },
          a: ll(re - APPROACH_LENGTH_M * ue, rn - APPROACH_LENGTH_M * un),
          b: ll(re + half * ue, rn + half * un),
          referenceAlongM: APPROACH_LENGTH_M,
        };
      });
    })
    .sort((x, y) => y.usage - x.usage);
}

interface ResolvedAxis extends GateSegment {
  id: string | null;
  label: string;
  referenceAlongM: number;
}

function resolveAxis(ctx: AppContext, raw: string | undefined): ResolvedAxis {
  const presets = runwayPresets(resolveRunways(ctx));
  const hint = presets.length
    ? `${presets.map((p) => p.id).join(', ')} or "lat,lon,lat,lon"`
    : '"lat,lon,lat,lon" (no runway has been measured yet: run a sync)';
  if (!raw) throw new ApiError(400, 'invalid-axis', `axis is required: ${hint}.`);
  if (/^rwy\d{2}$/i.test(raw)) {
    const p = presets.find((x) => x.id === raw.toLowerCase());
    if (!p) throw new ApiError(400, 'invalid-axis', `Unknown axis "${raw}": use ${hint}.`);
    return { id: p.id, label: p.label, a: p.a, b: p.b, referenceAlongM: p.referenceAlongM };
  }
  const seg = qSegment.safeParse(raw);
  if (!seg.success || !seg.data) {
    const why = seg.error?.issues[0]?.message ?? 'is invalid';
    throw new ApiError(400, 'invalid-axis', `axis ${why}: use ${hint}.`);
  }
  return { id: null, label: 'Drawn line', ...seg.data, referenceAlongM: 0 };
}

function checkLength(name: string, lengthM: number, minM: number): void {
  if (lengthM < minM || lengthM > MAX_SEGMENT_M) {
    throw new ApiError(
      400,
      `invalid-${name}`,
      `${name} is ${Math.round(lengthM)} m long; it must be between ${minM} m and ${MAX_SEGMENT_M / 1000} km.`,
    );
  }
}

const pct = (p: Percentiles | null) =>
  p && {
    p5: round1(p.p5),
    p25: round1(p.p25),
    p50: round1(p.p50),
    p75: round1(p.p75),
    p95: round1(p.p95),
  };

export const CorridorQuerySchema = z
  .object({
    ...filterShape,
    /** `rwyNN` (a measured runway's final approach) or `lat,lon,lat,lon` from A to B. */
    axis: qString(120),
    bin: qNumber(z.number().int().min(25).max(1000)),
    halfWidth: qNumber(z.number().min(25).max(5000)),
    headingTol: qNumber(z.number().min(5).max(90)),
    pass: qEnum(['first', 'last']),
    minCount: qNumber(z.number().int().min(1).max(1000)),
    /** Metres above the field a pass must end below; runway presets default to a landing. `off` disables. */
    endBelow: qNumberOrOff(z.number().min(-100).max(5000)),
  })
  .superRefine(checkFilters);

export const GateQuerySchema = z
  .object({
    ...filterShape,
    gate: qSegment,
    pass: qEnum(['first', 'last']),
    direction: qEnum(['any', 'ltr', 'rtl']),
  })
  .superRefine((f, c) => {
    checkFilters(f, c);
    if (!f.gate) {
      c.addIssue({ code: 'custom', path: ['gate'], message: 'is required as "lat,lon,lat,lon"' });
    }
  });

const HEIGHT_DATUMS = {
  altAmslM: 'metres above mean sea level',
  altAglFieldM: "metres above the flight's own airfield ground datum",
};

export function registerAnalysisRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/corridor', (req) => {
    const q = CorridorQuerySchema.parse(req.query);
    const field = requireField(ctx);
    const axis = resolveAxis(ctx, q.axis);
    const opts = {
      binM: q.bin ?? CORRIDOR_DEFAULTS.binM,
      halfWidthM: q.halfWidth ?? CORRIDOR_DEFAULTS.halfWidthM,
      headingTolDeg: q.headingTol ?? CORRIDOR_DEFAULTS.headingTolDeg,
      maxGapS: CORRIDOR_DEFAULTS.maxGapS,
      minCoverM: CORRIDOR_DEFAULTS.minCoverM,
      pass: q.pass ?? 'last',
      endBelowM:
        q.endBelow === undefined
          ? axis.id
            ? APPROACH_END_BELOW_M
            : undefined
          : (q.endBelow ?? undefined),
    };
    const minCount = q.minCount ?? CORRIDOR_DEFAULTS.minBinCount;
    const geom = segmentGeometry(axis, field);
    checkLength('axis', geom.lengthM, opts.binM);

    const enu = makeEnu(field);
    const a = enu.toEnu(axis.a.lat, axis.a.lon);
    const b = enu.toEnu(axis.b.lat, axis.b.lon);
    const selection = selectFlights(ctx, q, mayIdentify(ctx.config, req), req.log);
    const passes: CorridorPass[] = [];
    const counts = { noTrace: 0, noPass: 0, excludedUncalibrated: 0, unreadable: 0 };
    for (const r of selection.rows) {
      if (r.traceUuid === null || r.parseStatus !== 'ok') {
        counts.noTrace++;
        continue;
      }
      try {
        const tr = ctx.tracks.get(r.uuid, r.derivedAt!, field);
        if (!tr.calibrated) {
          counts.excludedUncalibrated++;
          continue;
        }
        const pass = corridorPass(
          {
            length: tr.e.length,
            e: tr.e,
            n: tr.n,
            tUtcS: tr.tEpochS,
            altAmslM: tr.altAmslM,
            altAglFieldM: tr.altAglFieldM,
          },
          flightPathOf(tr),
          a,
          b,
          opts,
        );
        if (pass) passes.push(pass);
        else counts.noPass++;
      } catch (err) {
        counts.unreadable++;
        req.log.warn({ err, uuid: r.uuid }, 'derived trace unreadable');
      }
    }

    const bins = summariseCorridor(passes, corridorBinCount(a, b, opts.binM), opts.binM, minCount);
    return {
      axis: {
        id: axis.id,
        label: axis.label,
        a: axis.a,
        b: axis.b,
        lengthM: round1(geom.lengthM),
        bearingDeg: round1(geom.bearingDeg)! % 360,
        referenceAlongM: axis.referenceAlongM,
        reference: axis.id ? 'runway centre' : 'start of the line',
      },
      binM: opts.binM,
      halfWidthM: opts.halfWidthM,
      headingTolDeg: opts.headingTolDeg,
      pass: opts.pass,
      endBelowM: opts.endBelowM ?? null,
      minBinCount: minCount,
      heightDatums: HEIGHT_DATUMS,
      definition: {
        ...proximityDefinition(),
        maxGapS: opts.maxGapS,
        minCoverM: opts.minCoverM,
        crossM: 'metres from the axis, positive to the left of the direction A→B',
        calibratedOnly: true,
      },
      ...(selection.proximity ? { proximity: selection.proximity } : {}),
      ...(selection.through ? { through: selection.through } : {}),
      flights: { matched: selection.rows.length, contributing: passes.length, ...counts },
      bins: bins.map((bin) => ({
        alongM: bin.alongM,
        n: bin.n,
        nHeight: bin.nHeight,
        crossM: pct(bin.crossM),
        altAglFieldM: pct(bin.altAglFieldM),
        altAmslM: pct(bin.altAmslM),
      })),
    };
  });

  app.get('/api/gate', (req) => {
    const q = GateQuerySchema.parse(req.query);
    const field = requireField(ctx);
    const gate = q.gate!;
    const geom = segmentGeometry(gate, field);
    checkLength('gate', geom.lengthM, 10);
    const pass = q.pass ?? 'last';
    const direction = q.direction ?? 'any';
    const selection = selectFlights(ctx, q, mayIdentify(ctx.config, req), req.log);
    const crossings: Array<CrossingJson & { uuid: string }> = [];
    const counts = { noTrace: 0, noCrossing: 0, excludedUncalibrated: 0, unreadable: 0 };
    for (const r of selection.rows) {
      if (r.traceUuid === null || r.parseStatus !== 'ok') {
        counts.noTrace++;
        continue;
      }
      try {
        const out = evaluateGate(ctx.tracks, r.uuid, r.derivedAt!, field, {
          ...gate,
          pass,
          direction,
        });
        if (out.kind === 'hit') crossings.push({ uuid: ctx.ids.flight(r.uuid), ...out.crossing });
        else if (out.kind === 'uncalibrated') counts.excludedUncalibrated++;
        else counts.noCrossing++;
      } catch (err) {
        counts.unreadable++;
        req.log.warn({ err, uuid: r.uuid }, 'derived trace unreadable');
      }
    }
    const of = (k: 'offsetM' | 'altAglFieldM' | 'altAmslM') =>
      pct(percentilesOf(crossings.map((c) => c[k] ?? NaN)));
    return {
      gate: {
        a: gate.a,
        b: gate.b,
        lengthM: round1(geom.lengthM),
        bearingDeg: round1(geom.bearingDeg)! % 360,
        /** True direction of travel of a crossing in each direction, square to the gate. */
        crossingBearingDeg: {
          ltr: round1((geom.bearingDeg + 90) % 360)! % 360,
          rtl: round1((geom.bearingDeg + 270) % 360)! % 360,
        },
      },
      pass,
      direction,
      heightDatums: HEIGHT_DATUMS,
      definition: {
        ...proximityDefinition(),
        offsetM: 'metres from the gate midpoint along A→B, positive towards B',
        calibratedOnly: true,
      },
      ...(selection.proximity ? { proximity: selection.proximity } : {}),
      ...(selection.through ? { through: selection.through } : {}),
      flights: { matched: selection.rows.length, crossing: crossings.length, ...counts },
      summary: {
        offsetM: of('offsetM'),
        altAglFieldM: of('altAglFieldM'),
        altAmslM: of('altAmslM'),
      },
      crossings,
    };
  });
}
