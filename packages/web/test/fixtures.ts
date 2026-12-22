import type { Flight, Meta } from '../src/state/api.ts';

export function makeFlight(over: Partial<Flight> = {}): Flight {
  return {
    uuid: 'f-1',
    date: '2026-06-14',
    startTime: '12:00',
    landTime: '12:09',
    durationMin: 9,
    aircraft: {
      id: 1,
      registration: 'G-CLPX',
      type: 'Twin III',
      class: 'glider',
      seats: 2,
      isClub: true,
    },
    registrationRaw: 'G-CLPX',
    typeRaw: 'Twin III',
    matchTier: 'kist-id',
    p1: { id: 1, name: 'Pilot 1', isInstructor: true },
    p2: null,
    launchMethod: 'winch',
    departureSite: 'GB-0392',
    arrivalSite: 'GB-0392',
    isHomeDeparture: true,
    isFis: true,
    training: { value: true, source: 'rule', confidence: 'high' },
    trace: {
      fixCount: 500,
      maxAltAmslM: 430,
      minAltAmslM: 24,
      maxAltAglFieldM: 405,
      amslMethod: 'gnss-as-recorded',
      calibrated: true,
      lodFixCounts: [300, 120, 40, 12],
      derivedAt: '2026-09-13T18:00:00.000Z',
    },
    ...over,
  };
}

export const META: Meta = {
  access: { names: true },
  field: { lat: 51.719348, lon: -2.848748, elevationM: 26, source: 'club.json' },
  dateBounds: { first: '2025-01-04', last: '2026-09-09' },
  counts: { flights: 3395, withTrace: 1828, calibrated: 1571, training: 1511, nonTraining: 1884 },
  classes: [
    { value: 'glider', flights: 2260 },
    { value: 'tug', flights: 842 },
    { value: 'motorglider', flights: 206 },
  ],
  launchMethods: [
    { value: 'aerotow', flights: 1440 },
    { value: 'winch', flights: 769 },
  ],
  departureSites: [{ value: 'GB-0392', flights: 1959, isHome: true }],
  aircraft: [
    {
      id: 1,
      registration: 'G-CLPX',
      type: 'Twin III',
      class: 'glider',
      seats: 2,
      isClub: true,
      flights: 300,
    },
  ],
  pilots: [{ id: 7, name: 'Pilot 7', isInstructor: false, flightsAsP1: 20, flightsAsP2: 3 }],
  definitions: {
    airborne: { minAglM: 10, fieldRadiusM: 1000, minGroundSpeedMs: 10, sustainS: 10 },
    lodTolerancesM: [5, 20, 80, 300],
    proximityLod: 0,
    defaultTraceLod: 2,
    maxTracesPerRequest: [100, 300, 1000, 1000],
  },
};
