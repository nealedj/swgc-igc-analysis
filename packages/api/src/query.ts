import { z } from 'zod';

/** gliding.app flight uuids, and anything else safe to put in a file name. */
export const ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

/** Repeated scalar params (`?from=a&from=b`) stay arrays so they fail validation, not pick one. */
function scalar(v: unknown): unknown {
  return v === '' ? undefined : v;
}

function toList(v: unknown): string[] | undefined {
  if (v === undefined) return undefined;
  const items = (Array.isArray(v) ? v : [v])
    .flatMap((x) => String(x).split(','))
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length ? items : undefined;
}

/** Multi-value param: `?class=glider,tug` or `?class=glider&class=tug`. Empty means no filter. */
export function list<T extends z.ZodType>(item: T) {
  return z.preprocess(toList, z.array(item).optional());
}

export function qNumber(schema: z.ZodNumber = z.number()) {
  return z.preprocess((v) => {
    const x = scalar(v);
    return typeof x === 'string' ? Number(x) : x;
  }, schema.optional());
}

export const qBool = z.preprocess(
  scalar,
  z
    .enum(['true', 'false', '1', '0'])
    .transform((v) => v === 'true' || v === '1')
    .optional(),
);

export const qDate = z.preprocess(scalar, z.iso.date().optional());

export function qEnum<const T extends readonly [string, ...string[]]>(values: T) {
  return z.preprocess(scalar, z.enum(values).optional());
}

/** A number, or `off` (null) to disable a default. */
export function qNumberOrOff(schema: z.ZodNumber = z.number()) {
  return z.preprocess((v) => {
    const x = scalar(v);
    return x === 'off' ? null : typeof x === 'string' ? Number(x) : x;
  }, schema.nullable().optional());
}

export function qString(max: number) {
  return z.preprocess(scalar, z.string().trim().min(1).max(max).optional());
}

const LatLonObject = z.object({
  lat: z.number().min(-90, 'latitude out of range').max(90, 'latitude out of range'),
  lon: z.number().min(-180, 'longitude out of range').max(180, 'longitude out of range'),
});

export const qLatLon = z.preprocess(
  scalar,
  z
    .string()
    .regex(/^\s*-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*$/, 'must be "lat,lon" in decimal degrees')
    .transform((s) => {
      const [lat, lon] = s.split(',').map(Number);
      return { lat: lat!, lon: lon! };
    })
    .pipe(LatLonObject)
    .optional(),
);

const DECIMAL = '\\s*-?\\d+(?:\\.\\d+)?\\s*';

/** A line segment A→B: `lat,lon,lat,lon`. */
export const qSegment = z.preprocess(
  scalar,
  z
    .string()
    .regex(
      new RegExp(`^${DECIMAL}(?:,${DECIMAL}){3}$`),
      'must be "lat,lon,lat,lon" in decimal degrees',
    )
    .transform((s) => {
      const [aLat, aLon, bLat, bLon] = s.split(',').map(Number);
      return { a: { lat: aLat!, lon: aLon! }, b: { lat: bLat!, lon: bLon! } };
    })
    .pipe(
      z
        .object({ a: LatLonObject, b: LatLonObject })
        .refine((g) => g.a.lat !== g.b.lat || g.a.lon !== g.b.lon, 'must have two different ends'),
    )
    .optional(),
);

export interface ParamIssue {
  param: string;
  message: string;
}

export function issuesOf(err: z.ZodError): ParamIssue[] {
  // Name the request parameter, not the list index inside it ("class", not "class.0").
  return err.issues.map((i) => ({
    param: i.path.length ? String(i.path[0]) : '(request)',
    message: i.message,
  }));
}

export function round1(v: number | null | undefined): number | null {
  return v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10) / 10;
}
