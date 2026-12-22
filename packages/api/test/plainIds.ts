import type { PublicIds } from '../src/access.ts';

/** Publishes stored ids unchanged, so tests can name flights and pilots. */
export const plainIds: PublicIds = {
  flight: (uuid) => uuid,
  pilot: (id) => id,
  flightUuid: (id) => id,
  pilotId: (id) => id,
};
