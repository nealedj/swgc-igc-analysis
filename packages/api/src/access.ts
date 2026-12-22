import { createHmac, randomBytes } from 'node:crypto';
import { PSEUDONYM_KEY_META_KEY, readMeta, writeMeta, type Db } from '@swgc/db';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ApiConfig } from './config.ts';

/**
 * Set to `1` by the reverse proxy on requests whose login it has checked, and stripped from
 * everything else (see deploy/Caddyfile). Only believed with TRUST_PROXY.
 */
export const MEMBER_HEADER = 'x-swgc-member';

/** Whether this caller may see who flew. Everyone else only ever gets anonymised data. */
export function mayIdentify(config: ApiConfig, req: FastifyRequest): boolean {
  if (config.namesFor === 'everyone') return true;
  return config.trustProxy && req.headers[MEMBER_HEADER] === '1';
}

/**
 * Ids as the API publishes them. The stored ones must stay private: they come from the sync and
 * from gliding.app, and can lead back to the pilot.
 */
export interface PublicIds {
  flight(uuid: string): string;
  pilot(id: number): number;
  /** The stored id behind a published one, or null. */
  flightUuid(publicId: string): string | null;
  pilotId(publicId: number): number | null;
}

/** Published ids are HMACs under a random key kept in the database, so they survive restarts. */
export class KeyedIds implements PublicIds {
  readonly #db: Db;
  readonly #key: Buffer;
  readonly #flights = new Map<string, string>();
  readonly #flightUuids = new Map<string, string>();
  readonly #pilots = new Map<number, number>();
  readonly #pilotIds = new Map<number, number>();
  #loaded = false;

  constructor(db: Db, nowIso: string) {
    this.#db = db;
    let key = readMeta<string>(db, PSEUDONYM_KEY_META_KEY);
    if (!key) {
      key = randomBytes(32).toString('hex');
      writeMeta(db, PSEUDONYM_KEY_META_KEY, key, nowIso);
    }
    this.#key = Buffer.from(key, 'hex');
  }

  flight(uuid: string): string {
    let id = this.#flights.get(uuid);
    if (id === undefined) {
      id = this.#hmac(`flight:${uuid}`).toString('hex', 0, 12);
      this.#flights.set(uuid, id);
      this.#flightUuids.set(id, uuid);
    }
    return id;
  }

  pilot(stored: number): number {
    let id = this.#pilots.get(stored);
    if (id === undefined) {
      // 48 bits: always a safe integer, and no collisions at club scale.
      id = this.#hmac(`pilot:${stored}`).readUIntBE(0, 6);
      this.#pilots.set(stored, id);
      this.#pilotIds.set(id, stored);
    }
    return id;
  }

  flightUuid(publicId: string): string | null {
    this.#load();
    return this.#flightUuids.get(publicId) ?? null;
  }

  pilotId(publicId: number): number | null {
    this.#load();
    return this.#pilotIds.get(publicId) ?? null;
  }

  #hmac(value: string): Buffer {
    return createHmac('sha256', this.#key).update(value).digest();
  }

  /** Once is enough: rows the sync adds later are registered when a response first names them. */
  #load(): void {
    if (this.#loaded) return;
    const sqlite = this.#db.$client;
    for (const r of sqlite.prepare('select uuid from flight').all()) {
      this.flight((r as { uuid: string }).uuid);
    }
    for (const r of sqlite.prepare('select id from pilot').all()) {
      this.pilot((r as { id: number }).id);
    }
    this.#loaded = true;
  }
}

/** A stable name for a pilot, from their published id. */
export function pseudonym(publicId: number): string {
  return `Pilot ${publicId.toString(36).slice(-5).toUpperCase().padStart(5, '0')}`;
}

/** The stored uuid for a flight id in a request. Members' old links carry the uuid itself. */
export function requestedFlight(ids: PublicIds, id: string, identify: boolean): string | null {
  return ids.flightUuid(id) ?? (identify ? id : null);
}

/**
 * `/login` exists for the proxy to challenge. At the top level, so that browsers then send the
 * credentials with every request to the site. The query string carries the app's state back.
 */
export function registerLoginRoute(app: FastifyInstance): void {
  app.get('/login', (req, reply) => {
    const at = req.url.indexOf('?');
    return reply
      .header('Cache-Control', 'no-store')
      .redirect(at === -1 ? '/' : `/${req.url.slice(at)}`);
  });
}
