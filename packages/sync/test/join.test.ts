import { describe, expect, it } from 'vitest';
import {
  AircraftResolver,
  classifyType,
  loadFleetTable,
  loadTypeRules,
  PilotDirectory,
  type ApiAccount,
  type ApiAircraft,
} from '../src/join.ts';
import { auditFleet } from '../src/audit.ts';
import { homeSiteMatcher, normaliseLaunchMethod } from '../src/records.ts';

const fleet = loadFleetTable();
const rules = loadTypeRules();

/** A slice of the real API fleet shape, including its known faults. */
const api: ApiAircraft[] = [
  {
    id: 7,
    callsign: 'PX',
    registratie: 'G-CLPX',
    type: 'Grob G-103C Twin III Acro',
    category: 'club',
    configuration: 'Glider',
    pilots: 2,
  },
  {
    id: 88,
    callsign: '584',
    registratie: 'G-VENC',
    type: 'Ventus 2',
    category: 'prive',
    configuration: '',
    pilots: 1,
  },
  {
    id: 51,
    callsign: 'EHY',
    registratie: 'G-DEHY',
    type: 'Vega',
    category: 'prive',
    configuration: '',
    pilots: 1,
  },
  {
    id: 93,
    callsign: 'KHN',
    registratie: 'G-CKHN',
    type: 'SZD Junior',
    category: 'prive',
    configuration: '',
    pilots: 2,
  },
  {
    id: 132,
    callsign: 'LRT',
    registratie: 'G-CLRT',
    type: 'K21',
    category: 'prive',
    configuration: '',
    pilots: 2,
  },
  {
    id: 133,
    callsign: 'LRT',
    registratie: 'C-CLRT',
    type: 'K21',
    category: 'prive',
    configuration: '',
    pilots: 2,
  },
  {
    id: 5,
    callsign: 'UC',
    registratie: 'G-BAUC',
    type: 'Pawnee',
    category: 'sleep',
    configuration: 'SEP',
    pilots: 1,
  },
];

describe('curated fleet table', () => {
  it('loads without duplicate registrations', () => {
    expect(fleet.length).toBeGreaterThan(40);
  });

  it('corrects the API seat counts known to be wrong', () => {
    const seats = (reg: string): number | undefined =>
      fleet.find((f) => f.registration === reg)?.seats;
    expect(seats('G-CKHN')).toBe(1); // SZD Junior
    expect(seats('G-CLUG')).toBe(1); // K8
  });
});

describe('AircraftResolver', () => {
  const resolver = new AircraftResolver(api, fleet, rules);
  const resolve = (
    kist_id: number | null,
    registratie: string | null,
    type: string | null = null,
  ) => resolver.resolve({ kist_id, registratie, type });

  it('tier 1: kist_id', () => {
    expect(resolve(7, 'whatever')).toMatchObject({
      tier: 'kist-id',
      registration: 'G-CLPX',
      fleet: { seats: 2 },
    });
  });

  it('tier 1 maps duplicate API entries onto the curated airframe', () => {
    expect(resolve(133, null)).toMatchObject({ tier: 'kist-id', registration: 'G-CLRT' });
  });

  it('tier 2: normalised registration when kist_id is null', () => {
    expect(resolve(null, 'G VENC')).toMatchObject({
      tier: 'registration',
      registration: 'G-VENC',
      api: { id: 88 },
    });
    expect(resolve(null, 'g-glrt')).toMatchObject({ tier: 'registration', registration: 'G-CLRT' }); // curated alias
  });

  it('tier 2b: a fleet callsign logged as the registration', () => {
    expect(resolve(null, 'EHY')).toMatchObject({ tier: 'callsign', registration: 'G-DEHY' });
    expect(resolve(null, 'LRT')).toMatchObject({ registration: 'G-CLRT' }); // alias wins; callsign shared by duplicates
  });

  it('tier 3: type rules for visitors, keyed by registration or by type', () => {
    expect(resolve(null, 'G-CKHH', 'AS-K13')).toMatchObject({
      tier: 'type-rule',
      registration: 'G-CKHH',
      rule: { class: 'glider', seats: 2 },
    });
    expect(resolve(null, '', 'Duo Discus')).toMatchObject({
      tier: 'type-rule',
      registration: 'TYPE:duodiscus',
      rule: { seats: 2 },
    });
  });

  it('reports what cannot be matched', () => {
    expect(resolve(null, '', '')).toMatchObject({ tier: 'unmatched', registration: null });
    expect(resolve(999, 'ZZZ', 'Mystery')).toMatchObject({ tier: 'unmatched' });
  });
});

