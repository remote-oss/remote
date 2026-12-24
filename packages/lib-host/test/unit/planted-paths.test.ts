import {deepStrictEqual} from 'node:assert';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  PLANTED_KINDS,
  plantAt,
  plantedStays,
} from '../../src/testing/planted-paths.ts';
import {HAS_FIFOS} from '../../../../tools/platform-scope.ts';

describe('the things a test plants at a path', () => {
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'planted-paths-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  for (const kind of PLANTED_KINDS) {
    it(`#4140 (b9f3c08): ${kind} planted stays until it is changed`, function () {
      if (kind === 'a FIFO' && !HAS_FIFOS) {
        this.skip();
      }
      const planted = path.join(folder, 'planted');
      plantAt(kind, planted);
      const before = plantedStays(kind, planted);
      deepStrictEqual(before, true);
    });
  }
});
