import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The repository's `data/` directory. The default must not depend on the working directory:
 * `pnpm api` and `pnpm sync` run inside their package directories, where `./data` would silently
 * open a new, empty database.
 */
export const DEFAULT_DATA_DIR = fileURLToPath(new URL('../../../data', import.meta.url));

/**
 * A path from the environment, resolved against the directory the command was typed in: pnpm
 * runs package scripts inside the package but records the invocation directory as `INIT_CWD`.
 */
export function resolveUserPath(p: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.INIT_CWD ?? process.cwd(), p);
}

/** `DATA_DIR` if set (relative to where the command was run), else the repository's `data/`. */
export function resolveDataDir(
  dataDir: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return dataDir ? resolveUserPath(dataDir, env) : DEFAULT_DATA_DIR;
}

/** Layout of the bind-mounted data directory, shared by the sync (writer) and the API (reader). */
export interface DataPaths {
  dataDir: string;
  dbPath: string;
  igcDir: string;
  derivedDir: string;
}

export function dataPaths(dataDir: string): DataPaths {
  const root = path.resolve(dataDir);
  return {
    dataDir: root,
    dbPath: path.join(root, 'sqlite', 'swgc.db'),
    igcDir: path.join(root, 'igc'),
    derivedDir: path.join(root, 'derived'),
  };
}

/** A trace's gzipped level-of-detail blob. */
export function derivedTracePath(derivedDir: string, uuid: string, lod: number): string {
  return path.join(derivedDir, `${uuid}.l${lod}.bin.gz`);
}
