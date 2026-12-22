import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_DATA_DIR } from '@swgc/db';
import { loadApiConfig } from '../src/config.ts';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

describe('data directory', () => {
  it("defaults to the repository's data/ whatever the working directory", () => {
    // `pnpm api` runs in packages/api, where "./data" would be a new, empty database.
    expect(DEFAULT_DATA_DIR).toBe(path.join(REPO_ROOT, 'data'));
    const cfg = loadApiConfig({ INIT_CWD: path.join(REPO_ROOT, 'packages', 'api') });
    expect(cfg.dataDir).toBe(path.join(REPO_ROOT, 'data'));
    expect(cfg.dbPath).toBe(path.join(REPO_ROOT, 'data', 'sqlite', 'swgc.db'));
  });

  it('takes relative DATA_DIR and WEB_DIST from where the command was typed', () => {
    const cfg = loadApiConfig({
      INIT_CWD: REPO_ROOT,
      DATA_DIR: './elsewhere',
      WEB_DIST: 'packages/web/dist',
    });
    expect(cfg.dataDir).toBe(path.join(REPO_ROOT, 'elsewhere'));
    expect(cfg.webDist).toBe(path.join(REPO_ROOT, 'packages', 'web', 'dist'));
    expect(loadApiConfig({ DATA_DIR: '/srv/data' }).dataDir).toBe('/srv/data');
  });
});

it('shows names only to members unless told otherwise', () => {
  expect(loadApiConfig({}).namesFor).toBe('members');
  expect(loadApiConfig({ NAMES_FOR: 'everyone' }).namesFor).toBe('everyone');
});
