import type { FastifyInstance } from 'fastify';
import { AIRBORNE_DEFAULTS, CORRIDOR_DEFAULTS, LOD_TOLERANCES_M } from '@swgc/core';
import { z } from 'zod';
import { mayIdentify, pseudonym } from './access.ts';
import {
  APPROACH_END_BELOW_M,
  APPROACH_LENGTH_M,
  MAX_SEGMENT_M,
  runwayPresets,
} from './analysis.ts';
import { resolveField, resolveRunways, type AppContext } from './context.ts';
import { PROXIMITY_LOD } from './proximity.ts';
import { qBool } from './query.ts';
import { DEFAULT_TRACE_LOD, MAX_TRACES_PER_REQUEST } from './traces.ts';

/** Reference data for building filters, plus the definitions every number depends on. */
export function registerMetaRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/meta', (req) => {
    const identify = mayIdentify(ctx.config, req);
    const q = z.object({ anonymise: qBool }).parse(req.query);
    const anonymise = !identify || (q.anonymise ?? false);
    const sqlite = ctx.db.$client;
    const all = <T>(sql: string): T[] => sqlite.prepare(sql).all() as T[];
    const live = 'is_deleted = 0';

    const counts = sqlite
      .prepare(
        `select count(*) as flights,
                coalesce(sum(t.parse_status = 'ok'), 0) as withTrace,
                coalesce(sum(t.datum_method = 'field-p10'), 0) as calibrated,
                coalesce(sum(coalesce(f.is_training_override, f.is_training) = 1), 0) as training,
                coalesce(sum(coalesce(f.is_training_override, f.is_training) = 0), 0) as nonTraining,
                min(f.date) as firstDate, max(f.date) as lastDate
           from flight f left join trace t on t.flight_uuid = f.uuid
          where f.${live}`,
      )
      .get() as {
      flights: number;
      withTrace: number;
      calibrated: number;
      training: number;
      nonTraining: number;
      firstDate: string | null;
      lastDate: string | null;
    };

    const aircraft = all<{
      id: number;
      registration: string;
      type: string | null;
      class: string | null;
      seats: number | null;
      isClub: number;
      flights: number;
    }>(
      `select a.id, a.registration, a.type, a.class, a.seats, a.is_club as isClub, count(f.uuid) as flights
         from aircraft a join flight f on f.aircraft_id = a.id and f.${live}
        ${anonymise ? 'where a.is_club = 1' : ''}
        group by a.id order by a.is_club desc, a.registration`,
    ).map((a) => ({ ...a, isClub: a.isClub === 1 }));

    const pilots = all<{
      id: number;
      name: string;
      isInstructor: number;
      flightsAsP1: number;
      flightsAsP2: number;
    }>(
      `select p.id, p.display_name as name, p.is_instructor as isInstructor,
              sum(f.p1_pilot_id = p.id) as flightsAsP1, sum(f.p2_pilot_id = p.id) as flightsAsP2
         from pilot p join flight f on (f.p1_pilot_id = p.id or f.p2_pilot_id = p.id) and f.${live}
        group by p.id order by p.display_name`,
    ).map((p) => {
      const id = ctx.ids.pilot(p.id);
      return {
        ...p,
        id,
        name: anonymise ? pseudonym(id) : p.name,
        isInstructor: p.isInstructor === 1,
      };
    });
    if (anonymise) pilots.sort((a, b) => a.id - b.id);

    const strips = resolveRunways(ctx);
    return {
      /** Whether this caller may see names, or only ever gets anonymised data. */
      access: { names: identify },
      field: resolveField(ctx),
      runways: strips.length ? { strips, presets: runwayPresets(strips) } : null,
      dateBounds: counts.firstDate ? { first: counts.firstDate, last: counts.lastDate } : null,
      counts: {
        flights: counts.flights,
        withTrace: counts.withTrace,
        calibrated: counts.calibrated,
        training: counts.training,
        nonTraining: counts.nonTraining,
      },
      classes: all<{ value: string | null; flights: number }>(
        `select a.class as value, count(*) as flights
           from flight f left join aircraft a on a.id = f.aircraft_id
          where f.${live} group by a.class order by flights desc`,
      ),
      launchMethods: all<{ value: string | null; flights: number }>(
        `select launch_method as value, count(*) as flights from flight
          where ${live} group by launch_method order by flights desc`,
      ),
      departureSites: all<{ value: string; flights: number; isHome: number }>(
        `select departure_site as value, count(*) as flights, max(coalesce(is_home_departure, 0)) as isHome
           from flight where ${live} and departure_site is not null
          group by departure_site order by flights desc`,
      ).map((s) => ({ ...s, isHome: s.isHome === 1 })),
      aircraft,
      pilots,
      definitions: {
        heightDatums: {
          amsl: 'metres above mean sea level',
          field: "metres above the flight's own airfield ground datum (calibrated flights only)",
        },
        airborne: AIRBORNE_DEFAULTS,
        lodTolerancesM: LOD_TOLERANCES_M,
        proximityLod: PROXIMITY_LOD,
        defaultTraceLod: DEFAULT_TRACE_LOD,
        maxTracesPerRequest: MAX_TRACES_PER_REQUEST,
        corridor: {
          ...CORRIDOR_DEFAULTS,
          approachLengthM: APPROACH_LENGTH_M,
          approachEndBelowM: APPROACH_END_BELOW_M,
          maxAxisM: MAX_SEGMENT_M,
          calibratedOnly: true,
        },
      },
    };
  });
}