describe('type rules', () => {
  it.each([
    ['K13', 'glider', 2],
    ['AS-K13', 'glider', 2],
    ['ASK-21', 'glider', 2],
    ['Duo Discus', 'glider', 2],
    ['Grob 103 Twin II', 'glider', 2],
    ['Twin Astir 1', 'glider', 2],
    ['Slingsby T21', 'glider', 2],
    ['T49 Capstan', 'glider', 2],
    ['Astir CS', 'glider', 1],
    ['Discus bT', 'glider', 1],
    ['Discus T', 'glider', 1],
    ['ASW-20', 'glider', 1],
    ['ASW-15', 'glider', 1],
    ['LAK-17B FES', 'glider', 1],
    ['LAK-19 T', 'glider', 1],
    ['LS4', 'glider', 1],
    ['Cirrus', 'glider', 1],
    ['Olympia 2b', 'glider', 1],
    ['Slingsby T45  Swallow', 'glider', 1],
    ['Ventus 2CXa', 'glider', 1],
    ['DG-400', 'glider', 1],
    ['SF25c', 'motorglider', 2],
    ['Grob109b', 'motorglider', 2],
    ['Pawnee', 'tug', 1],
  ])('%s → %s, %d seats', (type, cls, seats) => {
    expect(classifyType(type, rules)).toMatchObject({ class: cls, seats });
  });

  it('does not guess for empty or unknown types', () => {
    expect(classifyType('', rules)).toBeNull();
    expect(classifyType('Hot air balloon', rules)).toBeNull();
  });
});

describe('PilotDirectory', () => {
  const accounts: ApiAccount[] = [
    {
      id: 1,
      name: 'Ina Structor',
      first_name: 'Ina',
      last_name: 'Structor',
      is_active: true,
      groups: ['zweefvlieger', 'instructeur'],
    },
    {
      id: 2,
      name: 'David Neale',
      first_name: 'Dave',
      last_name: 'Neale',
      is_active: false,
      groups: [],
    },
    {
      id: 3,
      name: 'Sam Smith',
      first_name: 'Sam',
      last_name: 'Smith',
      is_active: true,
      groups: [],
    },
    {
      id: 4,
      name: 'Sam Smith',
      first_name: 'Samuel',
      last_name: 'Smith',
      is_active: true,
      groups: [],
    },
  ];
  const dir = new PilotDirectory(accounts);

  it('prefers the account id', () => {
    expect(dir.resolve(2, 'Somebody Else')).toMatchObject({
      accountId: 2,
      displayName: 'David Neale',
      via: 'account-id',
    });
  });

  it('falls back to a unique normalised name, including first + last', () => {
    expect(dir.resolve(null, 'DAVE  NEALE')).toMatchObject({ accountId: 2, via: 'name' });
    expect(dir.resolve(null, 'david neale')).toMatchObject({ accountId: 2, via: 'name' });
  });

  it('refuses ambiguous names and keeps unknown names as name-only pilots', () => {
    expect(dir.resolve(null, 'Sam Smith')).toMatchObject({ accountId: null, via: 'name-only' });
    expect(dir.resolve(null, ' Trial  Lesson ')).toEqual({
      accountId: null,
      normalisedName: 'trial lesson',
      displayName: 'Trial Lesson',
      via: 'name-only',
    });
    expect(dir.resolve(null, '  ')).toBeNull();
  });

  it('reads the instructor roster from account groups', () => {
    expect(dir.isInstructor(1)).toBe(true);
    expect(dir.isInstructor(2)).toBe(false);
    expect(new PilotDirectory(accounts, ['zweefvlieger']).isInstructor(1)).toBe(true);
  });
});

describe('fleet audit', () => {
  it('flags seat disagreements, duplicates, configuration mismatches and missing entries', () => {
    const rows = auditFleet(
      [
        ...api,
        {
          id: 999,
          callsign: 'NEW',
          registratie: 'G-NEWW',
          type: 'ASK 21',
          pilots: 2,
          configuration: '',
        },
      ],
      fleet,
    );
    const flags = (reg: string): string[] => rows.find((r) => r.registration === reg)!.flags;
    expect(flags('G-CKHN')).toContain('API seats 2 ≠ 1');
    expect(flags('G-CLRT').join()).toMatch(/2 API entries/);
    expect(flags('G-NEWW')).toContain('NOT IN FLEET TABLE');
    expect(flags('G-CLPX')).toEqual([]);
    expect(flags('G-BAUC')).toEqual([]); // SEP is consistent with a tug
    expect(flags('G-DDKX')).toContain('not in API fleet');
  });
});

describe('records', () => {
  it('maps gliding.app launch codes', () => {
    expect(
      ['sleep', 'lier', 'zelf', 'tmg', 'sep-a', 'sep', 'overig', 'Kabel', null].map(
        normaliseLaunchMethod,
      ),
    ).toEqual([
      'aerotow',
      'winch',
      'self-launch',
      'tmg',
      'tug-tow',
      'powered',
      'other',
      'kabel',
      null,
    ]);
  });

  it('matches home departure sites loosely and leaves blanks unknown', () => {
    const isHome = homeSiteMatcher(['GB-0392', 'SWGC', 'South Wales Gliding Club', 'Usk', null]);
    expect(isHome('GB-0392')).toBe(true);
    expect(isHome('usk')).toBe(true);
    expect(isHome('Upwood')).toBe(false);
    expect(isHome('')).toBeNull();
  });
});
